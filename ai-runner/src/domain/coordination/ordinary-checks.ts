import {
  checkAttemptMatchesBuild,
  checkBinding,
  executionMatches,
  matchingCheckRecord,
  newCheckGate,
  prepareCheckAttempt,
  reserveCheck,
  settleCheck,
  type CheckAttempt,
  type CheckExecution,
  type CheckGate,
  type CheckRecord,
} from "../conflicts/checks.js";
import type { DeepReadonly } from "../contracts.js";
import {
  validateDeliveryChain,
  deliveryLink,
  type IntegrationLookup,
} from "../delivery/links.js";
import {
  correctionReservation,
  type CorrectionLookup,
} from "../delivery/correction-binding.js";
import { selectCard, type workerEffect } from "../delivery/selection.js";
import {
  readCompletion,
  readWorker,
  type CompletionLookup,
} from "../delivery/worker.js";
import { checksEvidenceComplete, type MachineReceipt } from "../evidence.js";
import type { JvmBuildContext, JvmBuildFacts } from "../jvm-build-context.js";
import {
  evaluatePlanAuthorization,
  type CurrentDraftPlanApprovalReader,
  type PlanState,
} from "../plans/lifecycle.js";
import {
  gitObject,
  id,
  same,
  sameOwner,
  snapshot,
  validVersion,
  type Owner,
} from "./identity.js";
import { z } from "zod";

import {
  targetPinMatches,
  type TargetBranches,
  type TargetDeliveryHistory,
  type TargetPin,
} from "../conflicts/target.js";

type Link = z.infer<typeof deliveryLink>;
type Authority = Readonly<{ actor: string; proofId: string }>;
type Digest = (payload: string) => string;

type Origin = Readonly<{
  cardId: string;
  attemptId: string;
  claimId: string;
  generation: number;
  path: string;
  worker: string;
}>;

/** An independently observed candidate. Generation orders changes to the source
 * even if the same Git objects and ref appear again. */
export type OrdinaryCheckSubject = Readonly<{
  owner: Owner;
  sourceId: string;
  generation: number;
  head: string;
  tree: string;
  ref: string;
  clean: boolean;
}> &
  (
    | Readonly<{ phase: "ordinary-stage"; origin: null }>
    | Readonly<{ phase: "ordinary-card"; origin: Origin }>
  );

export type OrdinaryRun = DeepReadonly<{
  state: PlanState;
  version: number;
  phase:
    | "implementing"
    | "fixing"
    | "checking"
    | "checked"
    | "reviewed"
    | "verified"
    | "ready"
    | "paused"
    | "accepted";
  subject: OrdinaryCheckSubject;
  links: Link[];
  liveRole: "none" | "running" | "uncertain";
  refEffect: OrdinaryRefHold | null;
  checkerEffect: OrdinaryCheckerHold | null;
  target: OrdinaryTargetObservation | null;
  workerEffects: z.infer<typeof workerEffect>[];
  blockedCards: string[];
  corrections: string[];
}>;

/** Projection of the authoritative task-ref effect slot, compared with the
 * checker reservation. Null records verified absence of a hold. */
export type OrdinaryRefHold = Readonly<{
  id: string;
  repository: string;
  ref: string;
  parent: string;
  state:
    "reserved" | "executing" | "uncertain" | "observed" | "verified-absent";
}>;

export function ordinaryRefAvailable(run: OrdinaryRun) {
  const hold = run.refEffect;
  if (hold === null) return true;
  const branch = run.state.history.at(-1)?.profile.target.branch;
  return (
    !!hold &&
    hold.repository === run.state.repository &&
    hold.ref === `refs/heads/${branch}` &&
    gitObject.safeParse(hold.parent).success &&
    id.safeParse(hold.id).success &&
    (hold.state === "reserved" ||
      hold.state === "observed" ||
      hold.state === "verified-absent")
  );
}

function ordinaryRefSettled(run: OrdinaryRun, ownReservation?: string) {
  return (
    ordinaryRefAvailable(run) &&
    (run.refEffect?.state !== "reserved" || run.refEffect.id === ownReservation)
  );
}

/** Exclusive run-level hold written with the checker slot. */
export type OrdinaryCheckerHold = Readonly<{
  attemptId: string;
  generation: number;
  state: "executing" | "uncertain";
}>;

export type OrdinaryTargetObservation = Readonly<{
  owner: Owner;
  branches: TargetBranches;
  pin: TargetPin | null;
  ancestors: Readonly<{
    taskHead: string;
    mainTip: string;
    base: string;
  }> | null;
  observedVersion: number;
}>;

type ReadyTarget = TargetBranches &
  Readonly<{
    pin: TargetPin | null;
    history: TargetDeliveryHistory;
  }>;

/** Disabled sync comes from the approved profile. Otherwise require the exact
 * independently observed current pin and proof that main is an ancestor. */
function validateReadyTarget(run: OrdinaryRun): ReadyTarget | null | undefined {
  const { subject, target } = run;
  const active = run.state.history.at(-1);
  if (
    !active ||
    active.ref !== subject.owner.planRef ||
    active.status !== "approved"
  )
    return undefined;
  if (
    subject.phase === "ordinary-card" ||
    active.profile.sync.policy === "none"
  )
    return null;
  if (
    !target ||
    !sameOwner(target.owner, subject.owner) ||
    !validVersion(target.observedVersion) ||
    target.observedVersion > run.version ||
    target.observedVersion < subject.generation
  )
    return undefined;
  const { branches: b, pin, ancestors } = target;
  // Admission validates the full receipts. Deferred effects compare this same
  // immutable lineage with the run's independently loaded current links.
  const history: TargetDeliveryHistory = {
    baseline: active.head,
    links: run.links.map(({ id, parent, commit }) => ({ id, parent, commit })),
  };
  if (
    b.repository !== subject.owner.repository ||
    b.taskRef !== `refs/heads/${subject.ref}` ||
    b.taskRef !== `refs/heads/${active.profile.target.branch}` ||
    b.taskHead !== subject.head ||
    b.mainRef !== "refs/heads/main" ||
    b.mainRef === b.taskRef ||
    !gitObject.safeParse(b.mainTip).success ||
    (pin
      ? !targetPinMatches(
          pin,
          b,
          subject.owner,
          active.profile.target.mainTip,
          active.review?.receiptId,
          active.approval?.proofId,
          history,
        )
      : b.mainTip !== active.profile.target.mainTip) ||
    (b.taskHead !== b.mainTip &&
      (!ancestors ||
        ancestors.taskHead !== b.taskHead ||
        ancestors.mainTip !== b.mainTip ||
        ancestors.base !== b.mainTip))
  )
    return undefined;
  return { ...b, pin, history };
}

type WorkerExit = Readonly<{
  status: "running" | "stopped" | "uncertain";
  owner: Owner;
  origin: Origin;
  sourceId: string;
  head: string;
  tree: string;
  ref: string;
  observedVersion: number;
}>;
export type OrdinaryCheckAttempt = CheckAttempt<OrdinaryCheckSubject> &
  Readonly<{ target: ReadyTarget | null }>;
export type OrdinaryCheckExecution = CheckExecution<OrdinaryCheckSubject> &
  Readonly<{ effectGeneration: number }>;
export type OrdinaryCheckRecord = Omit<
  CheckRecord<OrdinaryCheckSubject>,
  "attempt" | "execution"
> &
  Readonly<{
    attempt: OrdinaryCheckAttempt;
    execution: OrdinaryCheckExecution;
    eventId: string;
  }>;
export type OrdinaryCheckGate = CheckGate<OrdinaryCheckSubject>;
export type OrdinaryRetryDecision = Readonly<{
  id: string;
  actor: string;
  proofId: string;
  subject: OrdinaryCheckSubject;
  failureReceiptId: string;
  attemptId: string;
  expectedVersion: number;
}>;
export type OrdinaryCheckKey = readonly [
  repository: string,
  runId: string,
  planRef: string,
  cardId: string | null,
];
export function ordinaryCheckKey(s: OrdinaryCheckSubject): OrdinaryCheckKey {
  return [
    s.owner.repository,
    s.owner.runId,
    s.owner.planRef,
    s.origin?.cardId ?? null,
  ];
}

type CheckerStart = Readonly<{
  attempt: OrdinaryCheckAttempt;
  startedVersion: number;
  generation: number;
  state: "executing" | "uncertain";
}>;

function checkerReservation(attempt: OrdinaryCheckAttempt) {
  return snapshot({
    id: attempt.id,
    expectedVersion: attempt.expectedVersion,
    owner: attempt.subject.owner,
    target: { kind: "ordinary-check" as const, attempt },
  });
}

export interface OrdinaryCheckLookup
  extends IntegrationLookup, CompletionLookup, CorrectionLookup {
  /** Load the live run, task ref and exact current target pin by owner, independently of command selections. */
  ordinaryRun(owner: Owner): OrdinaryRun | null;
  authority(owner: Owner, proofId: string): Authority | null;
  /** A verified absence is null. The index is stable across rechecks and candidates. */
  ordinaryCheckGate(key: OrdinaryCheckKey): OrdinaryCheckGate | null;
  ordinaryCheckAttempt(attemptId: string): OrdinaryCheckAttempt | null;
  ordinaryCheckRecord(attemptId: string): OrdinaryCheckRecord | null;
  ordinaryCheckerStart(attemptId: string): CheckerStart | null;
  ordinaryExecution(observationId: string): OrdinaryCheckExecution | null;
  retryDecision(id: string): OrdinaryRetryDecision | null;
  workerExit(attemptId: string): WorkerExit | null;
  readCurrentApproval?: CurrentDraftPlanApprovalReader;
  /** Observe the exact checked tree and its parent or HEAD independently of the attempt and receipt. */
  ordinaryJvmBuildFacts?(subject: OrdinaryCheckSubject): JvmBuildFacts | null;
}
type Reserve = Readonly<{
  owner: Owner;
  subject: OrdinaryCheckSubject;
  expectedVersion: number;
  recipeId: string;
  attemptId: string;
  eventId: string;
  authority: Authority;
  retry: OrdinaryRetryDecision | null;
}>;
type Complete = Readonly<{
  owner: Owner;
  expectedVersion: number;
  attemptId: string;
  observationId: string;
  eventId: string;
}>;
type VerifiedApproval = NonNullable<
  Extract<
    ReturnType<typeof evaluatePlanAuthorization>,
    { kind: "eligible" }
  >["verifiedApproval"]
>;
type Expected = Readonly<{
  run: OrdinaryRun;
  gate: OrdinaryCheckGate | null;
  verifiedApproval?: VerifiedApproval;
}>;
export type OrdinaryCheckIntent = DeepReadonly<{
  expected: Expected;
  next: OrdinaryCheckGate;
  attempt: OrdinaryCheckAttempt;
  effect: ReturnType<typeof checkerReservation>;
  authority: Authority;
  retry: OrdinaryRetryDecision | null;
  worker: NonNullable<ReturnType<typeof checkableCard>> | null;
  correction: ReturnType<typeof validateCorrection>;
  eventId: string;
}>;
export type OrdinaryCheckCompletion = Readonly<{
  expected: Expected;
  next: OrdinaryCheckGate;
  record: OrdinaryCheckRecord;
  start: CheckerStart;
  eventId: string;
  disposition: "correction" | "paused" | "incomplete" | "passed" | "historical";
  nextPhase: OrdinaryRun["phase"];
  checkerHold: null;
}>;
export interface OrdinaryCheckPort extends OrdinaryCheckLookup {
  /** CAS run, source/claim and role state, stable gate, authority and decision.
   * Insert the globally unused attempt, reserved checker effect slot and event
   * together. For JVM compare the exact verified approval state/version and
   * revalidate the sealed build against live Git under the guard. Only the
   * effect start transition can authorize execution. */
  reserve(intent: OrdinaryCheckIntent): Promise<"recorded" | "conflict">;
  /** CAS run, gate, executing or uncertain checker slot and independent observation.
   * Mark the effect observed in the same transaction. Uniquely bind attempt,
   * observation, receipt and event. Keep history and persist the failure pause
   * or a current card correction trigger in the same transaction. For JVM
   * compare the verified approval and revalidate the sealed build against
   * live Git before updating the current gate. */
  record(intent: OrdinaryCheckCompletion): Promise<"recorded" | "conflict">;
}

function rejected(reason: string) {
  return snapshot({ kind: "rejected" as const, reason });
}
function validSubject(s: OrdinaryCheckSubject, version: number) {
  return (
    [s.sourceId, s.ref].every((value) => id.safeParse(value).success) &&
    [s.head, s.tree].every((value) => gitObject.safeParse(value).success) &&
    validVersion(s.generation) &&
    s.generation <= version &&
    (s.phase === "ordinary-card"
      ? s.origin !== null
      : s.origin === null && s.clean)
  );
}
export function authenticOrdinaryAuthority(
  run: OrdinaryRun,
  authority: Authority,
  source: OrdinaryCheckLookup,
) {
  return (
    authority.actor === run.state.owner &&
    id.safeParse(authority.proofId).success &&
    same(authority, source.authority(run.subject.owner, authority.proofId))
  );
}

type OrdinaryCheckEvidence = Pick<
  OrdinaryCheckLookup,
  "readCurrentApproval" | "ordinaryJvmBuildFacts"
>;

function authorizeOrdinaryPlan(
  run: OrdinaryRun,
  owner: Owner,
  digest: Digest,
  source: OrdinaryCheckEvidence,
) {
  const active = run.state.history.at(-1);
  if (!active || run.state.runId !== owner.runId) return null;
  const readCurrentApproval = source.readCurrentApproval?.bind(source);
  const authorization = evaluatePlanAuthorization(
    {
      state: run.state,
      operator: run.state.owner,
      digest,
      planRef: owner.planRef,
      head: active.head,
      repository: owner.repository,
    },
    readCurrentApproval
      ? { expectedStateVersion: run.version, readCurrentApproval }
      : undefined,
  );
  return authorization.kind === "eligible"
    ? { active, verifiedApproval: authorization.verifiedApproval }
    : null;
}

function validateCheckBasis(
  owner: Owner,
  version: number,
  digest: Digest,
  source: OrdinaryCheckLookup,
  run = source.ordinaryRun(owner),
) {
  if (
    !run ||
    !sameOwner(run.subject.owner, owner) ||
    !validVersion(run.version) ||
    run.version !== version ||
    !validSubject(run.subject, run.version)
  )
    return null;
  const authorization = authorizeOrdinaryPlan(run, owner, digest, source);
  if (!authorization) return null;
  const { active } = authorization;
  const links = z.array(deliveryLink).safeParse(run.links);
  if (!links.success) return null;
  const chain = validateDeliveryChain(
    active,
    owner.runId,
    owner.planRef,
    links.data,
    source,
  );
  if (!chain || chain.head !== run.subject.head) return null;
  return { run, ...authorization, chain };
}

function checkableCard(
  basis: NonNullable<ReturnType<typeof validateCheckBasis>>,
  source: OrdinaryCheckLookup,
) {
  const { run, active, chain } = basis;
  const subject = run.subject;
  const origin = subject.origin;
  if (!origin) return null;
  const { cardId, attemptId } = origin;
  const selected = selectCard({
    workerEffects: run.workerEffects,
    cards: active.plan.cards.map((card) => ({
      id: card.id,
      dependsOn: card.dependsOn,
      editConflicts: card.editConflicts,
      active: run.workerEffects.some((entry) => entry.cardId === card.id),
      blocked: run.blockedCards.includes(card.id),
      recorded: chain.cards.includes(card.id),
      definesContract: card.id === cardId,
    })),
  });
  const worker = readWorker(source, {
    runId: subject.owner.runId,
    planRef: subject.owner.planRef,
    cardId,
    attemptId,
    head: subject.head,
    status: "registered",
  });
  const completion = worker && readCompletion(source, worker);
  const exit = source.workerExit(attemptId);
  if (
    selected.kind !== "selected" ||
    selected.cardId !== cardId ||
    !worker ||
    worker.claimId !== origin.claimId ||
    worker.path !== origin.path ||
    worker.generation !== origin.generation ||
    run.corrections.includes(cardId) !== (worker.step === "correction") ||
    !completion ||
    completion.candidate !== subject.tree ||
    completion.ref !== subject.ref ||
    completion.worker !== origin.worker ||
    !exit ||
    exit.status !== "stopped" ||
    !sameOwner(exit.owner, subject.owner) ||
    !same(exit.origin, origin) ||
    exit.sourceId !== subject.sourceId ||
    exit.head !== subject.head ||
    exit.tree !== subject.tree ||
    exit.ref !== subject.ref ||
    !validVersion(exit.observedVersion) ||
    exit.observedVersion < subject.generation ||
    exit.observedVersion > run.version
  )
    return null;
  return { exit, worker, completion };
}

function stageMatches(
  basis: NonNullable<ReturnType<typeof validateCheckBasis>>,
) {
  const { run, active, chain } = basis;
  return (
    run.subject.phase === "ordinary-stage" &&
    chain.cards.length === active.plan.cards.length &&
    run.links.at(-1)?.candidate === run.subject.tree &&
    run.subject.ref === active.profile.target.branch &&
    run.workerEffects.length === 0 &&
    run.blockedCards.length === 0 &&
    run.corrections.length === 0
  );
}

function validateCorrection(
  gate: OrdinaryCheckGate,
  subject: OrdinaryCheckSubject,
  source: OrdinaryCheckLookup,
) {
  if (
    !subject.origin ||
    gate.pending.length !== 0 ||
    !gate.failures.length ||
    subject.generation <= gate.subject.generation ||
    subject.origin.attemptId === gate.subject.origin?.attemptId ||
    subject.tree === gate.subject.tree
  )
    return null;
  const found = correctionReservation.safeParse(
    source.correctionReservation?.(subject.origin.attemptId),
  );
  if (!found.success) return null;
  const correction = found.data;
  if (
    correction.runId !== subject.owner.runId ||
    correction.planRef !== subject.owner.planRef ||
    correction.cardId !== subject.origin.cardId ||
    correction.attemptId !== subject.origin.attemptId ||
    correction.originalTree !== gate.subject.tree ||
    !gate.failures.some(
      (failure) => failure.receiptId === correction.sourceReceiptId,
    )
  )
    return null;
  return correction;
}

function validateRetry(
  c: Reserve,
  gate: OrdinaryCheckGate,
  source: OrdinaryCheckLookup,
  jvm:
    | Readonly<{
        recipe: OrdinaryCheckAttempt["recipe"];
        target: OrdinaryCheckAttempt["target"];
        facts: JvmBuildFacts;
      }>
    | undefined,
) {
  const retry = c.retry;
  const failed = gate.failures
    .filter((entry) => entry.recipeId === c.recipeId)
    .at(-1);
  const previous = failed && source.ordinaryCheckRecord(failed.attemptId);
  if (
    !retry ||
    !failed ||
    !previous ||
    gate.retry ||
    gate.pending.length ||
    c.subject.phase !== "ordinary-stage" ||
    !same(retry.subject, c.subject) ||
    retry.expectedVersion !== c.expectedVersion ||
    retry.actor !== c.authority.actor ||
    retry.attemptId !== c.attemptId ||
    [retry.id, retry.proofId].some((value) => !id.safeParse(value).success) ||
    !same(retry, source.retryDecision(retry.id)) ||
    failed.receiptId !== retry.failureReceiptId ||
    previous.recordedVersion !== failed.recordedVersion ||
    previous.execution.receipt.id !== failed.receiptId ||
    previous.execution.receipt.recipeId !== failed.recipeId ||
    previous.execution.receipt.passed ||
    (jvm &&
      (previous.attempt.id !== failed.attemptId ||
        !same(previous.attempt.subject, c.subject) ||
        !same(previous.attempt.recipe, jvm.recipe) ||
        !same(previous.attempt.target, jvm.target))) ||
    !same(
      ordinaryCheckKey(previous.attempt.subject),
      ordinaryCheckKey(c.subject),
    ) ||
    !matchingCheckRecord(
      previous.attempt.subject,
      previous.execution.receipt,
      c.expectedVersion,
      previous,
      jvm?.facts,
    )
  )
    return null;
  return {
    id: retry.id,
    actor: retry.actor,
    proofId: retry.proofId,
    attemptId: c.attemptId,
    recipeId: c.recipeId,
    failureReceiptId: failed.receiptId,
    authorizedVersion: c.expectedVersion,
  };
}

function validateOrdinaryCheckInput(
  c: Reserve,
  digest: Digest,
  source: OrdinaryCheckLookup,
) {
  const basis = validateCheckBasis(c.owner, c.expectedVersion, digest, source);
  if (
    !basis ||
    !same(basis.run.subject, c.subject) ||
    !authenticOrdinaryAuthority(basis.run, c.authority, source) ||
    basis.run.liveRole !== "none" ||
    !ordinaryRefAvailable(basis.run) ||
    basis.run.checkerEffect !== null ||
    basis.run.phase === "accepted" ||
    (basis.run.phase === "paused" && !c.retry) ||
    !id.safeParse(c.eventId).success ||
    basis.chain.attempts.includes(c.attemptId) ||
    c.attemptId === c.subject.origin?.attemptId ||
    source.ordinaryCheckAttempt(c.attemptId) !== null ||
    source.ordinaryCheckRecord(c.attemptId) !== null
  )
    return null;
  return basis;
}

export function decideOrdinaryCheck(
  c: Reserve,
  digest: Digest,
  source: OrdinaryCheckLookup,
) {
  const basis = validateOrdinaryCheckInput(c, digest, source);
  if (!basis) return rejected("ordinary-check-admission-unverified");
  const target = validateReadyTarget(basis.run);
  if (target === undefined) return rejected("ordinary-target-not-ready");
  const work = c.subject.origin ? checkableCard(basis, source) : null;
  if (c.subject.origin ? !work : !stageMatches(basis))
    return rejected("ordinary-check-subject-unverified");
  const recipe = basis.active.profile.checks.find(
    (entry) =>
      entry.recipeId === c.recipeId &&
      (c.subject.origin
        ? entry.scope === "card" && entry.cardId === c.subject.origin.cardId
        : entry.scope === "stage"),
  );
  if (!recipe) return rejected("ordinary-check-recipe-unapproved");
  const facts = basis.verifiedApproval
    ? source.ordinaryJvmBuildFacts?.(basis.run.subject)
    : undefined;
  if (basis.verifiedApproval && !facts)
    return rejected("ordinary-check-build-unverified");
  const key = ordinaryCheckKey(c.subject);
  const expectedGate = source.ordinaryCheckGate(key);
  let gate = expectedGate ?? newCheckGate(c.subject);
  if (
    !same(ordinaryCheckKey(gate.subject), key) ||
    gate.pending.length ||
    (!same(gate.subject, c.subject) &&
      gate.subject.generation >= c.subject.generation)
  )
    return rejected("ordinary-check-subject-stale");
  let correction: ReturnType<typeof validateCorrection> = null;
  if (c.retry) {
    const retry = validateRetry(
      c,
      gate,
      source,
      facts ? { recipe, target, facts } : undefined,
    );
    if (!retry) return rejected("ordinary-check-retry-unverified");
    gate = {
      ...gate,
      retry,
      subject: c.subject,
      current: same(gate.subject, c.subject) ? gate.current : [],
    };
  } else if (gate.failures.length) {
    correction = validateCorrection(gate, c.subject, source);
    if (!work || work.worker.step !== "correction" || !correction)
      return rejected("ordinary-check-failure-unresolved");
    gate = { ...gate, failures: [] };
  }
  gate = {
    ...gate,
    current: currentOrdinaryCheckBindings(
      gate,
      basis.run,
      target,
      source,
      facts,
    ),
  };
  const prepared = prepareCheckAttempt(
    c.attemptId,
    c.expectedVersion,
    c.subject,
    recipe,
    basis.active.profile.checker,
    c.retry?.id ?? null,
    facts,
  );
  const attempt = prepared && snapshot({ ...prepared, target });
  const next = attempt && reserveCheck(gate, attempt, true, facts);
  if (!attempt || !next)
    return rejected("ordinary-check-reservation-unavailable");
  const intent: OrdinaryCheckIntent = {
    expected: {
      run: basis.run,
      gate: expectedGate,
      ...(basis.verifiedApproval
        ? { verifiedApproval: basis.verifiedApproval }
        : {}),
    },
    next,
    attempt,
    effect: checkerReservation(attempt),
    authority: c.authority,
    retry: c.retry,
    worker: work,
    correction,
    eventId: c.eventId,
  };
  return snapshot({ kind: "eligible" as const, intent });
}

export async function reserveOrdinaryCheck(
  c: Reserve,
  digest: Digest,
  port: OrdinaryCheckPort,
) {
  const decision = decideOrdinaryCheck(c, digest, port);
  if (decision.kind !== "eligible") return decision;
  return (await port.reserve(decision.intent)) === "recorded"
    ? snapshot({
        kind: "reserved" as const,
        attempt: decision.intent.attempt,
        effect: decision.intent.effect,
      })
    : rejected("ordinary-check-state-conflict");
}

function validateCheckObservation(c: Complete, port: OrdinaryCheckLookup) {
  const attempt = port.ordinaryCheckAttempt(c.attemptId);
  const execution = port.ordinaryExecution(c.observationId);
  if (
    !attempt ||
    !execution ||
    attempt.id !== c.attemptId ||
    execution.id !== c.observationId ||
    !sameOwner(attempt.subject.owner, c.owner) ||
    !validVersion(c.expectedVersion) ||
    !validVersion(c.expectedVersion + 1) ||
    !id.safeParse(c.eventId).success ||
    !executionMatches(attempt, execution) ||
    execution.observedVersion > c.expectedVersion
  )
    return null;
  return { attempt, execution };
}

function validateCheckerStart(
  c: Complete,
  attempt: OrdinaryCheckAttempt,
  execution: OrdinaryCheckExecution,
  port: OrdinaryCheckLookup,
) {
  const start = port.ordinaryCheckerStart(attempt.id);
  if (
    !start ||
    !same(start.attempt, attempt) ||
    (start.state !== "executing" && start.state !== "uncertain") ||
    start.startedVersion !== execution.startedVersion ||
    start.generation !== execution.effectGeneration ||
    !validVersion(execution.effectGeneration) ||
    execution.effectGeneration < start.startedVersion ||
    execution.effectGeneration > execution.observedVersion
  )
    return rejected("ordinary-check-start-unverified");
  const run = port.ordinaryRun(c.owner);
  const key = ordinaryCheckKey(attempt.subject);
  const gate = port.ordinaryCheckGate(key);
  if (
    !run ||
    !sameOwner(run.subject.owner, c.owner) ||
    run.version !== c.expectedVersion ||
    !same(run.checkerEffect, {
      attemptId: attempt.id,
      generation: start.generation,
      state: start.state,
    }) ||
    !gate ||
    !same(key, ordinaryCheckKey(gate.subject)) ||
    !gate.pending.some((entry) => same(entry, attempt))
  )
    return rejected("ordinary-check-observation-stale");
  return { kind: "validated" as const, run, gate, start, attempt, execution };
}

function currentOrdinaryCheckBindings(
  gate: OrdinaryCheckGate,
  run: OrdinaryRun,
  target: ReadyTarget | null,
  source: OrdinaryCheckLookup,
  facts: JvmBuildFacts | null | undefined,
) {
  const profile = run.state.history.at(-1)?.profile;
  return gate.current.filter((binding) => {
    const record = source.ordinaryCheckRecord(binding.attemptId);
    if (!record || !same(record.attempt.target, target)) return false;
    if (!facts) return true;
    const { attempt, execution } = record;
    return (
      profile?.version === 2 &&
      execution.receipt.passed &&
      same(attempt.checker, profile.checker) &&
      profile.checks.some((recipe) => same(recipe, attempt.recipe)) &&
      same(checkBinding(record), binding) &&
      matchingCheckRecord(
        run.subject,
        execution.receipt,
        run.version,
        record,
        facts,
      )
    );
  });
}

function validateJvmSettlement(
  run: OrdinaryRun,
  gate: OrdinaryCheckGate,
  attempt: OrdinaryCheckAttempt,
  digest: Digest | undefined,
  source: OrdinaryCheckLookup,
) {
  if (
    !digest ||
    attempt.recipe.name === "npm-test" ||
    !same(run.subject, attempt.subject) ||
    !same(gate.subject, attempt.subject) ||
    run.liveRole !== "none" ||
    !ordinaryRefAvailable(run) ||
    run.phase === "accepted" ||
    !same(attempt.target, validateReadyTarget(run))
  )
    return null;
  const owner = attempt.subject.owner;
  const basis = validateCheckBasis(owner, run.version, digest, source, run);
  if (
    !basis?.verifiedApproval ||
    !same(basis.active.profile.checker, attempt.checker) ||
    !basis.active.profile.checks.some((recipe) =>
      same(recipe, attempt.recipe),
    ) ||
    (run.subject.origin ? !checkableCard(basis, source) : !stageMatches(basis))
  )
    return null;
  const facts = source.ordinaryJvmBuildFacts?.(run.subject);
  return facts && checkAttemptMatchesBuild(attempt, facts)
    ? { facts, verifiedApproval: basis.verifiedApproval }
    : null;
}

function settleOrdinaryCheck(
  c: Complete,
  record: OrdinaryCheckRecord,
  verified: Extract<
    ReturnType<typeof validateCheckerStart>,
    { kind: "validated" }
  >,
  jvm: ReturnType<typeof validateJvmSettlement>,
  source: OrdinaryCheckLookup,
): OrdinaryCheckCompletion {
  const { run, gate, start, attempt, execution } = verified;
  const active = run.state.history.at(-1);
  const scope = attempt.subject.origin;
  const recipes = active?.profile.checks.filter((entry) =>
    scope
      ? entry.scope === "card" && entry.cardId === scope.cardId
      : entry.scope === "stage",
  );
  const approved =
    active?.status === "approved" &&
    active.ref === c.owner.planRef &&
    same(active.profile.checker, attempt.checker) &&
    recipes?.some((entry) => same(entry, attempt.recipe));
  const activeDelivery = approved && run.phase !== "accepted";
  const current =
    !!activeDelivery &&
    run.liveRole === "none" &&
    ordinaryRefAvailable(run) &&
    same(run.subject, attempt.subject) &&
    same(attempt.target, validateReadyTarget(run));
  const currentGate = jvm
    ? {
        ...gate,
        current: currentOrdinaryCheckBindings(
          gate,
          run,
          attempt.target,
          source,
          jvm.facts,
        ),
      }
    : gate;
  const next = settleCheck(record, currentGate, current, jvm?.facts);
  const complete =
    !next.pending.length &&
    recipes?.every((entry) =>
      next.current.some((binding) => binding.recipeId === entry.recipeId),
    );
  const disposition: OrdinaryCheckCompletion["disposition"] =
    activeDelivery &&
    next.failures.length &&
    run.subject.phase === "ordinary-stage" &&
    attempt.subject.phase === "ordinary-stage"
      ? "paused"
      : !current
        ? "historical"
        : !execution.receipt.passed
          ? "correction"
          : complete
            ? "passed"
            : "incomplete";
  const nextPhase: OrdinaryRun["phase"] =
    disposition === "paused"
      ? "paused"
      : disposition === "correction"
        ? "fixing"
        : disposition === "passed"
          ? "checked"
          : disposition === "incomplete" &&
              run.phase === "paused" &&
              attempt.retryId !== null &&
              !next.failures.length &&
              !next.retry
            ? "checking"
            : run.phase;
  return snapshot({
    expected: {
      run,
      gate,
      ...(jvm ? { verifiedApproval: jvm.verifiedApproval } : {}),
    },
    next,
    record,
    start,
    eventId: c.eventId,
    disposition,
    nextPhase,
    checkerHold: null,
  });
}

export async function recordOrdinaryCheck(
  c: Complete,
  port: OrdinaryCheckPort,
  digest?: Digest,
) {
  const observation = validateCheckObservation(c, port);
  if (!observation) return rejected("ordinary-check-observation-unverified");
  const { attempt, execution } = observation;
  const record = snapshot({
    attempt,
    execution,
    recordedVersion: c.expectedVersion + 1,
    eventId: c.eventId,
  });
  const previous = port.ordinaryCheckRecord(c.attemptId);
  if (previous)
    return same(record, previous)
      ? snapshot({
          kind: "duplicate" as const,
          receiptId: execution.receipt.id,
        })
      : rejected("ordinary-check-observation-conflicts");
  const currentStart = validateCheckerStart(c, attempt, execution, port);
  if (currentStart.kind === "rejected") return currentStart;
  const { run, gate } = currentStart;
  const requiresJvm =
    attempt.recipe.name !== "npm-test" ||
    run.state.history.at(-1)?.profile.version === 2;
  const jvm = requiresJvm
    ? validateJvmSettlement(run, gate, attempt, digest, port)
    : null;
  if (requiresJvm && !jvm)
    return rejected("ordinary-check-settlement-unverified");
  const intent = settleOrdinaryCheck(c, record, currentStart, jvm, port);
  return (await port.record(intent)) === "recorded"
    ? snapshot({
        kind: "recorded" as const,
        receiptId: execution.receipt.id,
        disposition: intent.disposition,
      })
    : rejected("ordinary-check-state-conflict");
}

export type OrdinaryCheckProof = Readonly<{
  gate: OrdinaryCheckGate;
  records: readonly OrdinaryCheckRecord[];
  target: ReadyTarget | null;
  jvmBuild?: JvmBuildContext;
}>;

/** Current provenance is required in addition to the F3b receipt coverage. */
export function ordinaryCheckProof(
  owner: Owner,
  version: number,
  digest: Digest,
  source: OrdinaryCheckLookup,
) {
  const basis = readOrdinaryCheckProof(owner, version, digest, source);
  return basis && snapshot({ run: basis.run, proof: basis.proof });
}

/** Only an independently observed own reserved ref can support current card proof. */
export function ordinaryCardCheckProofAtStart(
  owner: Owner,
  run: OrdinaryRun,
  hold: OrdinaryRefHold,
  digest: Digest,
  source: OrdinaryCheckLookup,
) {
  if (
    run.subject.phase !== "ordinary-card" ||
    hold.state !== "reserved" ||
    !same(run.refEffect, hold)
  )
    return null;
  const basis = readOrdinaryCheckProof(
    owner,
    run.version,
    digest,
    source,
    run,
    hold.id,
  );
  return basis?.verifiedApproval && basis.work && basis.facts ? basis : null;
}

function readOrdinaryCheckProof(
  owner: Owner,
  version: number,
  digest: Digest,
  source: OrdinaryCheckLookup,
  observedRun?: OrdinaryRun,
  ownReservation?: string,
) {
  const basis = validateCheckBasis(owner, version, digest, source, observedRun);
  if (!basis) return null;
  const { run, active, chain } = basis;
  const target = validateReadyTarget(run);
  if (
    target === undefined ||
    !ordinaryRefSettled(run, ownReservation) ||
    run.checkerEffect !== null
  )
    return null;
  const facts = basis.verifiedApproval
    ? source.ordinaryJvmBuildFacts?.(run.subject)
    : undefined;
  if (basis.verifiedApproval && !facts) return null;
  const work = run.subject.origin && checkableCard(basis, source);
  if (run.subject.origin ? !work : !stageMatches(basis)) return null;
  const gate = source.ordinaryCheckGate(ordinaryCheckKey(run.subject));
  if (
    !gate ||
    !same(gate.subject, run.subject) ||
    gate.pending.length ||
    gate.failures.length ||
    gate.retry
  )
    return null;
  const records = [];
  for (const binding of gate.current) {
    const record = source.ordinaryCheckRecord(binding.attemptId);
    if (
      !record ||
      !record.execution.receipt.passed ||
      !same(record.attempt.target, target) ||
      chain.receipts.includes(binding.receiptId) ||
      chain.attempts.includes(binding.attemptId) ||
      !same(checkBinding(record), binding) ||
      !matchingCheckRecord(
        run.subject,
        record.execution.receipt,
        version,
        record,
        facts,
      )
    )
      return null;
    records.push(record);
  }
  const scope = run.subject.origin
    ? { scope: "card", cardId: run.subject.origin.cardId }
    : { scope: "stage" };
  const receipts = records.map((entry) => entry.execution.receipt);
  const jvmBuild = records[0]?.attempt.jvmBuild;
  if (
    !checksEvidenceComplete(
      active.profile,
      scope,
      gate.current.map(({ recipeId, receiptId }) => ({ recipeId, receiptId })),
      receipts,
      {
        runId: owner.runId,
        planRef: owner.planRef,
        candidate: run.subject.tree,
        jvmBuild,
        attempts: Object.fromEntries(
          gate.current.map(({ recipeId, attemptId }) => [recipeId, attemptId]),
        ),
      },
    )
  )
    return null;
  const proof: OrdinaryCheckProof = {
    gate,
    records,
    target,
    ...(jvmBuild ? { jvmBuild } : {}),
  };
  return {
    run,
    proof,
    verifiedApproval: basis.verifiedApproval,
    work,
    facts,
    chain,
  };
}

export function sameOrdinaryCheckReceipts(
  proof: OrdinaryCheckProof,
  receipts: readonly MachineReceipt[],
) {
  return (
    proof.records.length === receipts.length &&
    proof.records.every((record) =>
      receipts.some((receipt) => same(record.execution.receipt, receipt)),
    )
  );
}

export type OrdinaryCheckObservation = Readonly<{
  run: OrdinaryRun;
  gate: OrdinaryCheckGate | null;
}>;

/** Compare the check basis again when a separately reserved effect starts. */
export function ordinaryCheckCurrent(
  expected: Pick<OrdinaryCheckProof, "gate" | "target">,
  observed: OrdinaryCheckObservation | undefined,
  version: number,
  ownReservation?: string,
) {
  const { gate } = expected;
  return (
    !!observed &&
    observed.run.version === version &&
    ordinaryRefSettled(observed.run, ownReservation) &&
    observed.run.checkerEffect === null &&
    same(expected.target, validateReadyTarget(observed.run)) &&
    gate.current.length > 0 &&
    !gate.pending.length &&
    !gate.failures.length &&
    !gate.retry &&
    same(gate.subject, observed.run.subject) &&
    same(gate, observed.gate)
  );
}

/** Authoritative run snapshot and the pending row for this exact checker. */
export type OrdinaryCheckerObservation = Readonly<{
  run: OrdinaryRun;
  gate: OrdinaryCheckGate;
}>;

export function pendingOrdinaryChecker(
  attempt: OrdinaryCheckAttempt,
  facts: OrdinaryCheckerObservation | undefined,
  version: number,
) {
  return (
    !!facts &&
    facts.run.version === version &&
    sameOwner(facts.run.subject.owner, attempt.subject.owner) &&
    same(
      ordinaryCheckKey(facts.gate.subject),
      ordinaryCheckKey(attempt.subject),
    ) &&
    facts.gate.pending.some((entry) => same(entry, attempt))
  );
}

function currentJvmChecker(
  run: OrdinaryRun,
  attempt: OrdinaryCheckAttempt,
  digest: Digest,
  source: OrdinaryCheckLookup,
) {
  const basis = validateCheckBasis(
    attempt.subject.owner,
    run.version,
    digest,
    source,
    run,
  );
  if (!basis?.verifiedApproval) return false;
  return (
    (run.subject.origin
      ? !!checkableCard(basis, source)
      : stageMatches(basis)) &&
    checkAttemptMatchesBuild(
      attempt,
      source.ordinaryJvmBuildFacts?.(run.subject),
    )
  );
}

export function ordinaryCheckerMayStart(
  attempt: OrdinaryCheckAttempt,
  facts: OrdinaryCheckerObservation,
  trusted?: Readonly<{ digest: Digest; source: OrdinaryCheckLookup }>,
) {
  const { run, gate } = facts;
  const active = run.state.history.at(-1);
  return (
    ordinaryRefAvailable(run) &&
    run.checkerEffect === null &&
    same(attempt.target, validateReadyTarget(run)) &&
    run.liveRole === "none" &&
    run.phase !== "accepted" &&
    (run.phase !== "paused" || attempt.retryId !== null) &&
    same(run.subject, attempt.subject) &&
    same(gate.subject, attempt.subject) &&
    active?.status === "approved" &&
    !!active.approval &&
    !!active.review &&
    !run.state.questions.some((question) => !question.answer) &&
    active.ref === attempt.subject.owner.planRef &&
    same(active.profile.checker, attempt.checker) &&
    active.profile.checks.some((recipe) => same(recipe, attempt.recipe)) &&
    (active.profile.version === 1 ||
      (!!trusted &&
        pendingOrdinaryChecker(attempt, facts, run.version) &&
        currentJvmChecker(run, attempt, trusted.digest, trusted.source)))
  );
}

export function settleAbsentOrdinaryChecker(
  attempt: OrdinaryCheckAttempt,
  gate: OrdinaryCheckGate,
) {
  return snapshot({
    ...gate,
    pending: gate.pending.filter((entry) => entry.id !== attempt.id),
    retry: gate.retry?.attemptId === attempt.id ? null : gate.retry,
  });
}
