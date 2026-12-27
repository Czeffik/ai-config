import {
  requestAuthorizedCorrection,
  type AuthorizedCorrectionIntent,
  type AuthorizedCorrectionPort,
} from "../delivery/correction.js";
import {
  finishStage,
  type FinishIntent,
  type FinishPort,
} from "../delivery/finish.js";
import {
  decideReview,
  type ReviewReservationIntent,
  type ReviewReservationPort,
} from "../delivery/review-reservation.js";
import {
  recordRoleReview,
  type ReviewResultIntent,
  type ReviewResultPort,
} from "../delivery/review-result.js";
import { readSubject, type Subject } from "../delivery/subject.js";
import {
  decideStageVerification,
  type StageVerificationIntent,
  type StageVerificationPort,
} from "../delivery/stage.js";
import { reviewReceipt } from "../delivery/review-binding.js";
import { matchingCheckRecord } from "../conflicts/checks.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
import type { DeepReadonly } from "../contracts.js";
import type { ReviewFacts } from "../review/contract.js";
import {
  authenticOrdinaryAuthority,
  ordinaryCheckKey,
  ordinaryRefAvailable,
  ordinaryCheckProof,
  sameOrdinaryCheckReceipts,
  type OrdinaryCheckGate,
  type OrdinaryCheckLookup,
  type OrdinaryCheckProof,
  type OrdinaryCheckRecord,
  type OrdinaryRun,
} from "./ordinary-checks.js";
import type { CardCommitIntent } from "../delivery/evidence.js";
import { inspectGuardedCommit } from "./worktrees.js";
import { same, snapshot, validVersion, type Owner } from "./identity.js";

type Digest = (payload: string) => string;
type Evidence = NonNullable<ReturnType<typeof ordinaryCheckProof>>;
type Basis = Pick<
  ReviewReservationIntent,
  "state" | "planRef" | "authority" | "expectedVersion"
>;
type ReviewedSubject = OrdinaryCheckProof["gate"]["subject"];

function rejected(reason: string) {
  return snapshot({ kind: "rejected" as const, reason });
}
function owner(c: Basis): Owner {
  return {
    runId: c.state.runId,
    repository: c.state.repository,
    planRef: c.planRef,
  };
}
function currentEvidence(
  c: Basis,
  digest: Digest,
  source: OrdinaryCheckLookup,
) {
  const evidence = ordinaryCheckProof(
    owner(c),
    c.expectedVersion,
    digest,
    source,
  );
  return evidence &&
    same(c.state, evidence.run.state) &&
    authenticOrdinaryAuthority(evidence.run, c.authority, source)
    ? evidence
    : null;
}
function isCurrentSubject(
  evidence: Evidence,
  subject: ReviewReservationIntent["subject"],
) {
  const s: ReviewedSubject = evidence.proof.gate.subject;
  return (
    subject.planRef === s.owner.planRef &&
    subject.runId === s.owner.runId &&
    subject.head === s.head &&
    subject.candidate === s.tree &&
    subject.ref === s.ref &&
    subject.cardId === (s.origin?.cardId ?? null) &&
    subject.workerAttemptId === (s.origin?.attemptId ?? null) &&
    subject.workerGeneration === (s.origin?.generation ?? null) &&
    (!s.origin || subject.worker === s.origin.worker) &&
    sameOrdinaryCheckReceipts(evidence.proof, subject.checkReceipts)
  );
}

export type OrdinaryReviewReservation = Readonly<{
  intent: ReviewReservationIntent;
  expected: Evidence;
}>;
interface OrdinaryReviewLookup extends OrdinaryCheckLookup {
  ordinaryReview(attemptId: string): OrdinaryReviewReservation | null;
}
export interface OrdinaryReviewPort
  extends OrdinaryReviewLookup, Omit<ReviewReservationPort, "apply"> {
  /** CAS the F3b reservation and the authoritative current checker provenance. */
  reserveReview(
    intent: OrdinaryReviewReservation,
  ): ReturnType<ReviewReservationPort["apply"]>;
}
function validateReviewReservation(
  intent: ReviewReservationIntent,
  digest: Digest,
  source: OrdinaryReviewLookup,
) {
  const expected = currentEvidence(intent, digest, source);
  if (
    !expected ||
    expected.run.phase !== "checked" ||
    expected.run.liveRole !== "none" ||
    !same(intent.links, expected.run.links) ||
    !isCurrentSubject(expected, intent.subject) ||
    source.ordinaryCheckAttempt(intent.attemptId) !== null ||
    source.ordinaryReview(intent.attemptId) !== null
  )
    return null;
  return expected;
}

export function decideOrdinaryReview(
  raw: unknown,
  digest: Digest,
  source: Omit<OrdinaryReviewPort, "reserveReview">,
) {
  const decision = decideReview(raw, source);
  if (decision.kind !== "eligible") return decision;
  const { intent } = decision;
  const expected = validateReviewReservation(intent, digest, source);
  if (!expected) return rejected("ordinary-review-evidence-unverified");
  return snapshot({
    kind: "eligible" as const,
    reservation: { intent, expected },
  });
}
export async function reserveOrdinaryReview(
  raw: unknown,
  digest: Digest,
  port: OrdinaryReviewPort,
) {
  const result = decideOrdinaryReview(raw, digest, port);
  if (result.kind !== "eligible") return result;
  const { reservation } = result;
  return (await port.reserveReview(reservation)).kind === "recorded"
    ? snapshot({
        kind: "reserved" as const,
        attemptId: reservation.intent.attemptId,
      })
    : rejected("ordinary-check-state-conflict");
}

export interface OrdinaryReviewResultPort
  extends OrdinaryReviewLookup, Omit<ReviewResultPort, "apply"> {
  recordReview(
    intent: ReviewResultIntent,
    expected: Evidence,
  ): ReturnType<ReviewResultPort["apply"]>;
}
function validateReviewResult(
  intent: ReviewResultIntent,
  digest: Digest,
  port: OrdinaryReviewResultPort,
) {
  const expected = currentEvidence(intent, digest, port);
  const review = port.ordinaryReview(intent.attemptId);
  if (
    !expected ||
    expected.run.phase !== intent.phase ||
    !review ||
    intent.kind !== "review" ||
    !same(review.expected.proof, expected.proof) ||
    review.intent.attemptId !== intent.attemptId ||
    review.intent.reviewer !== intent.assignment.reviewer ||
    !isCurrentSubject(expected, intent.subject)
  )
    return null;
  return expected;
}

/** F3b evaluates and binds the independent review. The CAS also compares the
 * checker provenance used when the review was reserved, including its attempts. */
export async function recordOrdinaryReview(
  raw: unknown,
  digest: Digest,
  facts: ReviewFacts,
  port: OrdinaryReviewResultPort,
) {
  return recordRoleReview(raw, facts, {
    assignment: (id) => port.assignment(id),
    contributors: (runId, planRef) => port.contributors?.(runId, planRef),
    currentSubject: (runId, planRef) => port.currentSubject?.(runId, planRef),
    correctionReservation: (id) => port.correctionReservation?.(id),
    async apply(intent) {
      const expected = validateReviewResult(intent, digest, port);
      if (!expected) return { kind: "conflict" };
      return port.recordReview(intent, expected);
    },
  });
}

type FailedCardBasis = Readonly<{
  run: OrdinaryRun;
  gate: OrdinaryCheckGate;
  record: OrdinaryCheckRecord;
}>;
export interface OrdinaryCorrectionPort
  extends
    OrdinaryCheckLookup,
    Omit<AuthorizedCorrectionPort, "apply" | "checkAttempt"> {
  reserveCorrection(
    intent: AuthorizedCorrectionIntent,
    expected: FailedCardBasis,
  ): ReturnType<AuthorizedCorrectionPort["apply"]>;
}
function validateFailedCard(
  intent: AuthorizedCorrectionIntent,
  digest: Digest,
  port: OrdinaryCorrectionPort,
): FailedCardBasis | null {
  const run = port.ordinaryRun(owner(intent));
  if (
    !run ||
    run.version !== intent.expectedVersion ||
    run.phase !== "fixing" ||
    run.liveRole !== "none" ||
    !same(intent.state, run.state) ||
    !same(intent.links, run.links) ||
    !authenticOrdinaryAuthority(run, intent.authority, port)
  )
    return null;
  if (
    !intent.failedAttemptId ||
    !intent.failedCheck ||
    run.subject.origin?.cardId !== intent.cardId
  )
    return null;
  const record = port.ordinaryCheckRecord(intent.failedAttemptId);
  const gate = port.ordinaryCheckGate(ordinaryCheckKey(run.subject));
  const failure = gate?.failures.find(
    (entry) => entry.attemptId === intent.failedAttemptId,
  );
  const active = run.state.history.at(-1);
  if (
    !active ||
    !gate ||
    gate.pending.length ||
    !same(gate.subject, run.subject) ||
    !record ||
    !failure ||
    failure.recordedVersion !== record.recordedVersion ||
    failure.receiptId !== intent.failedCheck.id ||
    failure.recipeId !== intent.failedCheck.recipeId ||
    !matchingCheckRecord(
      run.subject,
      intent.failedCheck,
      run.version,
      record,
    ) ||
    !same(active.profile.checker, record.attempt.checker) ||
    !active.profile.checks.some((recipe) =>
      same(recipe, record.attempt.recipe),
    ) ||
    evaluateOrdinaryFailurePlan(run, digest, active.head) === false
  )
    return null;
  return snapshot({ run, gate, record });
}

/** Project the trusted checker reservation to F3b. Its own correction limits,
 * scheduling, trigger and cohort checks still decide whether work may start. */
export async function requestOrdinaryCorrection(
  raw: unknown,
  digest: Digest,
  port: OrdinaryCorrectionPort,
) {
  return requestAuthorizedCorrection(raw, {
    integration: (id) => port.integration?.(id),
    activeEffects: (runId) => port.activeEffects?.(runId),
    schedule: (runId, planRef) => port.schedule?.(runId, planRef),
    step: (...args) => port.step?.(...args),
    priorAttempt: (id) => port.priorAttempt?.(id),
    correctionReservation: (id) => port.correctionReservation?.(id),
    correctionStarts: (...args) => port.correctionStarts?.(...args),
    currentCorrection: (...args) => port.currentCorrection?.(...args),
    checkAttempt(attemptId) {
      const attempt = port.ordinaryCheckAttempt(attemptId);
      const origin = attempt?.subject.origin;
      return attempt && origin
        ? {
            id: attempt.id,
            kind: "check-attempt",
            runId: attempt.subject.owner.runId,
            planRef: attempt.subject.owner.planRef,
            cardId: origin.cardId,
            candidate: attempt.subject.tree,
            recipeId: attempt.recipe.recipeId,
          }
        : null;
    },
    async apply(intent) {
      const failure = validateFailedCard(intent, digest, port);
      if (!failure) return { kind: "conflict" };
      return port.reserveCorrection(intent, failure);
    },
  });
}

// F3b validates the same approved plan in the correction decision. Keeping its
// canonical digest in the caller's command prevents a different profile there.
function evaluateOrdinaryFailurePlan(
  run: OrdinaryRun,
  digest: Digest,
  head: string,
) {
  return (
    evaluatePlanAuthorization({
      state: run.state,
      planRef: run.subject.owner.planRef,
      operator: run.state.owner,
      repository: run.subject.owner.repository,
      head,
      digest,
    }).kind === "eligible"
  );
}

type Verification = FinishIntent["verification"];
type StageReview = DeepReadonly<ReturnType<typeof reviewReceipt.parse>>;
export type OrdinaryVerificationPosition = Readonly<{
  currentId: string | null;
  readyId: string | null;
}>;
export type OrdinaryVerificationRecord = Readonly<{
  verification: Verification;
  proof: OrdinaryCheckProof;
  links: OrdinaryRun["links"];
  subject: StageVerificationIntent["subject"];
  review: StageReview;
  recordedVersion: number;
  eventId: string;
}>;
interface OrdinaryVerificationLookup extends OrdinaryReviewLookup {
  ordinaryVerification(id: string): OrdinaryVerificationRecord | null;
  verificationPosition(owner: Owner): OrdinaryVerificationPosition | null;
}
export type OrdinaryVerificationIntent = Readonly<{
  intent: StageVerificationIntent;
  expected: Evidence;
  record: OrdinaryVerificationRecord;
  position: OrdinaryVerificationPosition;
  nextPosition: OrdinaryVerificationPosition;
}>;
export interface OrdinaryVerificationPort
  extends OrdinaryVerificationLookup, Omit<StageVerificationPort, "apply"> {
  /** Compare exact F3b evidence and previous position. Preserve all prior
   * verification receipts and move the current pointer and readiness together. */
  recordVerification(
    intent: OrdinaryVerificationIntent,
  ): ReturnType<StageVerificationPort["apply"]>;
}
function verificationPosition(c: Basis, source: OrdinaryVerificationLookup) {
  const o = owner(c);
  const position = source.verificationPosition(o);
  if (
    !position ||
    (position.readyId !== null && position.readyId !== position.currentId)
  )
    return null;
  if (position.currentId === null) return { position, previous: null };
  const previous = source.ordinaryVerification(position.currentId);
  if (
    !previous ||
    previous.verification.id !== position.currentId ||
    previous.verification.planRef !== o.planRef ||
    previous.verification.runId !== o.runId ||
    !validVersion(previous.recordedVersion) ||
    previous.recordedVersion > c.expectedVersion
  )
    return null;
  return { position, previous };
}

function validateStageVerification(
  c: StageVerificationIntent,
  digest: Digest,
  port: Omit<OrdinaryVerificationPort, "recordVerification">,
) {
  const expected = currentEvidence(c, digest, port);
  const position = verificationPosition(c, port);
  const review = reviewReceipt.safeParse(port.codeReview(c.review.id));
  const approval = port.ordinaryReview(c.review.attemptId);
  if (
    !expected ||
    expected.run.phase !== "reviewed" ||
    expected.run.liveRole !== "none" ||
    !same(c.links, expected.run.links) ||
    !isCurrentSubject(expected, c.subject) ||
    !approval ||
    approval.intent.attemptId !== c.review.attemptId ||
    !same(approval.expected.proof, expected.proof) ||
    !same(approval.expected.run.links, expected.run.links) ||
    !review.success ||
    !position ||
    !validVersion(c.expectedVersion + 1) ||
    port.ordinaryVerification(c.verificationId) !== null ||
    (position.previous &&
      same(position.previous.proof, expected.proof) &&
      same(position.previous.review, review.data))
  )
    return null;
  return { expected, position: position.position, review: review.data };
}

export function decideOrdinaryVerification(
  raw: unknown,
  digest: Digest,
  port: Omit<OrdinaryVerificationPort, "recordVerification">,
) {
  const result = decideStageVerification(raw, port);
  if (result.kind !== "eligible") return result;
  const c = result.intent;
  const evidence = validateStageVerification(c, digest, port);
  if (!evidence) return rejected("ordinary-stage-evidence-unverified");
  const { expected, position, review } = evidence;
  const verification: Verification = {
    id: c.verificationId,
    runId: c.state.runId,
    planRef: c.planRef,
    head: c.observedHead,
    candidate: c.candidate,
  };
  const record: OrdinaryVerificationRecord = {
    verification,
    proof: expected.proof,
    links: expected.run.links,
    subject: c.subject,
    review,
    recordedVersion: c.expectedVersion + 1,
    eventId: c.eventId,
  };
  const intent: OrdinaryVerificationIntent = {
    intent: c,
    expected,
    record,
    position,
    nextPosition: { currentId: verification.id, readyId: null },
  };
  return snapshot({ kind: "eligible" as const, intent });
}
export async function recordOrdinaryVerification(
  raw: unknown,
  digest: Digest,
  port: OrdinaryVerificationPort,
) {
  const result = decideOrdinaryVerification(raw, digest, port);
  if (result.kind !== "eligible") return result;
  return (await port.recordVerification(result.intent)).kind === "recorded"
    ? snapshot({
        kind: "verified" as const,
        verification: result.intent.record.verification,
      })
    : rejected("ordinary-check-state-conflict");
}

export type OrdinaryFinishIntent = Readonly<{
  intent: FinishIntent;
  expected: Evidence;
  verification: OrdinaryVerificationRecord;
  position: OrdinaryVerificationPosition;
  nextPosition: OrdinaryVerificationPosition;
}>;
export interface OrdinaryFinishPort
  extends
    OrdinaryVerificationLookup,
    Pick<StageVerificationPort, "currentSubject" | "codeReview"> {
  acceptance(id: string): unknown;
  finish(intent: OrdinaryFinishIntent): ReturnType<FinishPort["apply"]>;
}
function validateStageFinish(
  intent: FinishIntent,
  digest: Digest,
  port: OrdinaryFinishPort,
) {
  const expected = currentEvidence(intent, digest, port);
  const cursor = verificationPosition(intent, port);
  const record = cursor?.previous;
  if (
    !expected ||
    expected.run.phase !== intent.phase ||
    expected.run.liveRole !== "none" ||
    !cursor ||
    !record ||
    !same(record.verification, intent.verification) ||
    !same(record.proof, expected.proof) ||
    !same(record.links, expected.run.links) ||
    !same(
      record.subject,
      readSubject(port, intent.state.runId, intent.planRef, "reviewed"),
    ) ||
    !same(record.review, validateCodeReview(port, record.subject)) ||
    (intent.action === "ready"
      ? cursor.position.readyId !== null
      : cursor.position.readyId !== record.verification.id ||
        !intent.acceptance ||
        !same(intent.acceptance, port.acceptance(intent.acceptance.id)))
  )
    return null;
  return { expected, record, position: cursor.position };
}

/** Keep the projection accepted by F3b while requiring the current checked and
 * reviewed subject, authenticated decision and latest verification position. */
export async function finishOrdinaryStage(
  raw: unknown,
  digest: Digest,
  port: OrdinaryFinishPort,
) {
  return finishStage(raw, {
    verification: (id) => port.ordinaryVerification(id)?.verification ?? null,
    async apply(intent) {
      const evidence = validateStageFinish(intent, digest, port);
      if (!evidence) return { kind: "conflict" };
      const { expected, record, position } = evidence;
      const next = {
        currentId: record.verification.id,
        readyId: record.verification.id,
      };
      return port.finish(
        snapshot({
          intent,
          expected,
          verification: record,
          position,
          nextPosition: next,
        }),
      );
    },
  });
}
function validateCodeReview(
  port: OrdinaryFinishPort,
  subject: Pick<Subject, "reviewId">,
) {
  const result =
    subject.reviewId &&
    reviewReceipt.safeParse(port.codeReview(subject.reviewId));
  return result && result.success ? result.data : null;
}

function validateCardCommitEvidence(
  delivery: CardCommitIntent,
  guard: Parameters<typeof inspectGuardedCommit>[1],
  digest: Digest,
  source: OrdinaryReviewLookup,
) {
  const expected = currentEvidence(delivery, digest, source);
  const review = source.ordinaryReview(delivery.review.attemptId);
  const origin = expected?.proof.gate.subject.origin;
  if (
    !expected ||
    expected.run.phase !== "reviewed" ||
    expected.run.liveRole !== "none" ||
    !origin ||
    origin.claimId !== guard.worktree.claimId ||
    origin.path !== guard.worktree.path ||
    !same(delivery.links, expected.run.links) ||
    !isCurrentSubject(expected, delivery.subject) ||
    !review ||
    review.intent.attemptId !== delivery.review.attemptId ||
    !same(review.expected.proof, expected.proof) ||
    !same(review.expected.run.links, expected.run.links) ||
    !ordinaryRefAvailable(expected.run) ||
    expected.run.refEffect?.state === "reserved"
  )
    return null;
  return expected;
}

/** Fence the F3b commit and its deferred Git effect with the same current checker
 * and independent review basis. The caller CASes this exact intent to reserve. */
export function decideOrdinaryCardCommit(
  raw: unknown,
  guard: Parameters<typeof inspectGuardedCommit>[1],
  digest: Digest,
  source: OrdinaryReviewLookup & Parameters<typeof inspectGuardedCommit>[2],
) {
  const result = inspectGuardedCommit(raw, guard, source);
  if (result.kind !== "eligible") return result;
  const { delivery } = result;
  const expected = validateCardCommitEvidence(delivery, guard, digest, source);
  if (!expected) return rejected("ordinary-card-evidence-unverified");
  return snapshot({
    ...result,
    expected,
    reservation: {
      id: guard.reservationId,
      expectedVersion: guard.expectedVersion,
      owner: owner(delivery),
      target: {
        kind: "commit" as const,
        update: result.update,
        ordinaryChecks: {
          gate: expected.proof.gate,
          target: expected.proof.target,
        },
      },
    },
  });
}
