import {
  gitObject,
  holdsCustody,
  id,
  same,
  sameOwner,
  snapshot,
  validVersion,
  type Owner,
  type SyncBinding,
  type Worktree,
  type WorktreeCustody,
} from "../coordination/identity.js";
import type {
  OrdinaryCheckerHold,
  OrdinaryRefHold,
  OrdinaryRun,
} from "../coordination/ordinary-checks.js";
import {
  stageCheckKey,
  type StageCheckGate,
  type SyncCheckAttempt,
} from "./checks.js";
import { decideSyncCheck, type decideTargetPin } from "./sync.js";

type SyncCheckCommand = Parameters<typeof decideSyncCheck>[0];
type SyncCheckFacts = Parameters<typeof decideSyncCheck>[1];
type SyncCheckLookup = Parameters<typeof decideSyncCheck>[2];
type Authority = Parameters<typeof decideTargetPin>[0]["authority"];
type Supervisor = Readonly<{ runId: string; token: string }>;
type DispatchSlot = Readonly<{
  supervisor: Supervisor;
  state: "pending" | "authorized" | "retired" | "uncertain";
}>;
type TaskCheckout = Readonly<{
  worktree: Worktree;
  gitCommonDirectory: string;
  custody: WorktreeCustody;
  observed: Readonly<{ ref: string; head: string; clean: boolean }>;
}>;

type CheckUse = Readonly<{
  attempt: SyncCheckAttempt;
  expectedVersion: number;
  supervisor: Supervisor;
  authority: Authority;
}>;
export type JvmSyncCheckDispatchCommand = CheckUse &
  Readonly<{ kind: "start" } | { kind: "dispatch"; generation: number }>;

export type JvmSyncCheckDispatchObservation = Readonly<{
  request: SyncCheckCommand["request"];
  facts: SyncCheckFacts;
  owner: Owner;
  phase: OrdinaryRun["phase"] | "planning";
  supervisor: Supervisor;
  authority: Authority | null;
  now: number;
  binding: SyncBinding | null;
  dispatch: DispatchSlot | null;
  startedVersion: number | null;
  holds: Readonly<{
    checker: OrdinaryCheckerHold | null;
    ref: OrdinaryRefHold | null;
    role: OrdinaryRun["liveRole"];
  }>;
  checkout: TaskCheckout | null;
}>;

export type JvmSyncCheckDispatchLookup = SyncCheckLookup & {
  /** Observe the current run, authenticated lease, exact attempt and dispatch slot
   * together. Observe the actual refs and clean linked task checkout independently
   * of the durable attempt. A missing read cannot authorize either transition. */
  readJvmSyncCheck(
    owner: Owner,
    attemptId: string,
  ): JvmSyncCheckDispatchObservation | null;
};

const refused = () =>
  snapshot({
    kind: "rejected" as const,
    reason: "sync-check-dispatch-unverified",
  });
const uncertain = (attemptId: string, generation: number) =>
  snapshot({
    kind: "paused" as const,
    reason: "sync-check-effect-uncertain",
    attemptId,
    generation,
  });

function validCommand(command: JvmSyncCheckDispatchCommand) {
  const { attempt, expectedVersion, supervisor } = command;
  return (
    id.safeParse(attempt.id).success &&
    id.safeParse(supervisor.token).success &&
    supervisor.runId === attempt.subject.owner.runId &&
    (attempt.subject.phase === "pre-sync" ||
      attempt.subject.phase === "post-sync") &&
    attempt.recipe.name !== "npm-test" &&
    !!attempt.jvmBuild &&
    validVersion(attempt.expectedVersion) &&
    validVersion(attempt.reservedVersion) &&
    attempt.reservedVersion === attempt.expectedVersion + 1 &&
    validVersion(expectedVersion) &&
    expectedVersion >= attempt.reservedVersion &&
    (command.kind === "start"
      ? validVersion(expectedVersion + 1)
      : command.kind === "dispatch" &&
        validVersion(command.generation) &&
        command.generation > attempt.reservedVersion &&
        command.generation <= expectedVersion)
  );
}

function ownsCurrentCheckout(
  checkout: TaskCheckout | null,
  { owner, binding }: SyncCheckAttempt["subject"],
) {
  return (
    !!checkout &&
    sameOwner(checkout.worktree, owner) &&
    checkout.worktree.ref === binding.taskRef &&
    checkout.worktree.access === "write" &&
    checkout.worktree.path.startsWith("/") &&
    checkout.gitCommonDirectory.startsWith("/") &&
    checkout.observed.ref === binding.taskRef &&
    checkout.observed.head === binding.taskHead &&
    checkout.observed.clean === true &&
    holdsCustody(
      checkout.custody,
      checkout.worktree,
      checkout.gitCommonDirectory,
      "linked",
    )
  );
}

function validActiveAuthority(
  command: JvmSyncCheckDispatchCommand,
  observed: JvmSyncCheckDispatchObservation,
) {
  const { authority, request, now } = observed;
  return (
    !!authority &&
    same(authority, command.authority) &&
    sameOwner(authority.owner, observed.owner) &&
    authority.status === "active" &&
    authority.operator === request.plan.operator &&
    id.safeParse(authority.leaseId).success &&
    validVersion(now) &&
    validVersion(authority.leaseUntil) &&
    now < authority.leaseUntil
  );
}

function validIdleRefWriter(
  hold: OrdinaryRefHold | null,
  binding: SyncBinding,
) {
  return (
    hold === null ||
    (!!hold &&
      hold.repository === binding.repository &&
      hold.ref === binding.taskRef &&
      id.safeParse(hold.id).success &&
      gitObject.safeParse(hold.parent).success &&
      (hold.state === "reserved" ||
        hold.state === "observed" ||
        hold.state === "verified-absent"))
  );
}

function heldGate(source: SyncCheckLookup, attempt: SyncCheckAttempt) {
  const gate = source.stageCheckGate?.(stageCheckKey(attempt.subject));
  if (
    !gate ||
    !same(gate.subject, attempt.subject) ||
    gate.pending.filter(({ id }) => id === attempt.id).length !== 1 ||
    !gate.pending.some((pending) => same(pending, attempt)) ||
    (gate.retry && gate.retry.authorizedVersion > attempt.expectedVersion)
  )
    return null;
  return gate;
}

// The authoritative stage gate records the owner's exception. The live basis
// still has to re-derive the exact subject, recipe and reserved retry attempt.
function validOwnerRetry(gate: StageCheckGate, operator: string) {
  const retry = gate.retry;
  return (
    !!retry &&
    retry.actor === operator &&
    id.safeParse(retry.id).success &&
    id.safeParse(retry.proofId).success &&
    validVersion(retry.authorizedVersion) &&
    gate.failures.some(
      (failure) =>
        failure.receiptId === retry.failureReceiptId &&
        failure.recipeId === retry.recipeId &&
        validVersion(failure.recordedVersion) &&
        failure.recordedVersion < retry.authorizedVersion,
    )
  );
}

function verifyHeldBasis(
  attempt: SyncCheckAttempt,
  observed: JvmSyncCheckDispatchObservation,
  source: SyncCheckLookup,
  gate: StageCheckGate,
) {
  const { request, facts } = observed;
  const key = stageCheckKey(attempt.subject);
  const otherPending = gate.pending.filter(({ id }) => id !== attempt.id);
  // Use the same live pre-/post-sync subject decision. Compare its entire
  // gate against the occupied gate, so no new retry or gate transition can
  // supply authority. Only the original attempt's reservation ordinals persist.
  const validation = decideSyncCheck(
    {
      request,
      purpose: attempt.subject.phase,
      expectedVersion: facts.stateVersion,
      recipeId: attempt.recipe.recipeId,
      attemptId: attempt.id,
    },
    { ...facts, checkSlot: null },
    {
      integration: (id) => source.integration?.(id),
      jvmCardProof: (query) => source.jvmCardProof?.(query),
      readCurrentApproval: (id) => source.readCurrentApproval?.(id) ?? null,
      syncJvmBuildFacts: (subject) =>
        source.syncJvmBuildFacts?.(subject) ?? null,
      stageCheckGate: (stage) =>
        same(stage, key) ? { ...gate, pending: otherPending } : null,
    },
  );
  if (validation.kind !== "eligible" || !validation.verifiedApproval)
    return null;
  const { attempt: current, stageCheckGate } = validation;
  const verifiedAttempt = {
    ...current,
    expectedVersion: attempt.expectedVersion,
    reservedVersion: attempt.reservedVersion,
  };
  if (
    !same(verifiedAttempt, attempt) ||
    !same(stageCheckGate, { ...gate, pending: [...otherPending, current] })
  )
    return null;
  return {
    stageKey: key,
    stageCheckGate: gate,
    verifiedApproval: validation.verifiedApproval,
  };
}

export function decideJvmSyncCheckDispatch(
  command: JvmSyncCheckDispatchCommand,
  source: JvmSyncCheckDispatchLookup,
) {
  if (!validCommand(command)) return refused();
  const { attempt, supervisor, expectedVersion } = command;
  const { owner, binding } = attempt.subject;
  const observed = source.readJvmSyncCheck(owner, attempt.id);
  if (
    !observed ||
    !sameOwner(observed.owner, owner) ||
    !same(observed.supervisor, supervisor) ||
    !same(observed.dispatch?.supervisor, supervisor) ||
    !same(observed.facts.checkSlot, attempt) ||
    !validActiveAuthority(command, observed)
  )
    return refused();

  const { facts, phase, dispatch, startedVersion, holds } = observed;
  const starting = command.kind === "start";
  const generation = starting ? expectedVersion + 1 : command.generation;
  const unknownChecker =
    holds.checker?.state === "uncertain" &&
    holds.checker.attemptId === attempt.id
      ? holds.checker
      : null;
  if (dispatch?.state === "uncertain" || unknownChecker)
    return uncertain(
      attempt.id,
      unknownChecker?.generation ?? startedVersion ?? generation,
    );

  const checker = {
    attemptId: attempt.id,
    generation,
    state: "executing" as const,
  };
  if (
    facts.stateVersion !== expectedVersion ||
    phase === "accepted" ||
    phase === "planning" ||
    dispatch?.state !== "pending" ||
    startedVersion !== (starting ? null : generation) ||
    !same(holds.checker, starting ? null : checker) ||
    holds.role !== "none" ||
    !validIdleRefWriter(holds.ref, binding) ||
    !same(binding, observed.binding) ||
    !ownsCurrentCheckout(observed.checkout, attempt.subject)
  )
    return refused();

  const gate = heldGate(source, attempt);
  if (
    !gate ||
    (phase === "paused" &&
      !validOwnerRetry(gate, observed.request.plan.operator))
  )
    return refused();
  const basis = verifyHeldBasis(attempt, observed, source, gate);
  if (!basis) return refused();

  const { request, now: _now, ...exactObservation } = observed;
  return snapshot({
    kind: "eligible" as const,
    expected: { ...exactObservation, links: request.links, ...basis },
    next: {
      version: starting ? generation : expectedVersion,
      dispatch: {
        supervisor,
        state: starting ? ("pending" as const) : ("authorized" as const),
      },
      startedVersion: generation,
      checker,
    },
    onUnknown: { ...checker, state: "uncertain" as const },
  });
}

type DispatchIntent = Extract<
  ReturnType<typeof decideJvmSyncCheckDispatch>,
  { kind: "eligible" }
>;

export interface JvmSyncCheckDispatchPort {
  /** Recompute the decision from authoritative store and independent Git facts
   * under the write guard, compare the entire intent, and apply its next stage
   * at most once. START writes the ordinal, version and checker hold together.
   * Dispatch consumes the same supervisor's pending slot without a version bump.
   * An ambiguous write must fence this exact slot and checker for reconciliation
   * using onUnknown, including when a successful write lost its acknowledgment. */
  apply(
    command: JvmSyncCheckDispatchCommand,
    intent: DispatchIntent,
  ): Promise<"recorded" | "conflict" | "unknown">;
}

export async function recordJvmSyncCheckDispatch(
  command: JvmSyncCheckDispatchCommand,
  source: JvmSyncCheckDispatchLookup,
  port: JvmSyncCheckDispatchPort,
) {
  const input = snapshot(command);
  const intent = decideJvmSyncCheckDispatch(input, source);
  if (intent.kind !== "eligible") return intent;
  const { attemptId, generation } = intent.next.checker;
  const result = await port.apply(input, intent);
  if (result === "unknown") return uncertain(attemptId, generation);
  if (result !== "recorded")
    return snapshot({
      kind: "rejected" as const,
      reason: "sync-state-conflict",
    });
  return snapshot({
    kind:
      input.kind === "start" ? ("started" as const) : ("authorized" as const),
    attemptId,
    generation,
  });
}
