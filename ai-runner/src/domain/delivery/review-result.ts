import {
  readSubject,
  reviewSubject,
  type Subject,
  type SubjectLookup,
} from "./subject.js";
import { z } from "zod";
import {
  correctionReservation,
  earlierCorrections,
  completeObligations,
  type CorrectionLookup,
  type CorrectionReservation,
} from "./correction-binding.js";
import { freeze, type DeepReadonly } from "../contracts.js";
import {
  readContributors,
  type ContributorLookup,
  type Contributor,
} from "./contributors.js";
import type { PlanState } from "../plans/lifecycle.js";
import {
  approvedPlanSnapshot,
  planSnapshot,
  type PlanApprovalLookup,
} from "./approval.js";
import { checksEvidenceComplete } from "../evidence.js";
import { reviewEvidence } from "../operations.js";
import {
  verifiedJvmReviewBuild,
  type JvmReviewCheckReader,
} from "./review-reservation.js";
import {
  evaluateCorrection,
  evaluateReview,
  type ReviewFacts,
} from "../review/contract.js";
const parseReviewEvidence = reviewEvidence.safeParse;
const id = z.string().refine((value) => value.trim().length > 0);
const assignment = z.strictObject({
  subject: reviewSubject,
  kind: z.enum(["review-assignment", "correction-assignment"]),
  runId: id,
  planRef: id,
  scope: z.enum(["card", "stage"]),
  cardId: id.nullable(),
  candidate: z.string().regex(/^[a-f0-9]{40}$/),
  ref: id,
  attemptId: id,
  submissionId: id,
  worker: id,
  reviewer: id,
});
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  phase: z.enum(["checked", "fixing"]),
  attemptId: id,
  eventId: id,
  kind: z.enum(["review", "correction"]),
  submission: z.unknown(),
});
type Result =
  ReturnType<typeof evaluateReview> | ReturnType<typeof evaluateCorrection>;
export type ReviewResultIntent = DeepReadonly<{
  state: PlanState;
  subject: Subject;
  planRef: string;
  authority: { actor: string; proofId: string };
  expectedVersion: number;
  phase: "checked" | "fixing";
  attemptId: string;
  eventId: string;
  kind: "review" | "correction";
  submission: unknown;
  assignment: z.infer<typeof assignment>;
  contributors: Contributor[];
  correctionReservation: CorrectionReservation | null;
  earlierCorrections: CorrectionReservation[];
  result: Result;
  disposition: "continue" | "pause";
  planReviewId: string;
  approvalProofId: string;
}>;
/** Atomically compare plan and submission to trusted records, authenticate the actor,
 * compare the independently loaded assignment including run, plan, scope, tree,
 * attempt and phase, and re-evaluate F7a against the
 * current trusted facts. Record the same outcome, pause when required, and event in
 * one transaction; changed facts have no effects. A replan signal pauses for a human
 * decision and never impersonates an owner or invalidates approval on its own. */
export interface ReviewResultPort
  extends
    SubjectLookup,
    ContributorLookup,
    CorrectionLookup,
    PlanApprovalLookup {
  assignment(attemptId: string): unknown;
  apply(
    intent: ReviewResultIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function recordRoleReview(
  raw: unknown,
  facts: ReviewFacts,
  port: ReviewResultPort,
  readJvmReviewChecks?: JvmReviewCheckReader,
) {
  const input = validateReviewResultInput(raw, port);
  if (input.kind === "rejected") return input;
  const { c, state, active } = input;
  const bound = validateAssignment(input, port);
  if (bound.kind === "rejected") return bound;
  const { a, subject } = bound;
  if (
    active.profile.version === 2 &&
    !validateJvmReviewChecks(input, subject, readJvmReviewChecks)
  )
    return invalidState();
  const independent = validateReviewer(input, a, subject, port);
  if (independent.kind === "rejected") return independent;
  const { contributors } = independent;
  const evidence =
    c.kind === "review"
      ? validateReviewSubmission(c.submission, a, facts)
      : validateCorrectionSubmission(input, a, contributors, facts, port);
  if (evidence.kind === "rejected") return evidence;

  const result =
    c.kind === "review"
      ? evaluateReview(c.submission, facts)
      : evaluateCorrection(c.submission, facts);
  if (result.kind === "rejected") return invalidState();
  const disposition =
    result.kind === "paused" ||
    result.kind === "replan" ||
    (result.kind === "blocked" && a.scope === "stage")
      ? ("pause" as const)
      : ("continue" as const);
  const recorded = await port.apply(
    freeze({
      state: structuredClone(state),
      planRef: c.planRef,
      authority: c.authority,
      expectedVersion: c.expectedVersion,
      phase: c.phase,
      attemptId: c.attemptId,
      eventId: c.eventId,
      kind: c.kind,
      submission: structuredClone(c.submission),
      assignment: a,
      subject,
      contributors,
      correctionReservation: evidence.reservation,
      earlierCorrections: evidence.history,
      result,
      disposition,
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  return recorded.kind === "recorded"
    ? freeze({
        kind: disposition === "pause" ? ("paused" as const) : result.kind,
        ...(disposition === "pause"
          ? {
              reason:
                result.kind === "blocked"
                  ? ("stage-review-blocked" as const)
                  : ("review-decision-required" as const),
            }
          : {}),
        planRef: c.planRef,
        attemptId: c.attemptId,
        eventId: c.eventId,
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}

function validateReviewResultInput(raw: unknown, port: PlanApprovalLookup) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, port);
  if (
    !plan ||
    (c.kind === "review" ? c.phase !== "checked" : c.phase !== "fixing")
  )
    return invalidState();
  return { kind: "valid" as const, c, ...plan };
}

type ReviewInput = Extract<
  ReturnType<typeof validateReviewResultInput>,
  { kind: "valid" }
>;
type Assignment = z.infer<typeof assignment>;

function validateAssignment(
  { c, state, active }: ReviewInput,
  port: ReviewResultPort,
) {
  const bound = assignment.safeParse(port.assignment(c.attemptId));
  if (!bound.success) return invalidState();
  const a = bound.data;
  const subject = readSubject(port, state.runId, c.planRef, c.phase);
  if (
    !subject ||
    JSON.stringify(subject) !== JSON.stringify(a.subject) ||
    subject.cardId !== a.cardId ||
    subject.ref !== a.ref ||
    subject.candidate !== a.candidate ||
    subject.worker !== a.worker ||
    subject.reviewAttemptId !== a.attemptId ||
    subject.reviewId !== a.submissionId ||
    (c.kind === "correction" && subject.correctionAttemptId !== c.attemptId)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-subject" as const,
    });
  if (
    a.runId !== state.runId ||
    a.planRef !== c.planRef ||
    a.attemptId !== c.attemptId ||
    a.worker === a.reviewer ||
    (a.scope === "card"
      ? !a.cardId || !active.plan.cards.some((card) => card.id === a.cardId)
      : a.cardId !== null) ||
    a.kind !==
      (c.kind === "review" ? "review-assignment" : "correction-assignment")
  )
    return invalidState();
  return { kind: "valid" as const, a, subject };
}

function validateJvmReviewChecks(
  { c, state, active }: ReviewInput,
  subject: Subject,
  readJvmReviewChecks: JvmReviewCheckReader | undefined,
) {
  const jvmBuild = verifiedJvmReviewBuild(
    { ...c, state },
    subject,
    readJvmReviewChecks,
  );
  if (!jvmBuild) return false;
  const { checkReceipts, cardId } = subject;
  if (
    checkReceipts.some(
      (receipt) =>
        receipt.attemptId === c.attemptId || receipt.id === subject.reviewId,
    )
  )
    return false;
  const scope =
    cardId === null ? { scope: "stage" } : { scope: "card", cardId };
  return checksEvidenceComplete(
    active.profile,
    scope,
    checkReceipts.map(({ recipeId, id }) => ({ recipeId, receiptId: id })),
    checkReceipts,
    {
      runId: state.runId,
      planRef: c.planRef,
      candidate: subject.candidate,
      attempts: Object.fromEntries(
        checkReceipts.map(({ recipeId, attemptId }) => [recipeId, attemptId]),
      ),
      jvmBuild,
    },
  );
}

/** Derive the exact evidence envelope from an independently settled full review. */
export function reviewResultEvidence(intent: ReviewResultIntent) {
  if (intent.kind !== "review" || !("findings" in intent.result)) return null;
  const { worker, reviewer, ref, submissionId, scope } = intent.assignment;
  const parsed = parseReviewEvidence({
    version: 1,
    id: submissionId,
    planRef: intent.planRef,
    attemptId: intent.attemptId,
    candidate: intent.subject.candidate,
    scope,
    reviewedRef: ref,
    worker,
    reviewer,
    findings: intent.result.findings.flatMap(({ reports }) =>
      reports.map((finding) => ({
        id: finding.id,
        location: finding.location,
        severity: finding.priority,
        priority: finding.severity,
        rule: finding.rule,
        trigger: finding.trigger,
        impact: finding.impact,
        evidence: [finding.evidence],
        reproduction: finding.reproduction,
        expectedResolution: finding.resolution,
      })),
    ),
  });
  return parsed.success ? parsed.data : null;
}

function validateReviewer(
  { c, state, active }: ReviewInput,
  a: Assignment,
  subject: Subject,
  port: ContributorLookup,
) {
  const contributors = readContributors(
    port,
    state.runId,
    c.planRef,
    active.plan.cards.map((card) => card.id),
  );
  if (
    !contributors ||
    contributors.some(
      (entry) =>
        (a.scope === "stage" || entry.cardId === a.cardId) &&
        entry.actor === a.reviewer,
    ) ||
    (a.scope === "card" &&
      !contributors.some(
        (entry) =>
          entry.cardId === a.cardId &&
          entry.actor === a.worker &&
          entry.attemptId === subject.workerAttemptId &&
          (entry.role === "correction") ===
            (subject.correctionAttemptId !== null) &&
          (c.kind === "review" ||
            (entry.role === "correction" && entry.attemptId === a.attemptId)),
      ))
  )
    return freeze({
      kind: "rejected" as const,
      reason: "reviewer-not-independent" as const,
    });
  return { kind: "valid" as const, contributors };
}

function validateReviewSubmission(
  raw: unknown,
  a: Assignment,
  facts: ReviewFacts,
) {
  const submission = z
    .object({ reviewId: id, reviewer: id, ref: id, tree: id })
    .safeParse(raw);
  const f7aAssignment = facts.reviewAssignment(a.submissionId);
  if (
    !f7aAssignment ||
    f7aAssignment.worker !== a.worker ||
    f7aAssignment.reviewer !== a.reviewer ||
    f7aAssignment.scope !== a.scope ||
    f7aAssignment.ref !== a.ref ||
    f7aAssignment.tree !== a.candidate
  )
    return invalidState();
  if (
    !submission.success ||
    submission.data.reviewId !== a.submissionId ||
    submission.data.reviewer !== a.reviewer ||
    submission.data.ref !== a.ref ||
    submission.data.tree !== a.candidate
  )
    return invalidState();

  return { kind: "valid" as const, reservation: null, history: [] };
}

function validateCorrectionSubmission(
  { c, state }: ReviewInput,
  a: Assignment,
  contributors: Contributor[],
  facts: ReviewFacts,
  port: CorrectionLookup,
) {
  const submission = z
    .object({
      correctionId: id,
      worker: id,
      tree: id,
      recheck: z.object({ reviewer: id, tree: id }).optional(),
    })
    .safeParse(c.submission);
  const f7aAssignment = facts.correctionAssignment(a.submissionId);
  const reservation = correctionReservation.safeParse(
    port.correctionReservation?.(c.attemptId),
  );
  if (
    !reservation.success ||
    reservation.data.runId !== state.runId ||
    reservation.data.planRef !== c.planRef ||
    reservation.data.cardId !== a.cardId ||
    reservation.data.attemptId !== c.attemptId ||
    reservation.data.recheckId !== a.submissionId ||
    !f7aAssignment ||
    reservation.data.originalTree !== f7aAssignment.originalTree ||
    new Set(reservation.data.requiredFindingIds).size !==
      reservation.data.requiredFindingIds.length ||
    reservation.data.requiredFindingIds.length !==
      f7aAssignment.requiredIds.length ||
    reservation.data.requiredFindingIds.some(
      (id) => !f7aAssignment.requiredIds.includes(id),
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-correction" as const,
    });
  const previous = earlierCorrections(
    port,
    reservation.data,
    contributors
      .filter(
        (entry) =>
          entry.cardId === a.cardId &&
          entry.role === "correction" &&
          entry.attemptId !== c.attemptId,
      )
      .map((entry) => entry.attemptId),
  );
  if (!previous || !completeObligations(previous, reservation.data))
    return freeze({
      kind: "rejected" as const,
      reason: "stale-correction" as const,
    });
  if (
    f7aAssignment.worker !== a.worker ||
    f7aAssignment.reviewer !== a.reviewer ||
    f7aAssignment.newTree !== a.candidate ||
    a.scope !== "card"
  )
    return invalidState();
  if (
    !submission.success ||
    submission.data.correctionId !== a.submissionId ||
    submission.data.worker !== a.worker ||
    submission.data.tree !== a.candidate ||
    (submission.data.recheck &&
      (submission.data.recheck.reviewer !== a.reviewer ||
        submission.data.recheck.tree !== a.candidate))
  )
    return invalidState();

  return {
    kind: "valid" as const,
    reservation: reservation.data,
    history: previous,
  };
}

function invalidState() {
  return freeze({
    kind: "rejected" as const,
    reason: "invalid-state" as const,
  });
}
