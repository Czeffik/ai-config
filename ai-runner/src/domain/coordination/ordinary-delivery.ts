import {
  requestAuthorizedCorrection,
  type AuthorizedCorrectionIntent,
  type AuthorizedCorrectionPort,
  type JvmCorrectionObservation,
  type JvmCorrectionQuery,
  type JvmCorrectionStatus,
} from "../delivery/correction.js";
import {
  finishStage,
  type FinishIntent,
  type FinishPort,
  type JvmFinishObservation,
} from "../delivery/finish.js";
import {
  decideReview,
  type JvmReviewCheckReader,
  type ReviewReservationIntent,
  type ReviewReservationPort,
} from "../delivery/review-reservation.js";
import {
  recordRoleReview,
  reviewResultEvidence,
  type ReviewResultIntent,
  type ReviewResultPort,
} from "../delivery/review-result.js";
import {
  readSubject,
  sameReviewedSubject,
  type Subject,
} from "../delivery/subject.js";
import { checksEvidenceComplete, sameJvmBuildContext } from "../evidence.js";
import {
  decideStageVerification,
  type StageVerificationIntent,
  type StageVerificationPort,
} from "../delivery/stage.js";
import {
  passingCodeReview,
  reviewReceipt,
} from "../delivery/review-binding.js";
import {
  includesAuthors,
  readContributors,
  type Contributor,
} from "../delivery/contributors.js";
import { deliveryLink, validateDeliveryChain } from "../delivery/links.js";
import { checkBinding, matchingCheckRecord } from "../conflicts/checks.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
import type { DeepReadonly } from "../contracts.js";
import type { ReviewFacts } from "../review/contract.js";
import {
  authenticOrdinaryAuthority,
  ordinaryCardCheckProofAtStart,
  ordinaryCheckCurrent,
  ordinaryCheckKey,
  ordinaryRefAvailable,
  ordinaryCheckProof,
  sameOrdinaryCheckReceipts,
  type OrdinaryCheckGate,
  type OrdinaryCheckLookup,
  type OrdinaryCheckProof,
  type OrdinaryCheckRecord,
  type OrdinaryCheckObservation,
  type OrdinaryRefHold,
  type OrdinaryRun,
} from "./ordinary-checks.js";
import {
  decideCardCommit,
  type CardCommitIntent,
  type CardCommitPort,
} from "../delivery/evidence.js";
import {
  commitCandidateCurrent,
  inspectGuardedCommit,
  type OrdinaryCommitGit,
} from "./worktrees.js";
import type {
  EffectReservation,
  EffectSlot,
  RefUpdate,
} from "./effect-identity.js";
import {
  same,
  sameOwner,
  snapshot,
  validVersion,
  type Owner,
} from "./identity.js";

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
    sameJvmBuildContext(evidence.proof.jvmBuild, subject.jvmBuild) &&
    sameOrdinaryCheckReceipts(evidence.proof, subject.checkReceipts)
  );
}

function readJvmReviewChecks(
  digest: Digest,
  source: OrdinaryCheckLookup,
): JvmReviewCheckReader {
  return (request) => {
    const expected = currentEvidence(request, digest, source);
    if (
      !expected ||
      expected.run.phase !== request.phase ||
      !expected.proof.jvmBuild
    )
      return null;
    return {
      version: expected.run.version,
      ref: expected.run.subject.ref,
      build: expected.proof.jvmBuild,
      receipts: expected.proof.records.map(
        (record) => record.execution.receipt,
      ),
    };
  };
}

export type OrdinaryReviewReservation = Readonly<{
  intent: ReviewReservationIntent;
  expected: Evidence;
}>;
export type OrdinaryReviewSettlement = Readonly<{
  intent: ReviewResultIntent;
  expected: Evidence;
  recordedVersion: number;
}>;
export interface OrdinaryReviewLookup extends OrdinaryCheckLookup {
  ordinaryReview(attemptId: string): OrdinaryReviewReservation | null;
  /** Load the exact independently settled full review by attempt. */
  ordinaryReviewSettlement?(attemptId: string): OrdinaryReviewSettlement | null;
}
export interface OrdinaryReviewPort
  extends OrdinaryReviewLookup, Omit<ReviewReservationPort, "apply"> {
  /** Compare the current approval, checker proof and run under the reservation
   * guard. For JVM also reobserve Git against the exact sealed build. */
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
  const decision = decideReview(
    raw,
    source,
    readJvmReviewChecks(digest, source),
  );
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
  /** Compare the current approval, run and review assignment before writing. For
   * JVM revalidate the sealed Git build and compare the durable reservation. */
  recordReview(
    intent: ReviewResultIntent,
    expected: Evidence,
    reservation?: OrdinaryReviewReservation,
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
    !isCurrentSubject(expected, intent.subject) ||
    (expected.proof.jvmBuild &&
      (expected.run.liveRole !== "none" ||
        !sameJvmReviewReservation(review, intent, expected)))
  )
    return null;
  return { expected, review };
}

function sameJvmReviewReservation(
  review: OrdinaryReviewReservation,
  result: ReviewResultIntent,
  expected: Evidence,
) {
  const { intent, expected: reserved } = review;
  return (
    validVersion(reserved.run.version) &&
    reserved.run.version === intent.expectedVersion &&
    reserved.run.version < result.expectedVersion &&
    reserved.run.phase === "checked" &&
    reserved.run.liveRole === "none" &&
    same(reserved.run.state, expected.run.state) &&
    same(reserved.run.links, expected.run.links) &&
    same(reserved.proof, expected.proof) &&
    same(intent.state, expected.run.state) &&
    same(intent.links, expected.run.links) &&
    intent.planRef === result.planRef &&
    intent.planReviewId === result.planReviewId &&
    intent.approvalProofId === result.approvalProofId &&
    intent.attemptId === result.attemptId &&
    intent.scope.kind === result.assignment.scope &&
    intent.worker === result.assignment.worker &&
    intent.reviewer === result.assignment.reviewer &&
    same(intent.contributors, result.contributors) &&
    same(intent.subject, {
      ...result.subject,
      reviewAttemptId: null,
      reviewId: null,
    })
  );
}

/** F3b evaluates and binds the independent review. The CAS also compares the
 * checker provenance used when the review was reserved, including its attempts. */
export async function recordOrdinaryReview(
  raw: unknown,
  digest: Digest,
  facts: ReviewFacts,
  port: OrdinaryReviewResultPort,
) {
  return recordRoleReview(
    raw,
    facts,
    {
      ...(port.readCurrentApproval
        ? { readCurrentApproval: port.readCurrentApproval.bind(port) }
        : {}),
      assignment: (id) => port.assignment(id),
      contributors: (runId, planRef) => port.contributors?.(runId, planRef),
      currentSubject: (runId, planRef) => port.currentSubject?.(runId, planRef),
      correctionReservation: (id) => port.correctionReservation?.(id),
      async apply(intent) {
        const evidence = validateReviewResult(intent, digest, port);
        if (!evidence) return { kind: "conflict" };
        const { expected, review } = evidence;
        return expected.proof.jvmBuild
          ? port.recordReview(intent, expected, review)
          : port.recordReview(intent, expected);
      },
    },
    readJvmReviewChecks(digest, port),
  );
}

type FailedCardBasis = Readonly<{
  run: OrdinaryRun;
  gate: OrdinaryCheckGate;
  record: OrdinaryCheckRecord;
}>;
type JvmTriggerSettlement =
  | Readonly<{ kind: "check"; record: OrdinaryCheckRecord }>
  | Readonly<{
      kind: "review";
      reservation: OrdinaryReviewReservation;
      settlement: OrdinaryReviewSettlement;
    }>;
type JvmCorrectionBasis = JvmTriggerSettlement &
  Readonly<{
    run: OrdinaryRun;
    gate: OrdinaryCheckGate;
    observation: JvmCorrectionObservation;
  }>;
export interface OrdinaryCorrectionPort
  extends
    OrdinaryCheckLookup,
    Partial<
      Pick<OrdinaryReviewLookup, "ordinaryReview" | "ordinaryReviewSettlement">
    >,
    Omit<
      AuthorizedCorrectionPort,
      "apply" | "checkAttempt" | "currentJvmCorrection"
    > {
  /** Load trusted run accounting and owner holds for this card at the run version. */
  jvmCorrectionStatus?(
    owner: Owner,
    cardId: string,
  ): JvmCorrectionStatus | null;
  /** Under a single guard compare the intent, run, ledger, limits and current
   * trigger, including any review reservation. Revalidate complete approval,
   * the stopped worker, check records and live Git against the sealed build.
   * Then persist the correction reservation and event together. */
  reserveJvmCorrection?(
    intent: AuthorizedCorrectionIntent,
    expected: JvmCorrectionBasis,
  ): ReturnType<AuthorizedCorrectionPort["apply"]>;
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

function currentJvmCorrectionRun(
  query: JvmCorrectionQuery,
  port: OrdinaryCorrectionPort,
) {
  const run = port.ordinaryRun(query.owner);
  const subject = run?.subject;
  if (
    !run ||
    !subject ||
    subject.phase !== "ordinary-card" ||
    subject.origin.cardId !== query.cardId ||
    subject.origin.attemptId === query.trigger.attemptId ||
    !sameOwner(subject.owner, query.owner) ||
    !validVersion(run.version) ||
    run.phase !== "fixing" ||
    run.liveRole !== "none" ||
    run.checkerEffect !== null ||
    !ordinaryRefAvailable(run) ||
    run.refEffect?.state === "reserved" ||
    !authenticOrdinaryAuthority(run, query.authority, port)
  )
    return null;
  const exit = port.workerExit(subject.origin.attemptId);
  if (
    !exit ||
    exit.status !== "stopped" ||
    !sameOwner(exit.owner, subject.owner) ||
    !same(exit.origin, subject.origin) ||
    exit.sourceId !== subject.sourceId ||
    exit.head !== subject.head ||
    exit.tree !== subject.tree ||
    exit.ref !== subject.ref ||
    !validVersion(exit.observedVersion) ||
    exit.observedVersion < subject.generation ||
    exit.observedVersion > run.version
  )
    return null;
  return run;
}

type JvmCorrectionRun = NonNullable<ReturnType<typeof currentJvmCorrectionRun>>;
type JvmCorrectionTrigger = JvmTriggerSettlement &
  Pick<JvmCorrectionObservation, "evidence" | "sealedBuild">;

function approvedJvmRecord(
  record: OrdinaryCheckRecord,
  run: JvmCorrectionRun,
  git: JvmCorrectionObservation["git"],
  version = run.version,
) {
  const active = run.state.history.at(-1);
  return (
    active?.profile.version === 2 &&
    record.execution.receipt.version === 2 &&
    record.attempt.recipe.name !== "npm-test" &&
    record.attempt.target === null &&
    same(active.profile.checker, record.attempt.checker) &&
    active.profile.checks.some((recipe) =>
      same(recipe, record.attempt.recipe),
    ) &&
    matchingCheckRecord(
      run.subject,
      record.execution.receipt,
      version,
      record,
      git,
    )
  );
}

function currentJvmFailure(
  attemptId: string,
  run: JvmCorrectionRun,
  gate: OrdinaryCheckGate,
  git: JvmCorrectionObservation["git"],
  port: OrdinaryCorrectionPort,
): JvmCorrectionTrigger | null {
  const [failure] = gate.failures;
  const record = port.ordinaryCheckRecord(attemptId);
  if (
    gate.failures.length !== 1 ||
    !record?.attempt.jvmBuild ||
    !failure ||
    failure.attemptId !== attemptId ||
    record.attempt.id !== attemptId ||
    !same(record.attempt, port.ordinaryCheckAttempt(attemptId)) ||
    failure.recordedVersion !== record.recordedVersion ||
    failure.receiptId !== record.execution.receipt.id ||
    failure.recipeId !== record.execution.receipt.recipeId ||
    record.execution.receipt.passed ||
    !approvedJvmRecord(record, run, git)
  )
    return null;
  return {
    kind: "check",
    record,
    evidence: record.execution.receipt,
    sealedBuild: record.attempt.jvmBuild,
  };
}

function currentJvmReviewChecks(
  { run, gate, git, port }: JvmCorrectionReads,
  { expected, intent }: OrdinaryReviewSettlement,
) {
  const active = run.state.history.at(-1);
  const card = run.subject.origin;
  const { proof } = expected;
  return (
    !!active &&
    !!card &&
    !!proof.jvmBuild &&
    ordinaryCheckCurrent(proof, { run, gate }, run.version) &&
    proof.records.length === gate.current.length &&
    proof.records.every(
      (record) =>
        same(record, port.ordinaryCheckRecord(record.attempt.id)) &&
        same(record.attempt, port.ordinaryCheckAttempt(record.attempt.id)) &&
        gate.current.some((binding) => same(checkBinding(record), binding)) &&
        approvedJvmRecord(record, run, git, expected.run.version) &&
        sameJvmBuildContext(proof.jvmBuild, record.attempt.jvmBuild),
    ) &&
    isCurrentSubject(expected, intent.subject) &&
    checksEvidenceComplete(
      active.profile,
      { scope: "card", cardId: card.cardId },
      gate.current.map(({ recipeId, receiptId }) => ({ recipeId, receiptId })),
      proof.records.map(({ execution }) => execution.receipt),
      {
        runId: run.state.runId,
        planRef: active.ref,
        candidate: run.subject.tree,
        jvmBuild: proof.jvmBuild,
        attempts: Object.fromEntries(
          gate.current.map(({ recipeId, attemptId }) => [recipeId, attemptId]),
        ),
      },
    )
  );
}

type JvmCorrectionReads = Readonly<{
  run: JvmCorrectionRun;
  gate: OrdinaryCheckGate;
  git: JvmCorrectionObservation["git"];
  port: OrdinaryCorrectionPort;
}>;

function currentJvmBlockingReview(
  attemptId: string,
  basis: JvmCorrectionReads,
): JvmCorrectionTrigger | null {
  const { port, run } = basis;
  const settlement = port.ordinaryReviewSettlement?.(attemptId);
  const reservation = port.ordinaryReview?.(attemptId);
  const active = run.state.history.at(-1);
  if (!settlement || !reservation || !active) return null;
  const { intent, expected, recordedVersion } = settlement;
  const { subject } = intent;
  const sealedBuild = expected.proof.jvmBuild;
  const scope = reservation.intent.scope;
  if (
    !sealedBuild ||
    !validVersion(recordedVersion) ||
    recordedVersion !== intent.expectedVersion + 1 ||
    recordedVersion > run.version ||
    expected.run.version !== intent.expectedVersion ||
    expected.run.phase !== "checked" ||
    expected.run.liveRole !== "none" ||
    !same(expected.run.subject, run.subject) ||
    !same(expected.run.state, run.state) ||
    !same(expected.run.links, run.links) ||
    !same(intent.state, run.state) ||
    intent.kind !== "review" ||
    intent.phase !== "checked" ||
    intent.disposition !== "continue" ||
    intent.result.kind !== "blocked" ||
    intent.planRef !== active.ref ||
    intent.planReviewId !== active.review?.receiptId ||
    intent.approvalProofId !== active.approval?.proofId ||
    intent.attemptId !== attemptId ||
    scope.kind !== "card" ||
    scope.cardId !== subject.cardId ||
    !same(reservation.expected.run.subject, run.subject) ||
    !sameJvmReviewReservation(reservation, intent, expected) ||
    !matchesCardReviewAssignment(intent) ||
    !currentJvmReviewChecks(basis, settlement)
  )
    return null;
  const evidence = reviewResultEvidence(intent);
  return evidence &&
    evidence.findings.some(({ severity }) => severity !== "nice-to-have")
    ? { kind: "review", reservation, settlement, evidence, sealedBuild }
    : null;
}

function matchesCardReviewAssignment({
  assignment,
  subject,
  contributors,
  attemptId,
}: ReviewResultIntent) {
  return (
    assignment.kind === "review-assignment" &&
    assignment.scope === "card" &&
    assignment.runId === subject.runId &&
    assignment.planRef === subject.planRef &&
    assignment.cardId === subject.cardId &&
    assignment.candidate === subject.candidate &&
    assignment.ref === subject.ref &&
    assignment.worker === subject.worker &&
    assignment.reviewer !== subject.worker &&
    assignment.attemptId === attemptId &&
    subject.phase === "checked" &&
    subject.reviewAttemptId === attemptId &&
    assignment.submissionId === subject.reviewId &&
    same(assignment.subject, subject) &&
    contributors.some(
      ({ cardId, actor, attemptId, role }) =>
        cardId === subject.cardId &&
        actor === subject.worker &&
        attemptId === subject.workerAttemptId &&
        (role === "correction") === (subject.correctionAttemptId !== null),
    ) &&
    !contributors.some(
      ({ cardId, actor }) =>
        cardId === subject.cardId && actor === assignment.reviewer,
    ) &&
    subject.checkReceipts.every(
      ({ attemptId: checkAttemptId, id }) =>
        checkAttemptId !== attemptId && id !== subject.reviewId,
    )
  );
}

function readJvmCorrectionBasis(
  query: JvmCorrectionQuery,
  port: OrdinaryCorrectionPort,
): JvmCorrectionBasis | null {
  const run = currentJvmCorrectionRun(query, port);
  if (!run) return null;
  const gate = port.ordinaryCheckGate(ordinaryCheckKey(run.subject));
  const git = port.ordinaryJvmBuildFacts?.(run.subject);
  const status = port.jvmCorrectionStatus?.(query.owner, query.cardId);
  if (
    !gate ||
    !same(gate.subject, run.subject) ||
    gate.pending.length ||
    gate.retry ||
    !git ||
    !status ||
    status.stateVersion !== run.version
  )
    return null;
  const { attemptId, kind } = query.trigger;
  const trigger =
    kind === "check"
      ? currentJvmFailure(attemptId, run, gate, git, port)
      : currentJvmBlockingReview(attemptId, { run, gate, git, port });
  if (!trigger) return null;
  const { evidence, sealedBuild, ...settlement } = trigger;
  return snapshot({
    ...settlement,
    run,
    gate,
    observation: {
      status,
      sealedBuild,
      git,
      evidence,
      currentCheckReceiptIds: gate.current.map(({ receiptId }) => receiptId),
    },
  });
}

function reserveJvmCorrection(
  intent: AuthorizedCorrectionIntent,
  basis: JvmCorrectionBasis | null,
  port: OrdinaryCorrectionPort,
) {
  if (
    !basis ||
    !port.reserveJvmCorrection ||
    basis.run.version !== intent.expectedVersion ||
    basis.run.subject.origin?.attemptId === intent.attemptId ||
    port.ordinaryCheckAttempt(intent.attemptId) !== null ||
    port.ordinaryReview?.(intent.attemptId) != null ||
    !same(basis.run.state, intent.state) ||
    !same(basis.run.links, intent.links) ||
    !same(basis.run.workerEffects, intent.schedule.workerEffects) ||
    !same(basis.run.blockedCards, intent.schedule.blockedCards) ||
    !same(basis.run.corrections, intent.schedule.corrections)
  )
    return { kind: "conflict" } as const;
  return port.reserveJvmCorrection(intent, basis);
}

/** Project the trusted check or review settlement to the bounded correction decision. */
export async function requestOrdinaryCorrection(
  raw: unknown,
  digest: Digest,
  port: OrdinaryCorrectionPort,
) {
  let jvm: JvmCorrectionBasis | null = null;
  return requestAuthorizedCorrection(raw, {
    ...(port.readCurrentApproval
      ? { readCurrentApproval: port.readCurrentApproval.bind(port) }
      : {}),
    jvmCardProof: (query) => port.jvmCardProof?.(query),
    currentJvmCorrection(query) {
      jvm = readJvmCorrectionBasis(query, port);
      return jvm?.observation ?? null;
    },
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
      if (intent.jvmCorrection) return reserveJvmCorrection(intent, jvm, port);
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
type JvmPassingReview = Readonly<{
  reservation: OrdinaryReviewReservation;
  settlement: OrdinaryReviewSettlement;
}>;
type PassingReviewBasis = Pick<
  StageVerificationIntent,
  "review" | "subject" | "contributors" | "planReviewId" | "approvalProofId"
>;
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
  jvmReview?: JvmPassingReview;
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
  /** Compare the exact evidence and previous position under the writer guard.
   * For JVM compare the current approval and exact review settlement and reobserve
   * Git against the sealed check. Preserve prior verification receipts. */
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
  review: StageReview,
  digest: Digest,
  port: Omit<OrdinaryVerificationPort, "recordVerification">,
) {
  const expected = currentEvidence(c, digest, port);
  const position = verificationPosition(c, port);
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
    !position ||
    !validVersion(c.expectedVersion + 1) ||
    port.ordinaryVerification(c.verificationId) !== null ||
    (position.previous &&
      same(position.previous.proof, expected.proof) &&
      same(position.previous.review, review))
  )
    return null;
  const jvmReview = expected.proof.jvmBuild
    ? validateJvmPassingReview(c, expected, approval, port)
    : undefined;
  if (expected.proof.jvmBuild && !jvmReview) return null;
  return {
    expected,
    position: position.position,
    jvmReview,
  };
}

function validateJvmPassingReview(
  verification: PassingReviewBasis,
  current: Evidence,
  reservation: OrdinaryReviewReservation,
  port: OrdinaryReviewLookup,
): JvmPassingReview | null {
  const settlement = port.ordinaryReviewSettlement?.(
    verification.review.attemptId,
  );
  if (!settlement) return null;
  const { intent, expected, recordedVersion } = settlement;
  if (
    !validVersion(recordedVersion) ||
    recordedVersion !== intent.expectedVersion + 1 ||
    recordedVersion > current.run.version ||
    expected.run.version !== intent.expectedVersion ||
    expected.run.phase !== "checked" ||
    expected.run.liveRole !== "none" ||
    !same(expected.run.state, current.run.state) ||
    !same(expected.run.links, current.run.links) ||
    !same(expected.proof, current.proof) ||
    intent.kind !== "review" ||
    intent.phase !== "checked" ||
    intent.disposition !== "continue" ||
    intent.result.kind !== "passed" ||
    intent.planReviewId !== verification.planReviewId ||
    intent.approvalProofId !== verification.approvalProofId ||
    !same(intent.state, current.run.state) ||
    !same(intent.contributors, verification.contributors) ||
    !sameJvmReviewReservation(reservation, intent, current) ||
    !same(verification.subject, { ...intent.subject, phase: "reviewed" }) ||
    !same(reviewResultEvidence(intent), verification.review)
  )
    return null;
  return { reservation, settlement };
}

export function decideOrdinaryVerification(
  raw: unknown,
  digest: Digest,
  port: Omit<OrdinaryVerificationPort, "recordVerification">,
) {
  const result = decideStageVerification(
    raw,
    port,
    readJvmReviewChecks(digest, port),
  );
  if (result.kind !== "eligible") return result;
  const { intent: c, review } = result;
  const evidence = validateStageVerification(c, review, digest, port);
  if (!evidence) return rejected("ordinary-stage-evidence-unverified");
  const { expected, position, jvmReview } = evidence;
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
    ...(jvmReview ? { jvmReview } : {}),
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
  contributors?: readonly Contributor[];
  position: OrdinaryVerificationPosition;
  nextPosition: OrdinaryVerificationPosition;
}>;
export interface OrdinaryFinishPort
  extends
    OrdinaryVerificationLookup,
    Pick<
      StageVerificationPort,
      "currentSubject" | "codeReview" | "contributors"
    >,
    Pick<FinishPort, "authenticatedAcceptance"> {
  acceptance(id: string): unknown;
  /** Compare the current record, evidence and position under the run guard.
   * For JVM recheck the exact review reservation and settlement, contributor
   * inventory, verified approval, Git observations and decision proof. */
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
    !same(record.links, expected.run.links)
  )
    return null;
  const subject = readSubject(
    port,
    intent.state.runId,
    intent.planRef,
    "reviewed",
  );
  if (!subject || !same(record.subject, subject)) return null;
  const review = validateCodeReview(port, record.subject);
  if (
    !review ||
    !same(record.review, review) ||
    (intent.action === "ready"
      ? cursor.position.readyId !== null
      : cursor.position.readyId !== record.verification.id ||
        (!intent.jvm &&
          (!intent.acceptance ||
            !same(intent.acceptance, port.acceptance(intent.acceptance.id)))))
  )
    return null;
  const contributors = intent.jvm
    ? validateJvmFinishReview(intent, expected, subject, review, record, port)
    : null;
  if (intent.jvm && !contributors) return null;
  return {
    expected,
    record,
    position: cursor.position,
    ...(contributors ? { contributors } : {}),
  };
}

function validateJvmFinishReview(
  intent: FinishIntent,
  expected: Evidence,
  subject: Subject,
  review: ReturnType<typeof reviewReceipt.parse>,
  record: OrdinaryVerificationRecord,
  port: OrdinaryFinishPort,
) {
  const { run, proof } = expected;
  const active = run.state.history.at(-1);
  if (
    !active ||
    !same(
      intent.jvm?.observation,
      observeJvmOrdinaryFinish(run, intent, port),
    ) ||
    !proof.jvmBuild ||
    !record.jvmReview ||
    record.jvmReview.settlement.recordedVersion >= record.recordedVersion ||
    !isCurrentSubject(expected, subject) ||
    !sameReviewedSubject(subject, { ...review, jvmBuild: proof.jvmBuild }, null)
  )
    return null;

  const { runId, planRef } = subject;
  const links = deliveryLink.array().safeParse(run.links);
  const chain =
    links.success &&
    validateDeliveryChain(active, runId, planRef, links.data, port);
  const contributors = readContributors(
    port,
    runId,
    planRef,
    active.plan.cards.map(({ id }) => id),
  );
  const receipts = [
    review.review.id,
    intent.verification.id,
    ...subject.checkReceipts.map(({ id }) => id),
  ];
  const attempts = [
    review.review.attemptId,
    ...subject.checkReceipts.map(({ attemptId }) => attemptId),
  ];
  if (
    !chain ||
    !contributors ||
    !includesAuthors(contributors, chain.authors) ||
    new Set(receipts).size !== receipts.length ||
    receipts.some((id) => chain.receipts.includes(id)) ||
    new Set(attempts).size !== attempts.length ||
    attempts.some((id) => chain.attempts.includes(id)) ||
    !passingCodeReview(review, {
      runId,
      planRef,
      cardId: null,
      head: subject.head,
      candidate: subject.candidate,
      review: review.review,
      checkReceipts: subject.checkReceipts,
      contributors,
    })
  )
    return null;

  const reservation = port.ordinaryReview(review.review.attemptId);
  if (!reservation) return null;
  const currentReview = validateJvmPassingReview(
    {
      review: review.review,
      subject,
      contributors,
      planReviewId: intent.planReviewId,
      approvalProofId: intent.approvalProofId,
    },
    expected,
    reservation,
    port,
  );
  return currentReview && same(record.jvmReview, currentReview)
    ? contributors
    : null;
}

/** Keep the projection accepted by F3b while requiring the current checked and
 * reviewed subject, authenticated decision and latest verification position. */
export async function finishOrdinaryStage(
  raw: unknown,
  digest: Digest,
  port: OrdinaryFinishPort,
) {
  return finishStage(raw, {
    readCurrentApproval: (runId) => port.readCurrentApproval?.(runId) ?? null,
    authenticatedAcceptance: (runId, id) =>
      port.authenticatedAcceptance?.(runId, id) ?? null,
    observeJvmFinish: (intent) =>
      observeJvmOrdinaryFinish(port.ordinaryRun(owner(intent)), intent, port),
    verification: (id) => port.ordinaryVerification(id)?.verification ?? null,
    async apply(intent) {
      const evidence = validateStageFinish(intent, digest, port);
      if (!evidence) return { kind: "conflict" };
      const { expected, record, position, contributors } = evidence;
      const next = {
        currentId: record.verification.id,
        readyId: record.verification.id,
      };
      return port.finish(
        snapshot({
          intent,
          expected,
          verification: record,
          ...(contributors ? { contributors } : {}),
          position,
          nextPosition: next,
        }),
      );
    },
  });
}
function observeJvmOrdinaryFinish(
  run: OrdinaryRun | null,
  intent: FinishIntent,
  port: OrdinaryFinishPort,
): JvmFinishObservation | null {
  if (
    !run ||
    (run.phase !== "verified" && run.phase !== "ready") ||
    !same(run.state, intent.state) ||
    !authenticOrdinaryAuthority(run, intent.authority, port)
  )
    return null;
  const { head, tree, ref, clean } = run.subject;
  return {
    runId: run.state.runId,
    version: run.version,
    phase: run.phase,
    authority: intent.authority,
    observedHead: head,
    observedTree: tree,
    observedRef: ref,
    clean,
  };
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
  guard: Pick<Parameters<typeof inspectGuardedCommit>[1], "worktree">,
  expected: Evidence,
  source: OrdinaryReviewLookup,
) {
  const review = source.ordinaryReview(delivery.review.attemptId);
  const origin = expected.proof.gate.subject.origin;
  if (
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
    !same(review.expected.run.links, expected.run.links)
  )
    return null;
  if (!expected.proof.jvmBuild) return { expected };

  const jvmReview = validateJvmPassingReview(
    { ...delivery, contributors: delivery.proof.contributors },
    expected,
    review,
    source,
  );
  const reservedWorker = review.intent.reservation;
  if (
    !jvmReview ||
    !matchesCardReviewAssignment(jvmReview.settlement.intent) ||
    review.intent.scope.kind !== "card" ||
    review.intent.scope.cardId !== origin.cardId ||
    review.intent.workerAttemptId !== origin.attemptId ||
    reservedWorker?.attemptId !== origin.attemptId ||
    reservedWorker.generation !== origin.generation ||
    reservedWorker.claimId !== origin.claimId ||
    reservedWorker.path !== origin.path ||
    !same(review.expected.run.subject, expected.run.subject) ||
    !same(jvmReview.settlement.expected.run.subject, expected.run.subject) ||
    !same(delivery.jvmProof?.reviewedSubject, delivery.subject)
  )
    return null;
  return { expected, jvmReview };
}

/** Fence the F3b commit with the current checker and independent review basis.
 * The caller compares these records under the reservation guard. */
export function decideOrdinaryCardCommit(
  raw: unknown,
  guard: Parameters<typeof inspectGuardedCommit>[1],
  digest: Digest,
  source: OrdinaryReviewLookup & Parameters<typeof inspectGuardedCommit>[2],
) {
  const result = inspectGuardedCommit(raw, guard, source);
  if (result.kind !== "eligible") return result;
  const { delivery } = result;
  const expected = currentEvidence(delivery, digest, source);
  const evidence =
    expected && validateCardCommitEvidence(delivery, guard, expected, source);
  if (!evidence) return rejected("ordinary-card-evidence-unverified");
  const { expected: checked, jvmReview } = evidence;
  const jvmCommit = jvmReview
    ? { delivery, guard, expected: checked, jvmReview }
    : undefined;
  return snapshot({
    ...result,
    ...evidence,
    reservation: {
      id: guard.reservationId,
      expectedVersion: guard.expectedVersion,
      owner: owner(delivery),
      target: {
        kind: "commit" as const,
        update: result.update,
        ordinaryChecks: {
          gate: checked.proof.gate,
          target: checked.proof.target,
        },
        ...(jvmCommit ? { jvmCommit } : {}),
      },
    },
  });
}

export type JvmCardCommitBinding = Readonly<{
  delivery: CardCommitIntent;
  guard: Parameters<typeof inspectGuardedCommit>[1];
  expected: Evidence;
  jvmReview: JvmPassingReview;
}>;

export interface OrdinaryCommitStartLookup
  extends OrdinaryReviewLookup, Omit<CardCommitPort, "apply"> {
  /** Load the exact held effect by owner and reservation ID from custody. */
  ordinaryCommitSlot(owner: Owner, reservationId: string): EffectSlot | null;
  /** Reobserve the task ref/index and candidate worktree. Derive the child ID
   * from the live candidate and original Git preparation metadata in custody. */
  ordinaryCommitGit(
    owner: Owner,
    reservationId: string,
  ): OrdinaryCommitGit | null;
}

export type CardCommitTarget = Readonly<{
  kind: "commit";
  update: RefUpdate;
  ordinaryChecks: Pick<OrdinaryCheckProof, "gate" | "target">;
  jvmCommit?: JvmCardCommitBinding;
}>;

type CommitReservation = EffectReservation<CardCommitTarget>;
type CommitStartObservation = Readonly<{
  version: number;
  slot: EffectSlot | null;
  ordinaryCheck?: OrdinaryCheckObservation | undefined;
  refHold?: OrdinaryRefHold | null | undefined;
}>;

function currentCommitPreparation(
  prepared: CardCommitIntent,
  version: number,
  digest: Digest,
  source: OrdinaryCommitStartLookup,
) {
  const {
    subject: _subject,
    proof: _proof,
    jvmProof: _jvmProof,
    schedule: _schedule,
    planReviewId: _review,
    approvalProofId: _approval,
    ...request
  } = prepared;
  const fresh = decideCardCommit(
    {
      ...request,
      expectedVersion: version,
      digest,
    },
    source,
  );
  return fresh.kind === "eligible" &&
    same(prepared, {
      ...fresh.intent,
      expectedVersion: prepared.expectedVersion,
    })
    ? fresh.intent
    : null;
}

/** Re-prove the existing reservation from current independent custody. */
export function verifyJvmCardCommitStart(
  reservation: CommitReservation,
  observed: CommitStartObservation,
  run: OrdinaryRun,
  digest: Digest,
  source: OrdinaryCommitStartLookup,
) {
  const { id, owner, target, expectedVersion } = reservation;
  const binding = target.jvmCommit;
  const hold = observed.refHold;
  const slot = source.ordinaryCommitSlot(owner, id);
  if (
    !binding?.delivery?.jvmProof ||
    !binding.guard ||
    !binding.expected ||
    !binding.jvmReview ||
    !hold ||
    !slot ||
    slot.state !== "reserved" ||
    slot.generation !== expectedVersion + 1 ||
    !same(slot.reservation, reservation) ||
    !same(slot, observed.slot) ||
    run.version !== observed.version ||
    !same(run, observed.ordinaryCheck?.run) ||
    binding.delivery.expectedVersion !== expectedVersion ||
    binding.guard.expectedVersion !== expectedVersion ||
    binding.guard.reservationId !== id ||
    binding.guard.effectSlot !== null ||
    !same(run, {
      ...binding.expected.run,
      version: run.version,
      refEffect: hold,
    })
  )
    return null;

  const checked = ordinaryCardCheckProofAtStart(
    owner,
    run,
    hold,
    digest,
    source,
  );
  if (
    !checked?.verifiedApproval ||
    !same(checked.proof, binding.expected.proof) ||
    !same(checked.proof.gate, observed.ordinaryCheck?.gate) ||
    !same(target.ordinaryChecks, {
      gate: checked.proof.gate,
      target: checked.proof.target,
    })
  )
    return null;

  const git = source.ordinaryCommitGit(owner, id);
  const delivery = currentCommitPreparation(
    binding.delivery,
    run.version,
    digest,
    source,
  );
  if (
    !git ||
    !delivery ||
    !authenticOrdinaryAuthority(run, delivery.authority, source) ||
    !same(git.worktree, binding.guard.worktree) ||
    git.gitCommonDirectory !== binding.guard.gitCommonDirectory ||
    !commitCandidateCurrent(delivery, git, target.update) ||
    !sameOrdinaryCheckReceipts(checked.proof, delivery.checkReceipts) ||
    !sameJvmBuildContext(checked.proof.jvmBuild, delivery.jvmProof?.git.build)
  )
    return null;

  const review = validateCardCommitEvidence(delivery, git, checked, source);
  if (!review?.jvmReview || !same(review.jvmReview, binding.jvmReview))
    return null;

  const { verifiedApproval, ...evidence } = checked;
  return { verifiedApproval, jvmCommitStart: { slot, git, ...evidence } };
}
