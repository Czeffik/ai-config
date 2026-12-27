import { same, sameOwner } from "../../domain/coordination/identity.js";
import type { ModelAssignment } from "../../domain/coordination/identity.js";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import {
  checkBinding,
  matchingCheckRecord,
  type SyncCheckRecord,
} from "../../domain/conflicts/checks.js";
import type { SyncReviewRecord } from "../../domain/conflicts/sync.js";
import type { OrdinaryReviewReservation } from "../../domain/coordination/ordinary-delivery.js";
import type { OrdinaryCheckRecord } from "../../domain/coordination/ordinary-checks.js";
import {
  completeObligations,
  correctionReservation,
  earlierCorrections,
  type CorrectionReservation,
} from "../../domain/delivery/correction-binding.js";
import type { ReviewEvidence } from "../../domain/operations.js";
import type { Identity, UsageRecord } from "../../domain/usage/accounting.js";
import type { RoleApproval } from "../sqlite/attempts.js";
import type { StoredCorrectionOutcome } from "../sqlite/correction-outcome.js";
import type { Reader } from "../sqlite/ledger.js";
import { recordedOutput } from "../sqlite/role-output.js";
import type { RuntimeStop } from "./composition-role-runtime.js";

export function reportCompletion(tx: Reader, assignment: ModelAssignment) {
  const role = tx.get<RoleCompletionIntent>("role-result", [
    assignment.runId,
    assignment.attemptId,
  ]);
  if (!role) return null;
  const { observation } = role.evidence;
  const reservation = role.expected.reservation;
  const effect = tx.get<EffectSlot>("effect", [reservation.id]);
  if (
    !same(assignment, observation.assignment) ||
    !same(assignment, reservation.target.assignment) ||
    !same(effect?.reservation, reservation) ||
    reservation.id !== observation.reservationId ||
    !same(
      tx.get("role-observation", [observation.observationId]),
      observation,
    ) ||
    tx.get("role-observation-used", [observation.observationId]) !==
      role.transition.id ||
    !same(tx.get("result-event", [role.event.id]), role)
  )
    return null;
  return role;
}

type ReportAttempt = Readonly<{
  identity: Identity;
  assignment: ModelAssignment;
  completed: RoleCompletionIntent | null;
  stop: RuntimeStop | null;
  singleSegment: boolean;
  verifiedUnstarted?: boolean;
}>;

type FindingDisposition = Readonly<{
  id: string;
  decision: "reported" | "disputed" | "resolved" | "reopened";
  evidenceId: string | null;
}>;

function verifiedCorrection(tx: Reader, assignment: ModelAssignment) {
  const { runId, planRef, attemptId, role, scope } = assignment;
  if (role !== "correction" || scope.kind !== "card") return null;
  const parsed = correctionReservation.safeParse(
    tx.get("correction-reservation", [attemptId]),
  );
  const starts = tx.get<readonly string[]>("correction-start", [
    runId,
    planRef,
    scope.cardId,
  ]);
  if (!parsed.success || !starts) return null;
  const reservation = parsed.data;
  const position = starts.indexOf(attemptId);
  if (
    position < 0 ||
    reservation.runId !== runId ||
    reservation.planRef !== planRef ||
    reservation.cardId !== scope.cardId ||
    reservation.attemptId !== attemptId
  )
    return null;
  const history = earlierCorrections(
    { correctionReservation: (id) => tx.get("correction-reservation", [id]) },
    reservation,
    starts.slice(0, position),
  );
  return {
    position,
    reservation,
    obligations:
      history && completeObligations(history, reservation)
        ? [...history, reservation]
        : null,
  };
}

function correctionOutcome(
  tx: Reader,
  assignment: ModelAssignment,
  reservation: CorrectionReservation,
  roster: ReadonlyMap<string, ReportAttempt>,
) {
  const id = reservation.recheckId;
  if (!id) return null;
  const record = tx.get<StoredCorrectionOutcome>("correction-outcome", [id]);
  const worker = roster.get(assignment.attemptId)?.completed?.evidence
    .observation;
  if (
    !record ||
    !sameOwner(record.owner, assignment) ||
    record.correctionAttemptId !== assignment.attemptId ||
    record.submission.correctionId !== id ||
    worker?.observationId !== record.workerObservationId ||
    worker.exit !== "stopped" ||
    worker.result.kind !== "candidate" ||
    worker.result.tree !== record.submission.tree
  )
    return null;
  const output = recordedOutput(tx, worker);
  if (
    output?.kind !== "correction" ||
    output.correctionId !== id ||
    output.worker !== record.submission.worker ||
    !same(output.responses, record.submission.responses)
  )
    return null;
  if (
    record.outcome.kind === "paused" &&
    !record.submission.recheck &&
    record.reviewerAttemptId === null &&
    record.reviewerObservationId === null
  )
    return record;
  if (!record.reviewerAttemptId || !record.submission.recheck) return null;
  const review = roster.get(record.reviewerAttemptId)?.completed?.evidence
    .observation;
  if (
    !review ||
    review.exit !== "stopped" ||
    review.observationId !== record.reviewerObservationId ||
    review.assignment.role !== "reviewer" ||
    review.assignment.reviewSubject?.workerAttemptId !== assignment.attemptId ||
    !sameOwner(review.assignment, assignment) ||
    !same(review.assignment.scope, assignment.scope) ||
    review.assignment.input !== worker.result.tree ||
    review.assignment.actor === assignment.actor
  )
    return null;
  const recheck = recordedOutput(tx, review);
  return recheck?.kind === "recheck" &&
    recheck.correctionId === id &&
    recheck.reviewer === record.submission.recheck.reviewer &&
    recheck.tree === record.submission.recheck.tree &&
    same(recheck.findings, record.submission.recheck.findings)
    ? record
    : null;
}

type ReportCorrection = Readonly<{
  position: number;
  reservation: CorrectionReservation;
  obligations: readonly CorrectionReservation[] | null;
  outcome: StoredCorrectionOutcome | null;
}>;

type ReportReview = Extract<
  RoleCompletionIntent["evidence"]["review"],
  { findings: unknown }
>;

function verifiedBlockingReview(
  receiptId: string,
  assignment: ModelAssignment,
  source: ReviewEvidence | undefined,
) {
  if (
    source?.id !== receiptId ||
    source.attemptId !== assignment.attemptId ||
    source.planRef !== assignment.planRef ||
    source.scope !== "card" ||
    source.candidate !== assignment.input ||
    source.reviewer !== assignment.actor
  )
    return null;
  return {
    receiptId,
    tree: assignment.input,
    ids: new Set(
      source.findings
        .filter(({ severity }) => severity !== "nice-to-have")
        .map(({ id }) => id),
    ),
  };
}

function cardCorrections(
  assignment: ModelAssignment,
  corrections: Iterable<ReportCorrection>,
) {
  return [...corrections]
    .filter(
      ({ reservation }) =>
        reservation.runId === assignment.runId &&
        reservation.planRef === assignment.planRef &&
        assignment.scope.kind === "card" &&
        reservation.cardId === assignment.scope.cardId,
    )
    .sort((a, b) => a.position - b.position);
}

function groupDecision(
  ids: readonly string[],
  submission: StoredCorrectionOutcome["submission"],
) {
  const includes = ({ id }: { id: string }) => ids.includes(id);
  const responses = submission.responses.filter(includes);
  const rechecks = submission.recheck?.findings.filter(includes) ?? [];
  if (responses.some(({ decision }) => decision === "disputed"))
    return "disputed";
  if (rechecks.some(({ decision }) => decision === "reopened"))
    return "reopened";
  if (
    ids.every(
      (id) =>
        responses.some((response) => response.id === id) &&
        rechecks.some((recheck) => recheck.id === id),
    )
  )
    return "resolved";
  return null;
}

function findingDisposition(
  { reports, priority }: ReportReview["findings"][number],
  blocking: ReturnType<typeof verifiedBlockingReview>,
  related: readonly ReportCorrection[],
) {
  const id = reports[0]!.id;
  const ids = reports.map(({ id }) => id);
  let result: FindingDisposition = {
    id,
    decision: "reported",
    evidenceId: null,
  };
  if (
    priority === "nice-to-have" ||
    !blocking ||
    !ids.every((id) => blocking.ids.has(id))
  )
    return result;

  for (const { reservation, obligations, outcome } of related) {
    if (
      !outcome ||
      !reservation.recheckId ||
      !obligations?.some(
        ({ sourceReceiptId, originalTree, sourceFindingIds }) =>
          sourceReceiptId === blocking.receiptId &&
          originalTree === blocking.tree &&
          ids.every((id) => sourceFindingIds.includes(id)),
      )
    )
      continue;
    const decision = groupDecision(ids, outcome.submission);
    if (decision) result = { id, decision, evidenceId: reservation.recheckId };
  }
  return result;
}

function priorApprovalAttempt(tx: Reader, assignment: ModelAssignment) {
  const approval = tx.get<RoleApproval>("role-approval", [
    assignment.attemptId,
  ]);
  if (
    approval?.kind !== "delivery" &&
    approval?.kind !== "correction" &&
    approval?.kind !== "ordinary-review"
  )
    return null;
  const { intent } = approval;
  return intent.attemptId === assignment.attemptId &&
    intent.step.runId === assignment.runId &&
    intent.step.planRef === assignment.planRef &&
    intent.step.role === assignment.role &&
    intent.step.scope === assignment.scope.kind &&
    intent.step.cardId ===
      (assignment.scope.kind === "card" ? assignment.scope.cardId : null) &&
    intent.step.generation === assignment.generation &&
    intent.step.previousAttemptId === (intent.priorAttempt?.attemptId ?? null)
    ? (intent.priorAttempt?.attemptId ?? null)
    : null;
}

function originalFailedCheck(
  assignment: ModelAssignment,
  reservation: CorrectionReservation,
  checks: ReadonlyMap<string, OrdinaryCheckRecord>,
) {
  const source = checks.get(reservation.sourceReceiptId);
  if (!source) return null;
  const { attempt, execution } = source;
  return !execution.receipt.passed &&
    execution.receipt.scope === "card" &&
    execution.receipt.cardId === reservation.cardId &&
    sameOwner(attempt.subject.owner, assignment) &&
    attempt.subject.tree === reservation.originalTree
    ? source
    : null;
}

function passingCorrectionCheck(
  entry: ReportAttempt,
  reservation: CorrectionReservation,
  before: OrdinaryCheckRecord,
  checks: readonly OrdinaryCheckRecord[],
) {
  const result = entry.completed?.evidence.observation;
  if (result?.exit !== "stopped" || result.result.kind !== "candidate")
    return null;
  const tree = result.result.tree;
  const after = checks
    .filter(
      ({ attempt, execution }) =>
        execution.receipt.passed &&
        execution.receipt.scope === "card" &&
        execution.receipt.cardId === reservation.cardId &&
        sameOwner(attempt.subject.owner, entry.assignment) &&
        attempt.subject.tree === tree &&
        attempt.subject.origin?.attemptId === entry.assignment.attemptId &&
        attempt.subject.generation > before.attempt.subject.generation &&
        before.recordedVersion <= attempt.expectedVersion &&
        same(attempt.recipe, before.attempt.recipe) &&
        same(attempt.checker, before.attempt.checker),
    )
    .sort((a, b) => a.recordedVersion - b.recordedVersion)[0];
  return after
    ? {
        identity: entry.identity,
        recipeId: before.execution.receipt.recipeId,
        before: before.execution.receipt.id,
        after: after.execution.receipt.id,
      }
    : null;
}

function measuredDuration(ms: number | undefined) {
  return ms !== undefined && Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
}

export function utcElapsed(
  start: string | undefined | null,
  end: string | undefined | null,
) {
  if (!start || !end) return null;
  return measuredDuration(Date.parse(end) - Date.parse(start));
}

function checkTime(
  tx: Reader,
  assignment: ModelAssignment,
  matching: readonly (OrdinaryCheckRecord | SyncCheckRecord)[],
) {
  if (!matching.length) return null;
  let total = 0;
  for (const { attempt, execution } of matching) {
    const measurement = tx.get<{ receiptId: string; durationMs: number }>(
      "checker-measurement",
      [assignment.runId, assignment.planRef, attempt.id],
    );
    const duration = measuredDuration(measurement?.durationMs);
    if (measurement?.receiptId !== execution.receipt.id || duration === null)
      return null;
    total += duration;
  }
  return measuredDuration(total);
}

function syncReviewChecks(
  tx: Reader,
  assignment: ModelAssignment,
  completed: RoleCompletionIntent,
  approval: Extract<RoleApproval, { kind: "sync-review" }>,
) {
  const { reviewId, runId, planRef } = assignment;
  const {
    assignment: reviewer,
    binding,
    purpose,
    subjectId,
    stageReview,
  } = approval;
  const review =
    reviewId && tx.get<SyncReviewRecord>("sync-review", [reviewId]);
  const { reservation } = completed.expected;
  const subject = stageReview.subject;
  if (
    !review ||
    review.id !== reviewId ||
    !same(review.approval, approval) ||
    !same(review.completion, completed) ||
    review.effect.state !== "observed" ||
    !same(review.effect, tx.get("effect", [reservation.id])) ||
    !same(reviewer, assignment) ||
    !same(
      tx.get("sync-review-slot", [runId, planRef, purpose, subjectId]),
      approval,
    ) ||
    !same(reservation.target.stageReview, stageReview) ||
    !same(reservation.target.sync, binding) ||
    !sameOwner(subject.owner, assignment) ||
    !same(subject.binding, binding) ||
    subject.phase !== purpose ||
    subject.sourceId !== subjectId ||
    subject.tree !== assignment.input ||
    !same(stageReview.checks, approval.checkRecords.map(checkBinding))
  )
    return [];
  return approval.checkRecords.every((record) => {
    const { attempt, execution } = record;
    return (
      matchingCheckRecord(
        subject,
        execution.receipt,
        reservation.expectedVersion,
        record,
      ) &&
      same(tx.get("sync-check", [attempt.id]), record) &&
      same(
        tx.get("check-receipt", [execution.receipt.id]),
        execution.receipt,
      ) &&
      tx.get("sync-check-execution-used", [execution.id]) === attempt.id
    );
  })
    ? approval.checkRecords
    : [];
}

type AnsweredQuestion = Readonly<{
  id: string;
  generation: number;
  askedAt: string;
  answer: Readonly<{ at: string }> | null;
}>;

function humanWait(
  tx: Reader,
  assignment: ModelAssignment,
  completed: RoleCompletionIntent | null,
  stop: RuntimeStop | null,
) {
  const observation = completed?.evidence.observation;
  if (observation?.exit !== "stopped" || observation.result.kind !== "blocker")
    return null;
  const { id, generation } = observation.result.question;
  const key = [assignment.runId, assignment.planRef, id, generation];
  const row = tx.get<AnsweredQuestion>("execution-question", key);
  const answer = tx.get<
    Readonly<{ eventId: string; question: AnsweredQuestion }>
  >("execution-answer", key);
  if (!row?.answer || !same(answer?.question, row)) return null;
  const events = tx
    .all<
      Readonly<{
        kind: string;
        id: string;
        planRef: string;
        repository: string;
        evidence: Readonly<{
          id?: string;
          generation?: number;
          askedAt?: string;
          attemptId?: string;
          questionId?: string;
          questionGeneration?: number;
        }>;
      }>
    >("event", [assignment.runId])
    .filter(
      ({ planRef, repository }) =>
        planRef === assignment.planRef && repository === assignment.repository,
    );
  if (
    !events.some(
      (event) =>
        event.id === answer?.eventId &&
        event.kind === "execution-question-answered" &&
        same(event.evidence, row),
    )
  )
    return null;
  if (
    events.some(
      ({ kind, evidence }) =>
        kind === "execution-question-asked" &&
        evidence.id === id &&
        evidence.generation === generation &&
        evidence.askedAt === row.askedAt,
    )
  )
    return utcElapsed(row.askedAt, row.answer.at);

  // The recovery record can use the approval instant as its placeholder.
  // Use the stopped blocker bound to the exact released attempt in that case.
  if (
    stop?.reservation.id !== observation.reservationId ||
    stop.observation.kind !== "blocker" ||
    stop.observation.output.kind !== "blocker" ||
    stop.observation.output.question.id !== id ||
    stop.observation.output.question.generation !== generation ||
    !events.some(
      ({ kind, evidence }) =>
        kind === "execution-claim-recovered" &&
        evidence.attemptId === assignment.attemptId &&
        evidence.questionId === id &&
        evidence.questionGeneration === generation,
    )
  )
    return null;
  return utcElapsed(stop.observation.endedAt, row.answer.at);
}

export function reportAttemptEvidence(
  tx: Reader,
  items: readonly ReportAttempt[],
  runDuration: number | null,
) {
  const ordered = [...items].sort(
    (a, b) =>
      (a.completed?.expected.reservation.expectedVersion ??
        a.stop?.reservation.expectedVersion ??
        Number.MAX_SAFE_INTEGER) -
      (b.completed?.expected.reservation.expectedVersion ??
        b.stop?.reservation.expectedVersion ??
        Number.MAX_SAFE_INTEGER),
  );
  const roster = new Map(
    ordered.map((entry) => [entry.assignment.attemptId, entry]),
  );
  const reviewsByReceipt = new Map(
    [...roster.values()].flatMap((entry) =>
      entry.assignment.reviewId &&
      entry.completed?.evidence.review &&
      "findings" in entry.completed.evidence.review
        ? [[entry.assignment.reviewId, entry] as const]
        : [],
    ),
  );
  const checks = tx
    .all<OrdinaryCheckRecord>("ordinary-check")
    .filter((record) => {
      const { attempt, execution } = record;
      return (
        attempt.subject.owner.runId === items[0]?.assignment.runId &&
        attempt.subject.owner.repository === items[0]?.assignment.repository &&
        same(attempt.subject, execution.subject) &&
        attempt.id === execution.attemptId &&
        same(
          tx.get("check-receipt", [execution.receipt.id]),
          execution.receipt,
        ) &&
        tx.get("ordinary-execution-used", [execution.id]) === attempt.id &&
        matchingCheckRecord(
          attempt.subject,
          execution.receipt,
          record.recordedVersion,
          record,
        )
      );
    });
  const checkByReceipt = new Map(
    checks.map((record) => [record.execution.receipt.id, record]),
  );
  const corrections = new Map(
    [...roster.values()].flatMap(({ assignment }) => {
      const verified = verifiedCorrection(tx, assignment);
      if (!verified) return [];
      return [
        [
          assignment.attemptId,
          {
            ...verified,
            outcome: verified.obligations
              ? correctionOutcome(tx, assignment, verified.reservation, roster)
              : null,
          },
        ] as const,
      ];
    }),
  );

  const stageChecksUsed = new Set<string>();
  const checkTimes = new Map(
    [...roster.values()].map(({ assignment, completed }) => {
      let own = checks.filter(
        ({ attempt }) =>
          sameOwner(attempt.subject.owner, assignment) &&
          attempt.subject.origin?.attemptId === assignment.attemptId,
      );
      if (assignment.scope.kind === "stage" && completed?.evidence.review) {
        const approval = tx.get<RoleApproval>("role-approval", [
          assignment.attemptId,
        ]);
        if (approval?.kind === "sync-review") {
          const records = syncReviewChecks(tx, assignment, completed, approval);
          const receipts = new Set(
            records.map(({ execution }) => execution.receipt.id),
          );
          const duration =
            receipts.size === records.length &&
            [...receipts].every((id) => !stageChecksUsed.has(id))
              ? checkTime(tx, assignment, records)
              : null;
          for (const id of receipts) stageChecksUsed.add(id);
          return [assignment.attemptId, duration] as const;
        }
        const accepted = tx.get<OrdinaryReviewReservation>("ordinary-review", [
          assignment.attemptId,
        ]);
        const subject = accepted?.expected.proof.gate.subject;
        if (
          accepted &&
          subject?.phase === "ordinary-stage" &&
          sameOwner(subject.owner, assignment) &&
          accepted.intent.attemptId === assignment.attemptId &&
          accepted.intent.assignmentId === assignment.id &&
          subject.tree === assignment.input &&
          subject.head === assignment.reviewSubject?.head
        ) {
          own = accepted.expected.proof.records.flatMap((record) => {
            const id = record.execution.receipt.id;
            if (
              stageChecksUsed.has(id) ||
              !same(checkByReceipt.get(id), record)
            )
              return [];
            stageChecksUsed.add(id);
            return [record];
          });
        }
      }
      return [assignment.attemptId, checkTime(tx, assignment, own)] as const;
    }),
  );

  function followUpTo(assignment: ModelAssignment) {
    const correction = corrections.get(assignment.attemptId)?.reservation;
    const source =
      correction && reviewsByReceipt.get(correction.sourceReceiptId);
    if (
      source &&
      sameOwner(source.assignment, assignment) &&
      same(source.assignment.scope, assignment.scope) &&
      source.assignment.input === correction.originalTree &&
      source.completed?.evidence.review?.kind === "blocked"
    )
      return (
        priorApprovalAttempt(tx, assignment) ?? source.assignment.attemptId
      );
    if (correction)
      return (
        priorApprovalAttempt(tx, assignment) ??
        originalFailedCheck(assignment, correction, checkByReceipt)?.attempt
          .subject.origin?.attemptId ??
        null
      );
    return (
      assignment.reviewSubject?.workerAttemptId ??
      priorApprovalAttempt(tx, assignment)
    );
  }

  const expected = items.filter(({ verifiedUnstarted }) => !verifiedUnstarted);
  return {
    checkCorrections: [...corrections.entries()].flatMap(
      ([attemptId, { reservation }]) => {
        const entry = roster.get(attemptId)!;
        const before = originalFailedCheck(
          entry.assignment,
          reservation,
          checkByReceipt,
        );
        const pair =
          before && passingCorrectionCheck(entry, reservation, before, checks);
        return pair ? [pair] : [];
      },
    ),
    records: expected.map(
      ({
        identity,
        assignment,
        completed,
        stop,
        singleSegment,
      }): UsageRecord => {
        const observed = stop?.observation;
        const role =
          measuredDuration(observed?.roleDurationMs) ??
          utcElapsed(observed?.startedAt, observed?.endedAt);
        return {
          identity,
          requested: {
            model: assignment.requested.model,
            effort: assignment.requested.effort,
          },
          observed: observed?.observed ?? { model: null, effort: null },
          durations: {
            run: runDuration,
            role: singleSegment ? role : null,
            queue: singleSegment
              ? measuredDuration(observed?.queueDurationMs)
              : null,
            model: singleSegment
              ? measuredDuration(observed?.modelDurationMs)
              : null,
            check: singleSegment
              ? (checkTimes.get(assignment.attemptId) ?? null)
              : null,
            humanWait: singleSegment
              ? humanWait(tx, assignment, completed, stop)
              : null,
            operatorEffort: null,
          },
          tools: (singleSegment && observed?.toolCounts) || {
            read: null,
            write: null,
            execute: null,
            other: null,
          },
          contextHighWater: null,
        };
      },
    ),
    attempts: [...roster.values()].map(
      ({ identity, assignment, completed, verifiedUnstarted }) => ({
        identity,
        sessionId: assignment.sessionId,
        ...(verifiedUnstarted ? { verifiedUnstarted: true as const } : {}),
        result: completed?.transition.result ?? null,
        retry: assignment.generation > 1,
        followUpTo: followUpTo(assignment),
      }),
    ),
    reviews: [...reviewsByReceipt].map(
      ([receiptId, { identity, completed, assignment }]) => {
        const review = completed!.evidence.review!;
        if (!("findings" in review))
          throw Error("Missing indexed review evidence");
        const source = tx.get<{ evidence: ReviewEvidence }>("blocking-review", [
          receiptId,
        ])?.evidence;
        const blocking = verifiedBlockingReview(
          receiptId,
          assignment,
          review.kind === "blocked" ? source : undefined,
        );
        const related = cardCorrections(assignment, corrections.values());
        const dispositions = review.findings.map((group) =>
          findingDisposition(group, blocking, related),
        );
        const correction = corrections.get(
          assignment.reviewSubject?.workerAttemptId ?? "",
        );
        const recheck = correction?.outcome;
        const reviewOutcome =
          review.kind === "blocked"
            ? "blocked"
            : !correction?.reservation.recheckId
              ? review.kind
              : recheck?.reviewerAttemptId !== assignment.attemptId
                ? null
                : recheck.outcome.kind === "passed"
                  ? "passed"
                  : recheck.outcome.kind === "blocked"
                    ? "blocked"
                    : "paused";
        return {
          identity,
          facts: {
            reviewOutcome,
            firstPass:
              review.kind === "passed" &&
              !corrections.has(assignment.reviewSubject?.workerAttemptId ?? "")
                ? "passed"
                : "blocked",
            corrections: related.length,
            groups: review.findings.map(({ reports }) => ({
              canonicalId: reports[0]!.id,
              ids: reports.map(({ id }) => id),
            })),
            dispositions,
            confirmed: dispositions
              .filter(
                ({ decision }) =>
                  decision === "resolved" || decision === "reopened",
              )
              .map(({ id }) => id),
            rejected: [],
            escaped: [],
            prevention: [],
            roleUsage: [],
          },
        };
      },
    ),
  };
}
