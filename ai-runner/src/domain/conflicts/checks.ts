import { z } from "zod";
import {
  check,
  type ApprovedProfile,
  type DeepReadonly,
} from "../contracts.js";
import type { ConflictPacket } from "../operations.js";
import {
  expectedJvmCheckContext,
  machineReceipt,
  receiptMatchesCheck,
  sameJvmBuildContext,
  verifyJvmBuildContext,
  type JvmBuildContext,
  type JvmBuildFacts,
  type JvmBuildSubject,
} from "../evidence.js";
import {
  gitObject,
  id,
  same,
  snapshot,
  validVersion,
  type Owner,
  type SyncBinding,
} from "../coordination/identity.js";

export type SyncCheckSubject = Readonly<{
  owner: Owner;
  binding: SyncBinding;
  tree: string;
  phase: "pre-sync" | "post-sync";
  sourceId: string;
  generation: number;
}>;
/** One current stage index per approved run and phase. A preview, pin or
 * observed subject version changes evidence, never the identity of this index. */
export type StageCheckKey = readonly [
  repository: string,
  runId: string,
  planRef: string,
  phase: SyncCheckSubject["phase"],
];
export function stageCheckKey(
  subject: Pick<SyncCheckSubject, "owner" | "phase">,
): StageCheckKey {
  return [
    subject.owner.repository,
    subject.owner.runId,
    subject.owner.planRef,
    subject.phase,
  ];
}
type StageFailure = Readonly<{
  attemptId: string;
  recipeId: string;
  receiptId: string;
  recordedVersion: number;
}>;
export type StageCheckRetry = Readonly<{
  id: string;
  actor: string;
  proofId: string;
  attemptId: string;
  recipeId: string;
  failureReceiptId: string;
  authorizedVersion: number;
}>;
export type CurrentCheck = Readonly<{
  recipeId: string;
  receiptId: string;
  attemptId: string;
  reservedVersion: number;
}>;
export type StageReviewBinding = Readonly<{
  subject: SyncCheckSubject;
  checks: readonly CurrentCheck[];
}>;
/** One owner exception for one resolver and one retry on its verified output. */
export type ConflictStagePermit = Readonly<{
  id: string;
  owner: Owner;
  actor: string;
  proofId: string;
  failureReceiptId: string;
  recipeId: string;
  binding: SyncBinding;
  packet: ConflictPacket;
  assignmentId: string;
  attemptId: string;
  checkAttemptId: string;
  authorizedVersion: number;
}>;
type ConflictStageRecovery = Readonly<{
  permit: ConflictStagePermit;
  state: "authorized" | "reserved" | "check-admitted";
}>;
export type CheckGate<S extends CheckSubject> = Readonly<{
  subject: S;
  failures: readonly StageFailure[];
  retry: StageCheckRetry | null;
  current: readonly CurrentCheck[];
  pending: readonly CheckAttempt<S>[];
}>;
export type StageCheckGate = CheckGate<SyncCheckSubject> &
  Readonly<{
    conflictRecovery?: ConflictStageRecovery;
  }>;
export function newCheckGate<S extends CheckSubject>(subject: S) {
  return snapshot({
    subject,
    failures: [],
    retry: null,
    current: [],
    pending: [],
  });
}
export const newStageCheckGate = newCheckGate<SyncCheckSubject>;
/** Stage-wide work shares the failure/pending fence even when a new Git
 * preview cannot name an exact check subject yet. Null is observed absence. */
export function stageWorkBlock(
  gate: StageCheckGate | null | undefined,
  key: StageCheckKey,
) {
  if (gate === undefined || (gate && !same(stageCheckKey(gate.subject), key)))
    return "stage-check-status-unverified";
  if (gate && (gate.failures.length || gate.retry))
    return "mandatory-stage-check-failed";
  if (gate?.pending.length) return "mandatory-stage-check-pending";
  return null;
}
export function conflictStageBlock(
  gate: StageCheckGate | null | undefined,
  scope: Readonly<{
    owner: Owner;
    binding: SyncBinding;
    packet: ConflictPacket;
    assignmentId: string;
    attemptId: string;
    version: number;
    permit: ConflictStagePermit | null;
  }>,
  phase: "authorized" | "reserved",
) {
  const block = stageWorkBlock(
    gate,
    stageCheckKey({ owner: scope.owner, phase: "pre-sync" }),
  );
  const permit = scope.permit;
  if (!permit) return block;
  return block === "mandatory-stage-check-failed" &&
    !!gate &&
    !gate.pending.length &&
    gate.retry === null &&
    gate.conflictRecovery?.state === phase &&
    same(gate.conflictRecovery.permit, permit) &&
    same(permit.owner, scope.owner) &&
    same(permit.binding, scope.binding) &&
    same(permit.packet, scope.packet) &&
    permit.assignmentId === scope.assignmentId &&
    permit.attemptId === scope.attemptId &&
    permit.authorizedVersion <= scope.version &&
    gate.failures.some(
      (failure) =>
        failure.receiptId === permit.failureReceiptId &&
        failure.recipeId === permit.recipeId,
    )
    ? null
    : (block ?? "conflict-recovery-unverified");
}

export function stageCheckBlock(
  gate: StageCheckGate | null | undefined,
  subject: SyncCheckSubject,
) {
  if (!gate) return "stage-check-status-unverified";
  return (
    stageWorkBlock(gate, stageCheckKey(subject)) ??
    (same(gate.subject, subject) ? null : "stage-check-subject-stale")
  );
}
export function stageCheckAllowsReview(
  gate: StageCheckGate | null | undefined,
  review: StageReviewBinding,
) {
  return (
    !!gate &&
    stageCheckBlock(gate, review.subject) === null &&
    gate.current.length > 0 &&
    gate.current.length === review.checks.length &&
    gate.current.every((current) =>
      review.checks.some((entry) => same(entry, current)),
    )
  );
}
/** A newer independently observed subject invalidates old passes while retaining
 * all unanswered failures and in-flight attempts under the same phase index. */
export function canAdoptStageSubject(
  gate: StageCheckGate,
  subject: SyncCheckSubject,
) {
  return (
    same(stageCheckKey(gate.subject), stageCheckKey(subject)) &&
    (same(gate.subject, subject) ||
      gate.subject.generation < subject.generation)
  );
}
export function reserveStageCheck(
  gate: StageCheckGate,
  attempt: SyncCheckAttempt,
  jvmBuildFacts?: JvmBuildFacts | null,
) {
  return reserveCheck(
    gate,
    attempt,
    canAdoptStageSubject(gate, attempt.subject),
    jvmBuildFacts,
  );
}

export function reserveCheck<S extends CheckSubject>(
  gate: CheckGate<S>,
  attempt: CheckAttempt<S>,
  canAdopt: boolean,
  jvmBuildFacts?: JvmBuildFacts | null,
) {
  const subject = attempt.subject;
  const recipe = attempt.recipe.recipeId;
  const retry = gate.retry;
  if (
    !canAdopt ||
    !checkAttemptMatchesBuild(attempt, jvmBuildFacts) ||
    gate.pending.some(
      (entry) => entry.recipe.recipeId === recipe || entry.id === attempt.id,
    ) ||
    (retry
      ? !same(gate.subject, subject) ||
        attempt.retryId !== retry.id ||
        attempt.id !== retry.attemptId ||
        recipe !== retry.recipeId ||
        attempt.expectedVersion < retry.authorizedVersion ||
        !gate.failures.some(
          (failure) =>
            failure.receiptId === retry.failureReceiptId &&
            failure.recipeId === recipe,
        )
      : gate.failures.length > 0 || attempt.retryId !== null)
  )
    return null;
  const current = same(gate.subject, subject)
    ? gate.current.filter((binding) => binding.recipeId !== recipe)
    : [];
  return snapshot({
    ...gate,
    subject,
    current,
    pending: [...gate.pending, attempt],
  });
}
export function checkBinding(record: CheckRecord<CheckSubject>): CurrentCheck {
  const receipt = record.execution.receipt;
  return {
    recipeId: receipt.recipeId,
    receiptId: receipt.id,
    attemptId: record.attempt.id,
    reservedVersion: record.attempt.reservedVersion,
  };
}

type StageCheckTransition = Readonly<{
  live: boolean;
  expected: StageCheckGate;
  next: StageCheckGate;
}>;
type CheckRecipe = DeepReadonly<z.infer<typeof check>>;
const parseCheckRecipe = check.safeParse;
type CheckReceipt = z.infer<typeof machineReceipt>;

export type CheckSubject = Readonly<{
  owner: Owner;
  tree: string;
  generation: number;
}>;
export type CheckAttempt<S extends CheckSubject> = Readonly<{
  id: string;
  subject: S;
  recipe: CheckRecipe;
  checker: ApprovedProfile["checker"];
  expectedVersion: number;
  reservedVersion: number;
  retryId: string | null;
  jvmBuild?: JvmBuildContext;
}>;

export type CheckExecution<S extends CheckSubject> = Readonly<{
  id: string;
  attemptId: string;
  subject: S;
  startedVersion: number;
  observedVersion: number;
  receipt: CheckReceipt;
}>;

export type CheckRecord<S extends CheckSubject> = Readonly<{
  attempt: CheckAttempt<S>;
  execution: CheckExecution<S>;
  recordedVersion: number;
}>;

export type SyncCheckAttempt = CheckAttempt<SyncCheckSubject>;
export type SyncCheckRecord = CheckRecord<SyncCheckSubject>;
type Execution = CheckExecution<SyncCheckSubject>;

export function retireUndispatchedSyncCheck(
  gate: StageCheckGate,
  attempt: SyncCheckAttempt,
) {
  if (
    !same(gate.subject, attempt.subject) ||
    !gate.pending.some((entry) => same(entry, attempt))
  )
    return null;
  return snapshot({
    ...gate,
    pending: gate.pending.filter(({ id }) => id !== attempt.id),
  });
}

export interface SyncCheckLookup {
  /** Authoritative row by durable attempt ID, including original subject and source versions. */
  syncCheck?(attemptId: string): SyncCheckRecord | null;
  /** Read the single current stage index for this stable run/phase identity. Null
   * means an independently observed absence. Compare the row when reserving. */
  stageCheckGate?(stage: StageCheckKey): StageCheckGate | null;
}

export function prepareSyncCheckAttempt(
  attemptId: string,
  recipeId: string,
  version: number,
  subject: SyncCheckSubject,
  profile: ApprovedProfile,
  retryId: string | null = null,
  jvmBuildFacts?: JvmBuildFacts | null,
) {
  const recipe = profile.checks.find(
    (entry) => entry.scope === "stage" && entry.recipeId === recipeId,
  );
  return recipe && (profile.version === 2) === (recipe.name !== "npm-test")
    ? prepareCheckAttempt(
        attemptId,
        version,
        subject,
        recipe,
        profile.checker,
        retryId,
        jvmBuildFacts,
      )
    : null;
}

function validCheckAttemptInput(
  attemptId: string,
  version: number,
  subject: CheckSubject,
) {
  return (
    id.safeParse(attemptId).success &&
    validVersion(version) &&
    validVersion(version + 1) &&
    validVersion(subject.generation) &&
    version >= subject.generation &&
    gitObject.safeParse(subject.tree).success
  );
}

function checkBuildSubject(
  subject: CheckSubject,
  receiptId: string | undefined,
): JvmBuildSubject | null {
  const details: CheckSubject &
    Partial<{
      phase: JvmBuildSubject["phase"];
      sourceId: string;
      head: string;
      binding: SyncBinding;
    }> = subject;
  const { phase, sourceId, head, binding } = details;
  if (!sourceId) return null;
  const identity = {
    runId: subject.owner.runId,
    planRef: subject.owner.planRef,
    tree: subject.tree,
    generation: subject.generation,
    sourceId,
  };
  switch (phase) {
    case "ordinary-card":
    case "ordinary-stage":
      return head ? { ...identity, phase, head } : null;
    case "pre-sync":
    case "post-sync": {
      if (!binding || binding.repository !== subject.owner.repository)
        return null;
      const { taskHead, previewId, targetPinId } = binding;
      const sync = { previewId, targetPinId };
      if (phase === "pre-sync")
        return { ...identity, phase, head: taskHead, sync };
      // A renewed preview names the new subject. The verified receipt still
      // identifies the original merge, including its original parents.
      if (!receiptId || (sourceId !== previewId && sourceId !== receiptId))
        return null;
      return {
        ...identity,
        phase,
        head: taskHead,
        sync: { ...sync, receiptId },
      };
    }
    default:
      return null;
  }
}

function observedCheckBuild(
  subject: CheckSubject,
  facts: JvmBuildFacts | null | undefined,
) {
  const identity = checkBuildSubject(subject, facts?.syncHead?.id);
  return identity ? verifyJvmBuildContext(identity, facts) : null;
}

function validCheckAttemptBuild(attempt: CheckAttempt<CheckSubject>) {
  const { recipe, jvmBuild, subject, checker } = attempt;
  if (recipe.name === "npm-test") return jvmBuild === undefined;
  if (!jvmBuild) return false;
  const approved = parseCheckRecipe(recipe);
  if (!approved.success || approved.data.name === "npm-test") return false;
  if (approved.data.scope === "card") {
    const origin = "origin" in subject ? subject.origin : null;
    if (
      !origin ||
      typeof origin !== "object" ||
      !("cardId" in origin) ||
      origin.cardId !== approved.data.cardId
    )
      return false;
  }
  const { source: _source, parents: _parents, ...identity } = jvmBuild;
  const expected = expectedJvmCheckContext(jvmBuild, approved.data, attempt.id);
  return (
    !!expected &&
    same(identity, checkBuildSubject(subject, jvmBuild.sync?.receiptId)) &&
    expected.checkerDigest === checker.digest &&
    expected.imageId === checker.imageId
  );
}

/** Recheck the sealed attempt against independently observed facts for the same subject. */
export function checkAttemptMatchesBuild(
  attempt: CheckAttempt<CheckSubject>,
  facts?: JvmBuildFacts | null,
) {
  return (
    validCheckAttemptBuild(attempt) &&
    (attempt.recipe.name === "npm-test" ||
      sameJvmBuildContext(
        attempt.jvmBuild,
        observedCheckBuild(attempt.subject, facts),
      ))
  );
}

export function prepareCheckAttempt<S extends CheckSubject>(
  attemptId: string,
  version: number,
  subject: S,
  recipe: CheckRecipe,
  checker: ApprovedProfile["checker"],
  retryId: string | null,
  jvmBuildFacts?: JvmBuildFacts | null,
) {
  if (!validCheckAttemptInput(attemptId, version, subject)) return null;
  const jvmBuild =
    recipe.name === "npm-test"
      ? null
      : observedCheckBuild(subject, jvmBuildFacts);
  const attempt: CheckAttempt<S> = {
    id: attemptId,
    subject,
    recipe,
    checker,
    expectedVersion: version,
    reservedVersion: version + 1,
    retryId,
    ...(jvmBuild ? { jvmBuild } : {}),
  };
  return validCheckAttemptBuild(attempt) ? snapshot(attempt) : null;
}

export function executionMatches(
  a: CheckAttempt<CheckSubject>,
  e: CheckExecution<CheckSubject>,
) {
  const s = a.subject;
  return (
    id.safeParse(e.id).success &&
    e.attemptId === a.id &&
    same(e.subject, s) &&
    [
      s.generation,
      a.expectedVersion,
      a.reservedVersion,
      e.startedVersion,
      e.observedVersion,
    ].every(validVersion) &&
    s.generation <= a.expectedVersion &&
    a.reservedVersion === a.expectedVersion + 1 &&
    a.reservedVersion <= e.startedVersion &&
    e.startedVersion <= e.observedVersion &&
    validCheckAttemptBuild(a) &&
    receiptMatchesCheck(e.receipt, a.recipe, {
      runId: s.owner.runId,
      planRef: s.owner.planRef,
      attemptId: a.id,
      candidate: s.tree,
      checkerDigest: a.checker.digest,
      imageId: a.checker.imageId,
      jvmBuild: a.jvmBuild,
    })
  );
}

export function matchingCheckRecord(
  current: CheckSubject,
  receipt: CheckReceipt,
  version: number,
  record: CheckRecord<CheckSubject> | null | undefined,
  jvmBuildFacts?: JvmBuildFacts | null,
) {
  return (
    !!record &&
    same(record.attempt.subject, current) &&
    same(record.execution.receipt, receipt) &&
    executionMatches(record.attempt, record.execution) &&
    checkAttemptMatchesBuild(record.attempt, jvmBuildFacts) &&
    validVersion(record.recordedVersion) &&
    record.execution.observedVersion < record.recordedVersion &&
    record.recordedVersion <= version
  );
}

export const matchingSyncCheck = matchingCheckRecord;

type CheckCompletion = Readonly<{
  attemptId: string;
  observationId: string;
  expectedVersion: number;
}>;
type CheckFacts = Readonly<{
  version: number;
  attempt: SyncCheckAttempt | null;
  execution: Execution | null;
  previous: SyncCheckRecord | null;
  stageCheckGate?: StageCheckGate | null;
  live?: boolean;
  jvmBuildFacts?: JvmBuildFacts | null;
}>;
export interface SyncCheckPort {
  /** Compare exact attempt, independent observation and expected version. Record the
   * truthful observation once, including failures and superseded subjects. For a stage
   * failure, persist its receipt and place that exact stage subject in owner-pause
   * state in the same transaction. Compare the entire stage gate before updating it.
   * For a JVM promotion, recompute settlement with fresh Git observations from
   * trusted custody independently of the stored seal. Refuse the write if those
   * observations are missing or disagree with the attempt. */
  apply(
    record: SyncCheckRecord,
    expectedVersion: number,
    stage: StageCheckTransition,
  ): Promise<"recorded" | "conflict">;
}
export function settleCheck<S extends CheckSubject, G extends CheckGate<S>>(
  record: CheckRecord<S>,
  gate: G,
  live?: boolean,
  jvmBuildFacts?: JvmBuildFacts | null,
) {
  const { attempt, execution, recordedVersion } = record;
  const sameSubject = same(gate.subject, attempt.subject);
  const jvm = attempt.recipe.name !== "npm-test";
  if (
    jvm &&
    (!gate.pending.some((entry) => same(entry, attempt)) ||
      !executionMatches(attempt, execution) ||
      (sameSubject &&
        live !== false &&
        (live !== true || !checkAttemptMatchesBuild(attempt, jvmBuildFacts))))
  )
    return gate;
  const currentSubject = (live ?? true) && sameSubject;
  const receipt = execution.receipt;
  const pending = gate.pending.filter((entry) => entry.id !== attempt.id);
  const retry = gate.retry;
  const retried =
    retry &&
    retry.id === attempt.retryId &&
    retry.attemptId === attempt.id &&
    retry.recipeId === receipt.recipeId &&
    retry.authorizedVersion <= attempt.expectedVersion;
  const otherRecipes = gate.current.filter(
    (binding) => binding.recipeId !== receipt.recipeId,
  );
  if (!receipt.passed)
    return {
      ...gate,
      pending,
      retry: retried ? null : retry,
      current: otherRecipes,
      failures: [
        ...gate.failures,
        {
          attemptId: attempt.id,
          recipeId: receipt.recipeId,
          receiptId: receipt.id,
          recordedVersion,
        },
      ],
    };
  // An old checkout's pass is historical evidence. Even an approved retry clears
  // only the failures covered by that decision and the same exact current subject.
  const failures =
    retried && currentSubject
      ? gate.failures.filter(
          (failure) =>
            failure.recipeId !== retry.recipeId ||
            failure.recordedVersion > retry.authorizedVersion,
        )
      : gate.failures;
  const current =
    !currentSubject ||
    failures.some((failure) => failure.recipeId === receipt.recipeId)
      ? gate.current
      : [...otherRecipes, checkBinding(record)];
  return { ...gate, pending, retry: retried ? null : retry, failures, current };
}

function validateCheckCompletion(c: CheckCompletion, f: CheckFacts) {
  const { attempt, execution } = f;
  if (
    !attempt ||
    !execution ||
    c.attemptId !== attempt.id ||
    c.observationId !== execution.id ||
    !validVersion(c.expectedVersion) ||
    !validVersion(c.expectedVersion + 1) ||
    !executionMatches(attempt, execution)
  )
    return null;
  return { attempt, execution };
}

export async function recordSyncCheck(
  c: CheckCompletion,
  f: CheckFacts,
  port: SyncCheckPort,
) {
  const rejected = snapshot({
    kind: "rejected" as const,
    reason: "sync-check-observation-unverified" as const,
  });
  const input = validateCheckCompletion(c, f);
  if (!input) return rejected;
  const { attempt, execution } = input;
  const record = snapshot({
    attempt,
    execution,
    recordedVersion: c.expectedVersion + 1,
  });
  const previous = f.previous;
  if (previous)
    return same(record, previous)
      ? snapshot({
          kind: "duplicate" as const,
          receiptId: execution.receipt.id,
        })
      : rejected;
  if (
    c.expectedVersion !== f.version ||
    execution.observedVersion > c.expectedVersion
  )
    return rejected;
  const gate = f.stageCheckGate;
  if (
    !gate ||
    !same(stageCheckKey(gate.subject), stageCheckKey(attempt.subject)) ||
    !gate.pending.some((entry) => same(entry, attempt))
  )
    return rejected;
  let live = f.live ?? true;
  if (attempt.recipe.name !== "npm-test") {
    const currentSubject = same(gate.subject, attempt.subject);
    if (
      !currentSubject &&
      gate.subject.generation <= attempt.subject.generation
    )
      return rejected;
    live = currentSubject && f.live === true;
    if (
      currentSubject &&
      f.live !== false &&
      (!live || !checkAttemptMatchesBuild(attempt, f.jvmBuildFacts))
    )
      return rejected;
  }
  const stage = snapshot({
    live,
    expected: gate,
    next: settleCheck(record, gate, live, f.jvmBuildFacts),
  });
  return (await port.apply(record, c.expectedVersion, stage)) === "recorded"
    ? snapshot({
        kind: "recorded" as const,
        receiptId: execution.receipt.id,
        stage: stage.next.failures.length
          ? ("paused" as const)
          : stage.next.pending.length
            ? ("pending" as const)
            : ("clear" as const),
      })
    : rejected;
}
