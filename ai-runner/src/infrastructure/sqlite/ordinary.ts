import {
  earlierCorrections,
  requiredIds,
} from "../../domain/delivery/correction-binding.js";
import {
  correctionSources,
  evaluateBoundCorrection,
  saveCorrectionOutcome,
  type StoredCorrectionOutcome,
} from "./correction-outcome.js";
import { budgetStatus } from "../../domain/delivery/limits.js";
import { releaseRetainedReview } from "./worktree-release.js";
import { completedOutput } from "./role-output.js";
import {
  decideOrdinaryCheck,
  ordinaryCheckKey,
  ordinaryCheckProof,
  type OrdinaryCheckCompletion,
  type OrdinaryCheckExecution,
  type OrdinaryCheckGate,
  type OrdinaryCheckLookup,
  type OrdinaryCheckPort,
  type OrdinaryCheckRecord,
  type OrdinaryCheckAttempt,
  type OrdinaryRun,
} from "../../domain/coordination/ordinary-checks.js";
import {
  decideOrdinaryCardCommit,
  requestOrdinaryCorrection,
  type OrdinaryCorrectionPort,
  type OrdinaryFinishPort,
  type OrdinaryReviewPort,
  type OrdinaryReviewResultPort,
  type OrdinaryVerificationPort,
  type OrdinaryVerificationRecord,
  type OrdinaryVerificationPosition,
  type OrdinaryReviewReservation,
} from "../../domain/coordination/ordinary-delivery.js";
import {
  effectKey,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import {
  same,
  sameOwner,
  type Owner,
} from "../../domain/coordination/identity.js";
import {
  checkBinding,
  executionMatches,
} from "../../domain/conflicts/checks.js";
import type { TargetPin } from "../../domain/conflicts/target.js";
import { type Contributor } from "../../domain/delivery/contributors.js";
import {
  requestAuthorizedCorrection,
  type AuthorizedCorrectionIntent,
} from "../../domain/delivery/correction.js";
import {
  reviewEvidence,
  type ReviewEvidence,
} from "../../domain/operations.js";
import {
  correctionRecheck,
  type CorrectionReservation,
} from "../../domain/delivery/correction-binding.js";
import { reviewReceipt } from "../../domain/delivery/review-binding.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import { humanAttestation } from "../../domain/evidence.js";
import {
  reopenStoppedStep,
  reserveAttempt,
  reserveRole,
  schedule,
  step,
} from "./attempts.js";
import {
  effectSlot,
  holds,
  markEffect,
  ordinaryRun,
  reserveEffect,
  updateHolds,
} from "./effects.js";
import {
  authority,
  bump,
  currentRun,
  digest,
  requireApproval,
  requireRun,
  runEvent,
  runOwner,
  uniqueEvidence,
  verdict,
  writeRun,
  type Authority,
  type Reader,
  type Run,
  type Supervisor,
} from "./ledger.js";
import type { OfflineCheckResult } from "../checks/index.js";
import { requireCurrent, type Storage, type Transaction } from "./storage.js";

export type VerificationPosition = OrdinaryVerificationPosition;
const scope = (owner: Owner) => [owner.runId, owner.planRef];

type Proof = NonNullable<ReturnType<typeof ordinaryCheckProof>>;
type OrdinaryView = Omit<
  OrdinaryRun,
  "state" | "version" | "phase" | "refEffect" | "checkerEffect" | "liveRole"
>;
type Exit = NonNullable<ReturnType<OrdinaryCheckLookup["workerExit"]>>;
type Retry = NonNullable<ReturnType<OrdinaryCheckLookup["retryDecision"]>>;
type Acceptance = NonNullable<
  Parameters<OrdinaryFinishPort["finish"]>[0]["intent"]["acceptance"]
>;
type CardCommit = Extract<
  ReturnType<typeof decideOrdinaryCardCommit>,
  { kind: "eligible" }
>;

function checkerStart(
  tx: Reader,
  id: string,
): ReturnType<OrdinaryCheckLookup["ordinaryCheckerStart"]> {
  const slot = tx.get<EffectSlot>("effect", [id]);
  const startedVersion = tx.get<number>("effect-start", [id]);
  if (
    !slot ||
    startedVersion === null ||
    slot.generation === undefined ||
    slot.reservation.target.kind !== "ordinary-check" ||
    (slot.state !== "executing" && slot.state !== "uncertain")
  )
    return null;
  return {
    attempt: slot.reservation.target.attempt,
    state: slot.state,
    generation: slot.generation,
    startedVersion,
  };
}

function lookup(
  tx: Reader,
): OrdinaryCheckLookup & Pick<OrdinaryReviewPort, "ordinaryReview"> {
  return {
    ordinaryRun: (owner) => ordinaryRun(tx, owner),
    authority: (owner, id) => authority(tx, owner.runId, id),
    ordinaryCheckGate: (key) => tx.get<OrdinaryCheckGate>("ordinary-gate", key),
    ordinaryCheckAttempt: (id) =>
      tx.get<OrdinaryCheckAttempt>("ordinary-attempt", [id]),
    ordinaryCheckRecord: (id) =>
      tx.get<OrdinaryCheckRecord>("ordinary-check", [id]),
    ordinaryCheckerStart: (id) => checkerStart(tx, id),
    ordinaryExecution: (id) =>
      tx.get<OrdinaryCheckExecution>("ordinary-execution", [id]),
    retryDecision: (id) => tx.get<Retry>("ordinary-retry", [id]),
    workerExit: (id) => tx.get<Exit>("worker-exit", [id]),
    integration: (id) => tx.get("integration", [id]),
    workerReservation: (id) => tx.get("worker-reservation", [id]),
    workerCompletion: (id) => tx.get("worker-completion", [id]),
    correctionReservation: (id) => tx.get("correction-reservation", [id]),
    ordinaryReview: (id) =>
      tx.get<OrdinaryReviewReservation>("ordinary-review", [id]),
  };
}

function checkProof(tx: Reader, expected: Proof) {
  const owner = expected.run.subject.owner;
  const latest = ordinaryCheckProof(
    owner,
    expected.run.version,
    digest,
    lookup(tx),
  );
  requireCurrent(same(latest, expected));
}

export function verificationPosition(
  tx: Reader,
  runId: string,
  planRef: string,
) {
  return tx.get<VerificationPosition>("verification-position", [
    runId,
    planRef,
  ]);
}

export function comparePosition(
  tx: Reader,
  owner: Owner,
  position: VerificationPosition,
) {
  tx.expect("verification-position", scope(owner), position);
  requireCurrent(
    position.readyId === null || position.readyId === position.currentId,
  );
  if (position.currentId) {
    const known = tx.get<{ runId: string; planRef: string }>(
      "verification-owner",
      [position.currentId],
    );
    const record =
      tx.get<OrdinaryVerificationRecord>("ordinary-verification", [
        position.currentId,
      ]) ??
      tx.get<{ verification: OrdinaryVerificationRecord["verification"] }>(
        "synced-verification",
        [position.currentId],
      );
    requireCurrent(
      known?.runId === owner.runId &&
        known.planRef === owner.planRef &&
        record?.verification.id === position.currentId &&
        record.verification.runId === owner.runId &&
        record.verification.planRef === owner.planRef,
    );
  }
}

/** A verified HEAD or target change supersedes the active position while retaining receipts. */
export function retireVerification(
  tx: Transaction,
  owner: Owner,
  head: string,
  evidenceId: string,
) {
  const position = verificationPosition(tx, owner.runId, owner.planRef);
  if (!position?.currentId) return;
  comparePosition(tx, owner, position);
  tx.insert("verification-retirement", [...scope(owner), position.currentId], {
    position,
    head,
    evidenceId,
  });
  tx.put("verification-position", scope(owner), {
    currentId: null,
    readyId: null,
  });
}

export function retireOrdinaryHandoff(
  tx: Transaction,
  run: Run,
  pin: TargetPin,
) {
  const owner = pin.owner;
  const key = scope(owner);
  if (run.phase === "checked") {
    const current = ordinaryRun(tx, owner);
    const review = tx.get<OrdinaryReviewReservation["intent"]["subject"]>(
      "review-subject",
      key,
    );
    if (
      current?.subject.phase !== "ordinary-stage" ||
      !current.target ||
      current.target.pin?.id === pin.id ||
      review?.cardId !== null ||
      review.reviewAttemptId !== null
    )
      return false;
    requireCurrent(
      current.subject.head === pin.taskHead &&
        current.checkerEffect === null &&
        current.liveRole === "none" &&
        (current.refEffect === null ||
          current.refEffect.state === "observed" ||
          current.refEffect.state === "verified-absent"),
    );
    // No reviewer started for this check subject. Keep its attempts in the gate.
    tx.delete("ordinary-subject", key);
    tx.delete("review-subject", key);
    return true;
  }
  if (run.phase !== "verified" && run.phase !== "ready") return false;
  const position = verificationPosition(tx, owner.runId, owner.planRef);
  if (!position?.currentId) return false;
  const previous = tx.get<OrdinaryVerificationRecord>("ordinary-verification", [
    position.currentId,
  ]);
  if (!previous?.proof.target || previous.proof.target.mainTip === pin.mainTip)
    return false;
  const active = holds(tx, owner);
  requireCurrent(
    previous.verification.head === pin.taskHead &&
      active.checker === null &&
      active.role === "none" &&
      (active.ref === null ||
        active.ref.state === "observed" ||
        active.ref.state === "verified-absent"),
  );
  tx.expect("review-subject", key, previous.subject);
  reopenStoppedStep(tx, owner, previous.review.review.attemptId, "stage");
  // The stable check gate keeps its attempt history, pending checks and failures.
  tx.delete("ordinary-subject", key);
  tx.delete("review-subject", key);
  retireVerification(tx, owner, pin.taskHead, pin.id);
  return true;
}

export function recordVerification(
  tx: Transaction,
  owner: Owner,
  record: { verification: { id: string }; eventId: string },
  table: string,
) {
  uniqueEvidence(tx, table, record.verification.id, record);
  tx.insert("verification-owner", [record.verification.id], owner);
  runEvent(tx, owner, record.eventId, "stage-verified", record.verification);
  tx.put("verification-position", scope(owner), {
    currentId: record.verification.id,
    readyId: null,
  });
}

type RecheckInput = Readonly<{
  owner: Owner;
  expectedVersion: number;
  correctionAttemptId: string;
  workerObservationId: string;
  reviewerAttemptId: string;
  reviewerObservationId: string;
  responses?: readonly Readonly<{
    id: string;
    decision: "fixed" | "disputed";
    evidence: string;
  }>[];
  recheck?: Readonly<{
    reviewer: string;
    tree: string;
    findings: readonly Readonly<{
      id: string;
      decision: "resolved" | "reopened";
      evidence: string;
    }>[];
  }>;
}>;

type ReviewIntent = Parameters<OrdinaryReviewResultPort["recordReview"]>[0];

type BlockingReview = Readonly<{
  evidence: ReviewEvidence;
  proof: Proof["proof"];
}>;

function validateReviewEvidence(
  intent: Parameters<OrdinaryReviewResultPort["recordReview"]>[0],
  owner: Owner,
) {
  requireCurrent("findings" in intent.result);
  const { worker, reviewer, ref, submissionId } = intent.assignment;
  return reviewEvidence.parse({
    version: 1,
    id: submissionId,
    planRef: owner.planRef,
    attemptId: intent.attemptId,
    candidate: intent.subject.candidate,
    scope: intent.assignment.scope,
    reviewedRef: ref,
    worker,
    reviewer,
    findings: intent.result.findings.flatMap(({ reports }) =>
      reports.map((f) => ({
        id: f.id,
        location: f.location,
        severity: f.priority,
        priority: f.severity,
        rule: f.rule,
        trigger: f.trigger,
        impact: f.impact,
        evidence: [f.evidence],
        reproduction: f.reproduction,
        expectedResolution: f.resolution,
      })),
    ),
  });
}

function saveCorrection(
  tx: Transaction,
  owner: Owner,
  run: Run,
  intent: AuthorizedCorrectionIntent,
) {
  const key = [...scope(owner), intent.cardId];
  requireCurrent(
    same(
      tx.get("correction-start", key) ?? [],
      intent.correctionStarts.attempts,
    ) &&
      intent.correctionStarts.attempts.length <
        run.state.history.at(-1)!.profile.limits.corrections,
  );
  tx.expect("current-correction", key, intent.trigger);
  for (const earlier of intent.earlierCorrections)
    tx.expect("correction-reservation", [earlier.attemptId], earlier);
  reserveRole(
    tx,
    run,
    owner,
    intent,
    { kind: "correction", intent },
    intent.eventId,
  );
  tx.put("correction-start", key, [
    ...intent.correctionStarts.attempts,
    intent.attemptId,
  ]);
  if (intent.recheckId)
    tx.insert("correction-recheck-id", [intent.recheckId], intent.attemptId);
  tx.insert("correction-reservation", [intent.attemptId], {
    kind: "correction-reservation",
    runId: owner.runId,
    planRef: owner.planRef,
    cardId: intent.cardId,
    attemptId: intent.attemptId,
    originalTree: intent.candidate,
    sourceReceiptId: intent.trigger.evidence.id,
    sourceFindingIds: intent.sourceFindingIds,
    requiredFindingIds: intent.requiredFindings,
    recheckId: intent.recheckId,
  });
}

type ReopenedCorrection = Readonly<{
  outcomeId: string;
  originalReviewId: string;
  proof: Proof["proof"];
}>;

function canContinueCorrection(
  tx: Reader,
  owner: Owner,
  run: Run,
  correction: CorrectionReservation,
) {
  const limits = run.state.history.at(-1)?.profile.limits;
  const starts = tx.get<readonly string[]>("correction-start", [
    ...scope(owner),
    correction.cardId,
  ]);
  requireCurrent(limits && starts?.at(-1) === correction.attemptId);
  return (
    starts.length < limits.corrections &&
    run.sessionsStarted < limits.sessions &&
    budgetStatus(run.spentUsd, limits.budgetUsd) !== "exhausted"
  );
}

function continueReopenedCorrection(
  tx: Transaction,
  owner: Owner,
  run: Run,
  correction: CorrectionReservation,
  basis: Proof,
  reviewerAttemptId: string,
  outcomeId: string,
) {
  if (!canContinueCorrection(tx, owner, run, correction)) return "paused";
  const card = correction.cardId;
  const key = [...scope(owner), card];
  const scheduleRow = schedule(tx, run);
  requireCurrent(scheduleRow);
  const retained = correctionSources(tx, owner, card)[0];
  const source =
    retained && tx.get<BlockingReview>("blocking-review", [retained.id]);
  requireCurrent(source && same(source.evidence, retained));
  tx.put("schedule", scope(owner), {
    ...scheduleRow,
    checkedCardId: null,
    corrections: [...new Set([...scheduleRow.corrections, card])],
  });
  tx.put("current-correction", key, {
    runId: owner.runId,
    cardId: card,
    head: source.proof.gate.subject.head,
    evidence: source.evidence,
  });
  tx.put("reopened-correction", key, {
    outcomeId,
    originalReviewId: source.evidence.id,
    proof: basis.proof,
  } satisfies ReopenedCorrection);
  tx.put("blocking-review-step", key, reviewerAttemptId);
  reopenStoppedStep(tx, owner, correction.attemptId);
  return "fixing";
}

type RecheckBinding = Readonly<{
  workerObservationId: string;
  reviewerObservationId: string;
  submission: StoredCorrectionOutcome["submission"];
  proof: Proof["proof"];
}>;

function validatePassingReview(intent: ReviewIntent, owner: Owner) {
  return reviewReceipt.parse({
    kind: "code-review",
    runId: owner.runId,
    cardId: intent.subject.cardId,
    head: intent.subject.head,
    workerAttemptId: intent.subject.workerAttemptId,
    workerGeneration: intent.subject.workerGeneration,
    checkReceipts: intent.subject.checkReceipts,
    outcome: "passed",
    review: validateReviewEvidence(intent, owner),
  });
}

function publishPassingReview(
  tx: Transaction,
  owner: Owner,
  intent: ReviewIntent,
) {
  const receipt = validatePassingReview(intent, owner);
  uniqueEvidence(tx, "code-review", receipt.review.id, receipt);
  tx.put("review-subject", scope(owner), {
    ...intent.subject,
    phase: "reviewed",
    reviewId: receipt.review.id,
    reviewAttemptId: intent.attemptId,
  });
}

function publishBlockingReview(
  tx: Transaction,
  owner: Owner,
  basis: Proof,
  intent: ReviewIntent,
  enable: boolean,
) {
  const card = intent.subject.cardId;
  requireCurrent(card);
  const evidence = validateReviewEvidence(intent, owner);
  uniqueEvidence(tx, "blocking-review", evidence.id, {
    evidence,
    proof: basis.proof,
  } satisfies BlockingReview);
  if (enable) {
    const running = currentRun(tx, owner.runId);
    requireCurrent(running);
    const current = schedule(tx, running);
    requireCurrent(current);
    tx.put("schedule", scope(owner), {
      ...current,
      checkedCardId: null,
      corrections: [...new Set([...current.corrections, card])],
    });
    tx.put("current-correction", [...scope(owner), card], {
      runId: owner.runId,
      cardId: card,
      head: intent.subject.head,
      evidence,
    });
    tx.put("blocking-review-step", [...scope(owner), card], intent.attemptId);
  }
}

function validateStoredRecheck(
  tx: Transaction,
  id: string,
  intent: ReviewIntent,
  correction: CorrectionReservation,
) {
  const receipt = correctionRecheck.safeParse(
    tx.get("correction-recheck", [id]),
  );
  requireCurrent(
    receipt.success &&
      receipt.data.candidate === intent.subject.candidate &&
      receipt.data.attemptId === correction.attemptId &&
      same(receipt.data.requiredFindingIds, correction.requiredFindingIds),
  );
}

const parseCorrectionReceipt = correctionRecheck.parse;

/** Combine two independently durable decisions before changing the checked
 * subject or granting another attempt. The caller records the second input
 * and this projection in the same SQLite transaction. */
function finishFindingReview(
  tx: Transaction,
  owner: Owner,
  run: Run,
  basis: Proof,
  intent: ReviewIntent,
  correction: CorrectionReservation,
  canonical: StoredCorrectionOutcome,
): Run["phase"] {
  const id = correction.recheckId;
  requireCurrent(
    id &&
      intent.subject.correctionAttemptId === correction.attemptId &&
      sameOwner(owner, canonical.owner) &&
      canonical.correctionAttemptId === correction.attemptId &&
      canonical.reviewerAttemptId === intent.attemptId &&
      canonical.submission.tree === intent.subject.candidate,
  );
  tx.expect("review-result-proof", [intent.attemptId], basis.proof);
  const binding = tx.get<RecheckBinding>("correction-recheck-observation", [
    id,
  ]);
  requireCurrent(
    binding &&
      binding.reviewerObservationId === canonical.reviewerObservationId &&
      binding.workerObservationId === canonical.workerObservationId &&
      same(binding.proof, basis.proof) &&
      same(binding.submission, canonical.submission),
  );
  if (intent.result.kind === "blocked" && intent.disposition === "continue") {
    const evidence = validateReviewEvidence(intent, owner);
    const starts = tx.get<readonly string[]>("correction-start", [
      ...scope(owner),
      correction.cardId,
    ]);
    requireCurrent(starts);
    const history = earlierCorrections(lookup(tx), correction, starts);
    requireCurrent(history);
    const compatible = requiredIds(history, {
      sourceReceiptId: evidence.id,
      sourceFindingIds: evidence.findings
        .filter((finding) => finding.severity !== "nice-to-have")
        .map(({ id }) => id),
    });
    const retry =
      canonical.outcome.kind !== "paused" &&
      compatible !== null &&
      canContinueCorrection(tx, owner, run, correction);
    publishBlockingReview(tx, owner, basis, intent, retry);
    if (retry) reopenStoppedStep(tx, owner, correction.attemptId);
    return retry ? "fixing" : "paused";
  }
  if (intent.result.kind !== "passed" || canonical.outcome.kind === "paused")
    return "paused";
  if (canonical.outcome.kind === "blocked")
    return continueReopenedCorrection(
      tx,
      owner,
      run,
      correction,
      basis,
      intent.attemptId,
      id,
    );
  requireCurrent(canonical.outcome.kind === "passed");
  validateStoredRecheck(tx, id, intent, correction);
  const row = schedule(tx, run);
  requireCurrent(row);
  tx.put("schedule", scope(owner), {
    ...row,
    corrections: row.corrections.filter((card) => card !== correction.cardId),
  });
  tx.delete("current-correction", [...scope(owner), correction.cardId]);
  publishPassingReview(tx, owner, intent);
  return "reviewed";
}

function validateAcceptance(
  tx: Transaction,
  supervisor: Supervisor,
  attestation: Acceptance,
  proof: Authority,
) {
  const valid = humanAttestation.safeParse(attestation);
  const run = currentRun(tx, supervisor.runId);
  requireCurrent(
    valid.success &&
      run?.phase === "ready" &&
      attestation.kind === "acceptance" &&
      attestation.operator === run.state.owner &&
      proof.actor === run.state.owner &&
      runOwner(run).planRef === attestation.planRef,
  );
  tx.expect("authority", [supervisor.runId, proof.proofId], proof);
  const position = verificationPosition(
    tx,
    supervisor.runId,
    attestation.planRef,
  );
  const id = attestation.verificationReceiptId;
  requireCurrent(position?.readyId === id && position.currentId === id);
  const record =
    tx.get<OrdinaryVerificationRecord>("ordinary-verification", [id]) ??
    tx.get<{ verification: OrdinaryVerificationRecord["verification"] }>(
      "synced-verification",
      [id],
    );
  requireCurrent(
    record?.verification.head === attestation.head &&
      record.verification.runId === supervisor.runId,
  );
}

type OrdinaryPort = Readonly<{ correctionRecheck(id: string): unknown }> &
  OrdinaryCheckPort &
  OrdinaryReviewPort &
  OrdinaryReviewResultPort &
  OrdinaryCorrectionPort &
  OrdinaryVerificationPort &
  OrdinaryFinishPort;

type ObservedCheck = Extract<OfflineCheckResult, { kind: "observed" }>;
type CheckObservation = Readonly<{
  execution: OrdinaryCheckExecution;
  diagnostic: ObservedCheck;
  durationMs: number;
}>;

export function ordinary(store: Storage, supervisor: Supervisor) {
  const write = (change: (tx: Transaction) => void) =>
    writeRun(store, supervisor, supervisor.runId, change);
  const source = store.read(lookup);
  const port: OrdinaryPort & {
    record(
      intent: OrdinaryCheckCompletion,
      observation?: CheckObservation,
    ): ReturnType<OrdinaryCheckPort["record"]>;
  } = {
    ...source,
    schedule: (id, ref) =>
      store.read((tx) => {
        const run = currentRun(tx, id);
        return run && runOwner(run).planRef === ref ? schedule(tx, run) : null;
      }),
    activeEffects: (id) =>
      store.read((tx) => {
        const run = currentRun(tx, id);
        return run ? (schedule(tx, run)?.workerEffects ?? []) : null;
      }),
    step: (...key) => store.read((tx) => step(tx, key)),
    priorAttempt: (id) => store.read((tx) => tx.get("prior-attempt", [id])),
    currentSubject: (id, ref) =>
      store.read((tx) => tx.get("review-subject", [id, ref])),
    correctionRecheck: (id) =>
      store.read((tx) => tx.get("correction-recheck", [id])),
    codeReview: (id) => store.read((tx) => tx.get("code-review", [id])),
    assignment: (id) => store.read((tx) => tx.get("review-assignment", [id])),
    contributors: (runId, ref) =>
      store.read((tx) => tx.get("contributors", [runId, ref]) ?? []),
    correctionStarts: (runId, planRef, cardId) =>
      store.read((tx) => ({
        runId,
        planRef,
        cardId,
        attempts:
          tx.get<readonly string[]>("correction-start", [
            runId,
            planRef,
            cardId,
          ]) ?? [],
      })),
    currentCorrection: (runId, ref, cardId) =>
      store.read((tx) => tx.get("current-correction", [runId, ref, cardId])),
    ordinaryVerification: (id) =>
      store.read((tx) =>
        tx.get<OrdinaryVerificationRecord>("ordinary-verification", [id]),
      ),
    verificationPosition: (owner) =>
      store.read((tx) => verificationPosition(tx, owner.runId, owner.planRef)),
    acceptance: (id) => store.read((tx) => tx.get("human-acceptance", [id])),
    async reserve(intent) {
      return write((tx) => {
        const subject = intent.attempt.subject;
        const owner = subject.owner;
        const run = requireRun(tx, owner, intent.expected.run.version);
        requireCurrent(run.state.runId === supervisor.runId);
        const decision = decideOrdinaryCheck(
          {
            owner,
            subject,
            expectedVersion: run.version,
            recipeId: intent.attempt.recipe.recipeId,
            attemptId: intent.attempt.id,
            eventId: intent.eventId,
            authority: intent.authority,
            retry: intent.retry,
          },
          digest,
          lookup(tx),
        );
        requireCurrent(
          decision.kind === "eligible" && same(decision.intent, intent),
        );
        reserveAttempt(tx, owner, intent.attempt.id, "ordinary-check");
        tx.insert("ordinary-attempt", [intent.attempt.id], intent.attempt);
        if (intent.retry)
          tx.insert(
            "ordinary-retry-used",
            [intent.retry.id],
            intent.attempt.id,
          );
        reserveEffect(tx, intent.effect, null, intent.attempt.reservedVersion);
        tx.put("ordinary-gate", ordinaryCheckKey(subject), intent.next);
        runEvent(
          tx,
          owner,
          intent.eventId,
          "ordinary-check-reserved",
          intent.attempt,
        );
        bump(tx, run);
      });
    },
    async record(
      intent: OrdinaryCheckCompletion,
      observation?: CheckObservation,
    ) {
      const { record, expected } = intent;
      const { attempt, execution } = record;
      if (
        observation &&
        (!same(observation.execution, execution) ||
          observation.diagnostic.kind !== "observed" ||
          (observation.diagnostic.cleanup !== "confirmed" &&
            observation.diagnostic.cleanup !== "not-needed") ||
          !same(observation.diagnostic.receipt, execution.receipt) ||
          !Number.isSafeInteger(observation.durationMs) ||
          observation.durationMs < 0)
      )
        return "conflict" as const;
      return write((tx) => {
        const owner = attempt.subject.owner;
        const run = requireRun(tx, owner, expected.run.version);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            same(expected.run, ordinaryRun(tx, owner)) &&
            same(intent.start, checkerStart(tx, attempt.id)) &&
            same(intent.start.attempt, attempt) &&
            intent.start.startedVersion === execution.startedVersion &&
            intent.start.generation === execution.effectGeneration &&
            executionMatches(attempt, execution) &&
            record.recordedVersion === run.version + 1 &&
            execution.observedVersion <= run.version,
        );
        const key = ordinaryCheckKey(attempt.subject);
        tx.expect("ordinary-gate", key, expected.gate);
        tx.expect("ordinary-attempt", [attempt.id], attempt);
        const slot = tx.get<EffectSlot>("effect", [attempt.id]);
        requireCurrent(
          slot &&
            same(slot, effectSlot(tx, effectKey(slot.reservation))) &&
            same(expected.run.checkerEffect, {
              attemptId: attempt.id,
              state: intent.start.state,
              generation: intent.start.generation,
            }),
        );
        if (observation) {
          const key = [...scope(owner), attempt.id];
          tx.insert("checker-diagnostics", key, observation.diagnostic);
          tx.insert("checker-measurement", key, {
            receiptId: execution.receipt.id,
            durationMs: observation.durationMs,
          });
          uniqueEvidence(tx, "ordinary-execution", execution.id, execution);
        } else {
          tx.expect("ordinary-execution", [execution.id], execution);
        }
        tx.insert("ordinary-check", [attempt.id], record);
        tx.insert("ordinary-execution-used", [execution.id], attempt.id);
        uniqueEvidence(
          tx,
          "check-receipt",
          execution.receipt.id,
          execution.receipt,
        );
        tx.put("ordinary-gate", key, intent.next);
        markEffect(tx, slot, "observed");
        updateHolds(tx, owner, { checker: null });
        if (intent.disposition === "correction" && attempt.subject.origin) {
          const card = attempt.subject.origin.cardId;
          const scheduleRow = schedule(tx, run);
          requireCurrent(scheduleRow);
          tx.put("schedule", scope(owner), {
            ...scheduleRow,
            corrections: [...new Set([...scheduleRow.corrections, card])],
          });
          tx.put("current-correction", [...scope(owner), card], {
            runId: owner.runId,
            cardId: card,
            head: attempt.subject.head,
            evidence: execution.receipt,
          });
          const correction = tx.get<CorrectionReservation>(
            "correction-reservation",
            [attempt.subject.origin.attemptId],
          );
          if (correction && canContinueCorrection(tx, owner, run, correction))
            reopenStoppedStep(tx, owner, correction.attemptId);
        }
        if (intent.disposition === "passed") {
          const bindings = intent.next.current;
          const records = bindings.map((b) =>
            tx.get<OrdinaryCheckRecord>("ordinary-check", [b.attemptId]),
          );
          requireCurrent(
            records.every(
              (entry, i) => entry && same(checkBinding(entry), bindings[i]),
            ),
          );
          const origin = attempt.subject.origin;
          if (origin && tx.get("correction-reservation", [origin.attemptId])) {
            const key = [...scope(owner), origin.cardId];
            const predecessor = tx.get<string>("blocking-review-step", key);
            if (predecessor) {
              reopenStoppedStep(tx, owner, predecessor);
              tx.delete("blocking-review-step", key);
            }
          }
          tx.put("review-subject", scope(owner), {
            runId: owner.runId,
            planRef: owner.planRef,
            phase: "checked",
            head: attempt.subject.head,
            candidate: attempt.subject.tree,
            ref: attempt.subject.ref,
            cardId: origin?.cardId ?? null,
            workerAttemptId: origin?.attemptId ?? null,
            workerGeneration: origin?.generation ?? null,
            worker:
              origin?.worker ??
              tx
                .get<readonly Contributor[]>("contributors", scope(owner))
                ?.at(-1)?.actor ??
              run.state.owner,
            correctionAttemptId:
              origin && tx.get("correction-reservation", [origin.attemptId])
                ? origin.attemptId
                : null,
            checkReceipts: records.map((entry) => entry!.execution.receipt),
            reviewId: null,
            reviewAttemptId: null,
          });
          const checkedSchedule = schedule(tx, { ...run, phase: "checked" });
          requireCurrent(checkedSchedule);
          tx.put("schedule", scope(owner), {
            ...checkedSchedule,
            checkedCardId: origin?.cardId ?? null,
          });
        }
        runEvent(tx, owner, intent.eventId, "ordinary-check-recorded", record);
        bump(tx, run, { phase: intent.nextPhase });
      });
    },
    async reserveReview(reservation) {
      return verdict(
        write((tx) => {
          const { expected, intent } = reservation;
          const owner = expected.run.subject.owner;
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(owner.runId === supervisor.runId);
          checkProof(tx, expected);
          tx.expect("review-subject", scope(owner), intent.subject);
          requireCurrent(
            same(
              tx.get("contributors", scope(owner)) ?? [],
              intent.contributors,
            ),
          );
          if (intent.reservation)
            tx.expect(
              "worker-reservation",
              [intent.reservation.attemptId],
              intent.reservation,
            );
          reserveRole(
            tx,
            run,
            owner,
            intent,
            { kind: "ordinary-review", ...reservation },
            intent.eventId,
          );
          tx.insert("ordinary-review", [intent.attemptId], reservation);
        }),
      );
    },
    async recordReview(intent, expected) {
      return verdict(
        write((tx) => {
          const owner = expected.run.subject.owner;
          requireCurrent(owner.runId === supervisor.runId);
          const previous = tx.get<ReviewIntent>("review-result", [
            intent.attemptId,
          ]);
          if (previous) {
            requireCurrent(same(previous, intent));
            tx.expect(
              "review-result-proof",
              [intent.attemptId],
              expected.proof,
            );
            return;
          }
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId && run.phase === intent.phase,
          );
          checkProof(tx, expected);
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          tx.expect("review-subject", scope(owner), intent.subject);
          tx.expect("review-assignment", [intent.attemptId], intent.assignment);
          requireCurrent(
            same(
              tx.get("contributors", scope(owner)) ?? [],
              intent.contributors,
            ),
          );
          const earlier = tx.get<OrdinaryReviewReservation>("ordinary-review", [
            intent.attemptId,
          ]);
          const completed = tx.get<RoleCompletionIntent>("role-result", [
            owner.runId,
            intent.attemptId,
          ]);
          const observed = completed?.evidence.observation.result;
          requireCurrent(
            earlier &&
              same(earlier.expected.proof, expected.proof) &&
              observed?.kind === "review" &&
              same(observed.submission, intent.submission) &&
              same(completed?.evidence.review, intent.result),
          );
          const correctionId = intent.subject.correctionAttemptId;
          const correction =
            correctionId &&
            tx.get<CorrectionReservation>("correction-reservation", [
              correctionId,
            ]);
          if (correctionId)
            requireCurrent(
              correction &&
                correction.cardId === intent.subject.cardId &&
                correction.originalTree !== intent.subject.candidate,
            );
          tx.insert("review-result", [intent.attemptId], intent);
          tx.insert("review-result-proof", [intent.attemptId], expected.proof);
          runEvent(
            tx,
            owner,
            intent.eventId,
            "ordinary-review-recorded",
            intent.result,
          );
          if (correction && correction.recheckId) {
            const canonical = tx.get<StoredCorrectionOutcome>(
              "correction-outcome",
              [correction.recheckId],
            );
            bump(
              tx,
              run,
              canonical
                ? {
                    phase: finishFindingReview(
                      tx,
                      owner,
                      run,
                      expected,
                      intent,
                      correction,
                      canonical,
                    ),
                  }
                : {},
            );
            return;
          }
          if (intent.result.kind === "passed") {
            if (correction) {
              const row = schedule(tx, run);
              requireCurrent(row);
              tx.put("schedule", scope(owner), {
                ...row,
                corrections: row.corrections.filter(
                  (card) => card !== correction.cardId,
                ),
              });
              tx.delete("current-correction", [
                ...scope(owner),
                correction.cardId,
              ]);
            }
            publishPassingReview(tx, owner, intent);
            bump(tx, run, { phase: "reviewed" });
          } else if (
            intent.result.kind === "blocked" &&
            intent.disposition === "continue" &&
            intent.subject.cardId
          ) {
            publishBlockingReview(tx, owner, expected, intent, true);
            bump(tx, run, { phase: "fixing" });
          } else bump(tx, run, { phase: "paused" });
        }),
      );
    },
    async reserveCorrection(intent, expected) {
      return verdict(
        write((tx) => {
          const owner = expected.run.subject.owner;
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId &&
              same(ordinaryRun(tx, owner), expected.run),
          );
          tx.expect(
            "ordinary-gate",
            ordinaryCheckKey(expected.gate.subject),
            expected.gate,
          );
          tx.expect(
            "ordinary-check",
            [expected.record.attempt.id],
            expected.record,
          );
          saveCorrection(tx, owner, run, intent);
        }),
      );
    },
    async recordVerification(input) {
      return verdict(
        write((tx) => {
          const { expected, intent, record, position, nextPosition } = input;
          const owner = expected.run.subject.owner;
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId &&
              run.phase === "reviewed" &&
              record.recordedVersion === run.version + 1 &&
              same(expected.proof, record.proof) &&
              same(nextPosition, {
                currentId: record.verification.id,
                readyId: null,
              }),
          );
          checkProof(tx, expected);
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          comparePosition(tx, owner, position);
          tx.expect("review-subject", scope(owner), record.subject);
          tx.expect("code-review", [record.review.review.id], record.review);
          recordVerification(tx, owner, record, "ordinary-verification");
          releaseRetainedReview(
            tx,
            owner,
            record.review.review.attemptId,
            "ordinary-verification",
            record.verification.id,
            record.verification.candidate,
          );
          bump(tx, run, { phase: "verified" });
        }),
      );
    },
    async finish(input) {
      return verdict(
        write((tx) => {
          const { intent, expected, verification, position, nextPosition } =
            input;
          const owner = expected.run.subject.owner;
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId &&
              run.phase === intent.phase &&
              position.currentId === verification.verification.id &&
              same(nextPosition, {
                currentId: position.currentId,
                readyId: position.currentId,
              }),
          );
          checkProof(tx, expected);
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          comparePosition(tx, owner, position);
          tx.expect(
            "ordinary-verification",
            [verification.verification.id],
            verification,
          );
          tx.expect("review-subject", scope(owner), verification.subject);
          tx.expect(
            "code-review",
            [verification.review.review.id],
            verification.review,
          );
          if (intent.action === "accept") {
            requireCurrent(
              intent.acceptance && position.readyId === position.currentId,
            );
            tx.expect(
              "human-acceptance",
              [intent.acceptance.id],
              intent.acceptance,
            );
            tx.insert("accepted", scope(owner), intent.acceptance);
          } else requireCurrent(position.readyId === null);
          tx.put("verification-position", scope(owner), nextPosition);
          runEvent(
            tx,
            owner,
            intent.eventId,
            intent.action === "accept" ? "stage-accepted" : "stage-ready",
            verification.verification,
          );
          bump(tx, run, {
            phase: intent.action === "accept" ? "accepted" : "ready",
          });
        }),
      );
    },
  };
  const publicPort: OrdinaryPort = port;
  return {
    port: publicPort,
    checkWithObservation(
      execution: OrdinaryCheckExecution,
      diagnostic: ObservedCheck,
      durationMs: number,
    ): OrdinaryCheckPort {
      const observation = { execution, diagnostic, durationMs };
      return {
        ...port,
        ordinaryExecution: (id) => (execution.id === id ? execution : null),
        record: (intent) => port.record(intent, observation),
      };
    },
    requestCorrection(raw: unknown) {
      if (
        typeof raw !== "object" ||
        raw === null ||
        !("review" in raw) ||
        raw.review === null
      )
        return requestOrdinaryCorrection(raw, digest, port);
      return requestAuthorizedCorrection(raw, {
        ...port,
        async apply(intent) {
          return verdict(
            write((tx) => {
              const owner = {
                runId: intent.state.runId,
                repository: intent.state.repository,
                planRef: intent.planRef,
              };
              const run = requireRun(tx, owner, intent.expectedVersion);
              const basis = ordinaryCheckProof(
                owner,
                run.version,
                digest,
                lookup(tx),
              );
              const review = intent.review;
              const blocked =
                review &&
                tx.get<BlockingReview>("blocking-review", [review.id]);
              const key = [...scope(owner), intent.cardId];
              const reopened = tx.get<ReopenedCorrection>(
                "reopened-correction",
                key,
              );
              const result =
                reopened &&
                tx.get<StoredCorrectionOutcome>("correction-outcome", [
                  reopened.outcomeId,
                ]);
              requireCurrent(
                owner.runId === supervisor.runId &&
                  run.phase === "fixing" &&
                  basis?.run.liveRole === "none" &&
                  basis.run.subject.origin?.cardId === intent.cardId &&
                  blocked &&
                  same(blocked.evidence, review),
              );
              if (reopened) {
                requireCurrent(
                  result?.outcome.kind === "blocked" &&
                    result.correctionAttemptId ===
                      intent.priorAttempt?.attemptId &&
                    reopened.originalReviewId === blocked.evidence.id &&
                    same(reopened.proof, basis.proof),
                );
                tx.insert(
                  "correction-base-tree",
                  [intent.attemptId],
                  basis.run.subject.tree,
                );
                tx.delete("reopened-correction", key);
              } else requireCurrent(same(blocked.proof, basis.proof));
              saveCorrection(tx, owner, run, intent);
            }),
          );
        },
      });
    },
    reviewResult: (attemptId: string) =>
      store.read((tx) => tx.get<ReviewIntent>("review-result", [attemptId])),
    correctionOutcome: (id: string) =>
      store.read((tx) =>
        tx.get<StoredCorrectionOutcome>("correction-outcome", [id]),
      ),
    recordCorrectionRecheck(input: RecheckInput) {
      return write((tx) => {
        const {
          owner,
          correctionAttemptId,
          reviewerAttemptId,
          workerObservationId,
          reviewerObservationId,
        } = input;
        requireCurrent(owner.runId === supervisor.runId);
        const correction = tx.get<CorrectionReservation>(
          "correction-reservation",
          [correctionAttemptId],
        );
        const recheckId = correction?.recheckId;
        requireCurrent(
          recheckId &&
            correction.runId === owner.runId &&
            correction.planRef === owner.planRef,
        );
        const previous = tx.get<StoredCorrectionOutcome>("correction-outcome", [
          recheckId,
        ]);
        if (previous) {
          requireCurrent(
            same(previous.owner, owner) &&
              previous.correctionAttemptId === correctionAttemptId &&
              previous.workerObservationId === workerObservationId &&
              previous.reviewerAttemptId === reviewerAttemptId &&
              previous.reviewerObservationId === reviewerObservationId &&
              (input.responses === undefined ||
                same(input.responses, previous.submission.responses)) &&
              (input.recheck === undefined ||
                same(input.recheck, previous.submission.recheck)),
          );
          return;
        }
        const run = requireRun(tx, owner, input.expectedVersion);
        const worker = tx.get<RoleCompletionIntent>("role-result", [
          owner.runId,
          correctionAttemptId,
        ]);
        const review = tx.get<RoleCompletionIntent>("role-result", [
          owner.runId,
          reviewerAttemptId,
        ]);
        const work = worker?.evidence.observation;
        const inspected = review?.evidence.observation;
        const basis = ordinaryCheckProof(
          owner,
          run.version,
          digest,
          lookup(tx),
        );
        requireCurrent(
          run.state.runId === supervisor.runId &&
            run.phase === "checked" &&
            correction?.recheckId &&
            correction.planRef === owner.planRef &&
            correction.runId === owner.runId &&
            work?.assignment.role === "correction" &&
            work.exit === "stopped" &&
            work.observationId === workerObservationId &&
            work.result.kind === "candidate" &&
            inspected?.assignment.role === "reviewer" &&
            inspected.exit === "stopped" &&
            inspected.observationId === reviewerObservationId &&
            inspected.assignment.reviewSubject?.workerAttemptId ===
              correctionAttemptId &&
            inspected.assignment.input === work.result.tree &&
            (review?.evidence.review?.kind === "passed" ||
              review?.evidence.review?.kind === "blocked" ||
              review?.evidence.review?.kind === "paused") &&
            sameOwner(work.assignment, owner) &&
            sameOwner(inspected.assignment, owner) &&
            basis?.run.liveRole === "none" &&
            basis.run.subject.origin?.attemptId === correctionAttemptId &&
            basis.run.subject.tree === work.result.tree,
        );
        const assigned = tx.get<OrdinaryReviewReservation>("ordinary-review", [
          reviewerAttemptId,
        ]);
        requireCurrent(
          assigned &&
            same(assigned.expected.proof, basis.proof) &&
            assigned.intent.attemptId === reviewerAttemptId &&
            assigned.intent.reviewer === inspected.assignment.actor,
        );
        requireCurrent(worker && review);
        const responses = completedOutput(tx, worker);
        const findingReview = completedOutput(tx, review);
        requireCurrent(
          responses?.kind === "correction" &&
            findingReview?.kind === "recheck" &&
            responses.correctionId === correction.recheckId &&
            findingReview.correctionId === correction.recheckId &&
            responses.worker === work.assignment.actor &&
            findingReview.reviewer === inspected.assignment.actor &&
            findingReview.tree === work.result.tree,
        );
        const { reviewer, tree, findings } = findingReview;
        const stage = {
          correctionId: correction.recheckId,
          worker: responses.worker,
          tree,
          responses: responses.responses,
          recheck: { reviewer, tree, findings },
        };
        requireCurrent(
          (input.responses === undefined ||
            same(input.responses, stage.responses)) &&
            (input.recheck === undefined || same(input.recheck, stage.recheck)),
        );
        const outcome = evaluateBoundCorrection(
          tx,
          correction,
          stage,
          reviewer,
        );
        requireCurrent(
          outcome.kind === "passed" ||
            outcome.kind === "paused" ||
            outcome.kind === "blocked",
        );
        const canonical = {
          owner,
          correctionAttemptId,
          workerObservationId,
          reviewerAttemptId,
          reviewerObservationId,
          outcome,
          submission: stage,
        } satisfies StoredCorrectionOutcome;
        saveCorrectionOutcome(tx, canonical);
        tx.insert("correction-recheck-observation", [recheckId], {
          workerObservationId,
          reviewerObservationId,
          submission: stage,
          proof: basis.proof,
        } satisfies RecheckBinding);
        if (outcome.kind === "passed") {
          const receipt = parseCorrectionReceipt({
            kind: "correction-recheck",
            id: recheckId,
            runId: owner.runId,
            planRef: owner.planRef,
            cardId: correction.cardId,
            attemptId: correctionAttemptId,
            originalTree: correction.originalTree,
            candidate: stage.tree,
            requiredFindingIds: correction.requiredFindingIds,
            outcome: "passed",
          });
          uniqueEvidence(tx, "correction-recheck", receipt.id, receipt);
        }
        const general = tx.get<ReviewIntent>("review-result", [
          reviewerAttemptId,
        ]);
        bump(
          tx,
          run,
          general
            ? {
                phase: finishFindingReview(
                  tx,
                  owner,
                  run,
                  basis,
                  general,
                  correction,
                  canonical,
                ),
              }
            : {},
        );
      });
    },
    observeExecution(execution: OrdinaryCheckExecution) {
      return write((tx) => {
        const owner = execution.subject.owner;
        const run = requireRun(tx, owner);
        const attempt = tx.get<OrdinaryCheckAttempt>("ordinary-attempt", [
          execution.attemptId,
        ]);
        const start = checkerStart(tx, execution.attemptId);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            attempt &&
            start &&
            same(start.attempt, attempt) &&
            executionMatches(attempt, execution) &&
            start.startedVersion === execution.startedVersion &&
            start.generation === execution.effectGeneration &&
            execution.observedVersion <= run.version,
        );
        uniqueEvidence(tx, "ordinary-execution", execution.id, execution);
      });
    },
    recordRetry(decision: Retry) {
      return write((tx) => {
        const owner = decision.subject.owner;
        const run = requireRun(tx, owner, decision.expectedVersion);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            same(authority(tx, owner.runId, decision.proofId), {
              actor: run.state.owner,
              proofId: decision.proofId,
            }) &&
            decision.actor === run.state.owner,
        );
        uniqueEvidence(tx, "ordinary-retry", decision.id, decision);
      });
    },
    recordAcceptance(attestation: Acceptance, proof: Authority) {
      return write((tx) => {
        validateAcceptance(tx, supervisor, attestation, proof);
        uniqueEvidence(tx, "human-acceptance", attestation.id, attestation);
      });
    },
    observeSubject(
      view: OrdinaryView,
      expectedVersion: number,
      exit: Exit | null,
    ) {
      return write((tx) => {
        const owner = view.subject.owner;
        const run = requireRun(tx, owner, expectedVersion);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            run.phase !== "accepted" &&
            same(tx.get("links", scope(owner)) ?? [], view.links) &&
            same(schedule(tx, run)?.workerEffects ?? [], view.workerEffects) &&
            same(schedule(tx, run)?.blockedCards ?? [], view.blockedCards) &&
            same(schedule(tx, run)?.corrections ?? [], view.corrections),
        );
        const origin = view.subject.origin;
        if (origin) {
          const result = tx.get<RoleCompletionIntent>("role-result", [
            owner.runId,
            origin.attemptId,
          ]);
          requireCurrent(
            exit?.status === "stopped" &&
              result?.state === "candidate-pending" &&
              same(exit.origin, origin) &&
              sameOwner(exit.owner, owner) &&
              exit.sourceId === view.subject.sourceId &&
              exit.tree === view.subject.tree &&
              exit.ref === view.subject.ref &&
              exit.head === view.subject.head &&
              result.evidence.observation.result.kind === "candidate" &&
              result.evidence.observation.result.tree === exit.tree,
          );
          tx.put("worker-exit", [origin.attemptId], exit);
        } else
          requireCurrent(
            !exit && view.links.at(-1)?.commit === view.subject.head,
          );
        if (view.target) tx.expect("target-pin", scope(owner), view.target.pin);
        const retired =
          view.subject.phase === "ordinary-stage" &&
          view.target?.pin &&
          retireOrdinaryHandoff(tx, run, view.target.pin);
        tx.put("ordinary-subject", scope(owner), view);
        bump(tx, run, retired ? { phase: "checking" } : {});
      });
    },
    reserveCardCommit(decision: CardCommit) {
      return write((tx) => {
        const { expected, delivery } = decision;
        const owner = expected.run.subject.owner;
        const run = requireRun(tx, owner, delivery.expectedVersion);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            holds(tx, owner).checker === null,
        );
        checkProof(tx, expected);
        requireApproval(
          tx,
          run,
          delivery.state,
          delivery.authority,
          delivery.planReviewId,
          delivery.approvalProofId,
        );
        tx.expect("review-subject", scope(owner), delivery.subject);
        reserveEffect(tx, decision.reservation);
        tx.expect(
          "worktree",
          [decision.guard.worktree.id],
          decision.guard.worktree,
        );
        tx.expect(
          "code-review",
          [delivery.proof.codeReview.review.id],
          delivery.proof.codeReview,
        );
        tx.insert(
          "commit-intent",
          [...scope(owner), delivery.intent.cardId],
          decision,
        );
        runEvent(
          tx,
          owner,
          delivery.eventId,
          "card-commit-reserved",
          decision.reservation,
        );
        bump(tx, run);
      });
    },
  };
}
