import type { PlanState } from "../plans/lifecycle.js";
import type { ConflictPacket } from "../operations.js";
import {
  gitObject,
  id,
  same,
  sameOwner,
  snapshot,
  validVersion,
  syncBindingMatches,
  type SyncBinding,
  type ModelAssignment,
  type Owner,
  type Worktree,
  type WorktreeCustody,
  holdsCustody,
} from "./identity.js";

import {
  conflictChainCurrent,
  type ConflictChainLookup,
  type ConflictChainObservation,
  type CompletedConflictChain,
} from "../conflicts/chain.js";

import {
  stageCheckAllowsReview,
  stageCheckBlock,
  conflictStageBlock,
  type ConflictStagePermit,
  type StageCheckGate,
  type StageReviewBinding,
} from "../conflicts/checks.js";

import {
  verifyJvmSyncCommitStart,
  type SyncCommitStartLookup,
  type SyncCommitTarget,
} from "../conflicts/jvm-sync-commit-start.js";

import {
  ordinaryCheckCurrent,
  ordinaryRefAvailable,
  ordinaryCheckerMayStart,
  ordinaryCheckKey,
  pendingOrdinaryChecker,
  settleAbsentOrdinaryChecker,
  type OrdinaryCheckAttempt,
  type OrdinaryCheckerObservation,
  type OrdinaryRefHold,
  type OrdinaryCheckGate,
  type OrdinaryCheckProof,
  type OrdinaryCheckerHold,
  type OrdinaryCheckObservation,
  type OrdinaryCheckLookup,
} from "./ordinary-checks.js";

import {
  verifyJvmCardCommitStart,
  type CardCommitTarget,
  type OrdinaryCommitStartLookup,
} from "./ordinary-delivery.js";
import {
  worktreeEffectKey,
  type EffectReservation as Reservation,
  type EffectSlot as Slot,
  type EffectStatus,
  type RefUpdate,
} from "./effect-identity.js";

export type { EffectStatus, RefUpdate } from "./effect-identity.js";

export type EffectTarget =
  | Readonly<{ kind: "ordinary-check"; attempt: OrdinaryCheckAttempt }>
  | Readonly<{
      kind: "model";
      assignment: ModelAssignment;
      /** Veto START on a verified JVM reservation. Profile classification needs independent custody. */
      jvmModel?: true;
      sync?: SyncBinding;
      conflictPacket?: ConflictPacket;
      conflictChain?: CompletedConflictChain;
      conflictRecovery?: ConflictStagePermit | null;
      stageReview?: StageReviewBinding;
      ordinaryChecks?: Pick<OrdinaryCheckProof, "gate" | "target">;
    }>
  | Readonly<{
      kind: "create-worktree" | "remove-worktree";
      worktree: Worktree;
      gitCommonDirectory: string;
    }>
  | CardCommitTarget
  | SyncCommitTarget;
export type EffectReservation<T extends EffectTarget = EffectTarget> =
  Reservation<T>;
export type EffectSlot = Slot<EffectTarget>;
/** Read and CAS this stable subject as well as the assigned effect ID. A new
 * effect ID cannot free a live model attempt, worktree custody or ref transition. */
export function effectKey(r: EffectReservation): readonly string[] {
  const t = r.target;
  switch (t.kind) {
    case "model":
      return [r.owner.runId, "model", t.assignment.attemptId];
    case "ordinary-check":
      return [r.owner.runId, "ordinary-check", t.attempt.id];
    case "create-worktree":
    case "remove-worktree":
      return worktreeEffectKey(r.owner.repository, t.kind, t.worktree);
    case "commit":
    case "sync":
      return [
        r.owner.repository,
        "ref-update",
        t.update.ref,
        t.update.parents[0],
      ];
  }
}

type EffectResult =
  | Readonly<{
      kind: "worktree-created" | "worktree-removed";
      worktree: Worktree;
    }>
  | Readonly<{ kind: "ref-updated"; update: RefUpdate; clean: boolean }>
  | Readonly<{
      kind: "model-started";
      assignment: ModelAssignment;
      sessionId: string;
    }>;
type Observation = Readonly<
  {
    id: string;
    reservationId: string;
    owner: Owner;
    target: EffectTarget;
    effectGeneration?: number;
  } & (
    | { status: "absent" | "unknown" }
    | { status: "observed"; result: EffectResult }
  )
>;
type StartAuthority = Readonly<{
  owner: Owner;
  reservationId: string;
  executor: string;
  leaseId: string;
  until: number;
}>;
type EffectState = Readonly<{
  version: number;
  reservation: EffectReservation;
  state: EffectStatus;
  observation?: Observation | null;
  authority?: StartAuthority | null;
  slot: EffectSlot | null;
  sync?: SyncBinding | null;
  conflictPacket?: ConflictPacket | null;
  conflictChain?: ConflictChainObservation | null;
  stageCheckGate?: StageCheckGate | null;
  ordinaryCheck?: OrdinaryCheckObservation;
  ordinaryChecker?: OrdinaryCheckerObservation;
  checkerHold?: OrdinaryCheckerHold | null;
  refHold?: OrdinaryRefHold | null;
  custody?: WorktreeCustody;
}>;
type EffectCommand = Readonly<
  {
    expectedVersion: number;
    reservation: EffectReservation;
  } & (
    | {
        kind: "start";
        observation: null;
        authority: StartAuthority;
        now: number;
      }
    | { kind: "recover"; observation: Observation | null }
    | {
        kind: "settle-unstarted";
        observation: Observation | null;
        authority: StartAuthority;
        now: number;
      }
  )
>;
export type EffectIntent = Readonly<{
  expected: EffectState;
  verifiedApproval?: Readonly<{
    state: PlanState;
    stateVersion: number;
  }>;
  jvmCommitStart?: NonNullable<
    ReturnType<typeof verifyJvmCardCommitStart>
  >["jvmCommitStart"];
  jvmSyncCommitStart?: NonNullable<
    ReturnType<typeof verifyJvmSyncCommitStart>
  >["jvmSyncCommitStart"];
  observation: Observation | null;
  at?: number;
  nextCheckerGate?: OrdinaryCheckGate;
  refHold?: OrdinaryRefHold;
  checkerHold?: OrdinaryCheckerHold | null;
  effectGeneration?: number;
  next: EffectStatus;
  disposition: "start" | "pause" | "recover" | "preserve";
}>;

function matchesResult(target: EffectTarget, result: EffectResult) {
  switch (target.kind) {
    case "ordinary-check":
      // Completed checker observations use the receipt transaction.
      return false;
    case "model":
      return (
        result.kind === "model-started" &&
        same(result.assignment, target.assignment) &&
        result.sessionId === target.assignment.sessionId
      );
    case "create-worktree":
      return (
        result.kind === "worktree-created" &&
        same(result.worktree, target.worktree)
      );
    case "remove-worktree":
      return (
        result.kind === "worktree-removed" &&
        same(result.worktree, target.worktree)
      );
    case "commit":
    case "sync":
      return (
        result.kind === "ref-updated" &&
        result.clean &&
        same(result.update, target.update)
      );
  }
}

export function validEffectReservation({
  id: reservationId,
  expectedVersion,
  owner,
  target,
}: EffectReservation) {
  if (!id.safeParse(reservationId).success || !validVersion(expectedVersion))
    return false;
  switch (target.kind) {
    case "ordinary-check":
      return (
        target.attempt.id === reservationId &&
        target.attempt.expectedVersion === expectedVersion &&
        target.attempt.reservedVersion === expectedVersion + 1 &&
        sameOwner(target.attempt.subject.owner, owner)
      );
    case "model":
      return (
        sameOwner(owner, target.assignment) &&
        (target.assignment.role !== "reviewer" ||
          !!target.ordinaryChecks ||
          !!target.stageReview) &&
        (!target.ordinaryChecks ||
          (target.assignment.role === "reviewer" &&
            !target.stageReview &&
            !target.sync &&
            sameOwner(target.ordinaryChecks.gate.subject.owner, owner) &&
            target.ordinaryChecks.gate.subject.tree ===
              target.assignment.input &&
            (target.assignment.scope.kind === "stage"
              ? target.ordinaryChecks.gate.subject.phase === "ordinary-stage"
              : target.assignment.scope.kind === "card" &&
                target.ordinaryChecks.gate.subject.origin?.cardId ===
                  target.assignment.scope.cardId))) &&
        (!target.stageReview ||
          (target.assignment.role === "reviewer" &&
            target.assignment.scope.kind === "stage" &&
            !!target.sync &&
            sameOwner(target.stageReview.subject.owner, owner) &&
            target.stageReview.subject.tree === target.assignment.input &&
            same(target.stageReview.subject.binding, target.sync))) &&
        (target.assignment.role !== "conflict-resolution" ||
          (!!target.sync && !!target.conflictPacket && !!target.conflictChain))
      );
    case "create-worktree":
    case "remove-worktree":
      return sameOwner(owner, target.worktree);
    case "commit":
    case "sync": {
      const u = target.update;
      return (
        u.ref.startsWith("refs/heads/") &&
        u.ref !== "refs/heads/main" &&
        gitObject.safeParse(u.tree).success &&
        gitObject.safeParse(u.commit).success &&
        u.parents.every(
          (parent) =>
            gitObject.safeParse(parent).success && parent !== u.commit,
        ) &&
        (target.kind === "commit"
          ? u.parents.length === 1 &&
            u.mainTip === null &&
            !!target.ordinaryChecks &&
            target.ordinaryChecks.gate.subject.phase === "ordinary-card" &&
            sameOwner(target.ordinaryChecks.gate.subject.owner, owner) &&
            target.ordinaryChecks.gate.subject.head === u.parents[0] &&
            target.ordinaryChecks.gate.subject.tree === u.tree
          : u.parents.length === 2 &&
            u.parents[1] === u.mainTip &&
            u.parents[0] !== u.parents[1] &&
            target.binding.taskRef === u.ref &&
            target.binding.taskHead === u.parents[0] &&
            target.binding.mainTip === u.parents[1] &&
            target.stageReview.subject.phase === "pre-sync" &&
            sameOwner(owner, target.stageReview.subject.owner) &&
            target.stageReview.subject.tree === u.tree &&
            same(target.stageReview.subject.binding, target.binding))
      );
    }
  }
}

function hasCurrentAuthority(
  command: Readonly<{ authority: StartAuthority; now: number }>,
  facts: EffectState,
) {
  const authority = facts.authority;
  return (
    !!authority &&
    same(command.authority, authority) &&
    sameOwner(authority.owner, facts.reservation.owner) &&
    authority.reservationId === facts.reservation.id &&
    [authority.executor, authority.leaseId].every(
      (value) => id.safeParse(value).success,
    ) &&
    validVersion(command.now) &&
    validVersion(authority.until) &&
    command.now < authority.until
  );
}

function isExactObservation(
  observation: Observation | null,
  facts: EffectState,
): observation is Observation {
  return (
    observation !== null &&
    same(observation, facts.observation) &&
    (facts.reservation.target.kind !== "ordinary-check" ||
      observation.effectGeneration === facts.slot?.generation) &&
    id.safeParse(observation.id).success &&
    observation.reservationId === facts.reservation.id &&
    sameOwner(observation.owner, facts.reservation.owner) &&
    same(observation.target, facts.reservation.target)
  );
}

function validateEffectInput(
  command: EffectCommand,
  facts: EffectState | null,
) {
  if (
    !facts ||
    !validEffectReservation(command.reservation) ||
    !validVersion(facts.version) ||
    facts.version <= facts.reservation.expectedVersion ||
    command.expectedVersion !== facts.version ||
    !same(command.reservation, facts.reservation) ||
    !facts.slot ||
    !same(facts.slot.reservation, facts.reservation) ||
    facts.slot.state !== facts.state
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "stale-reservation" as const,
    });
  if (staleCheckerReservation(facts, facts.slot.generation))
    return snapshot({
      kind: "rejected" as const,
      reason: "ordinary-check-reservation-stale" as const,
    });

  return { kind: "validated" as const, facts };
}

interface EffectLookup extends ConflictChainLookup {
  /** Independent observations for the ordinary JVM checker, supplied by the caller. */
  ordinaryCheckLookup?: OrdinaryCheckLookup;
  ordinaryCommitLookup?: OrdinaryCommitStartLookup;
  syncCommitLookup?: SyncCommitStartLookup;
}

/** A lease acquisition/redelivery cannot change this state. Recovery consumes an independent
 * inspection of the exact effect. Verified absence retires this reservation without granting a retry. */
export function decideEffect(
  command: EffectCommand,
  facts: EffectState | null,
  source?: EffectLookup,
) {
  const input = validateEffectInput(command, facts);
  if (input.kind === "rejected") return input;
  if (command.kind === "settle-unstarted")
    return settleUnstarted(command, input.facts);
  if (command.kind === "start")
    return decideStart(command, input.facts, source);
  return decideRecovery(command, input.facts);
}

function staleCheckerReservation(
  facts: EffectState,
  generation: number | undefined,
) {
  const target = facts.reservation.target;
  if (target.kind !== "ordinary-check") return false;
  const checker = facts.ordinaryChecker;
  return (
    !pendingOrdinaryChecker(target.attempt, checker, facts.version) ||
    !same(facts.checkerHold, checker?.run.checkerEffect) ||
    !same(facts.refHold, checker?.run.refEffect) ||
    generation === undefined ||
    !validVersion(generation) ||
    generation < target.attempt.reservedVersion ||
    generation > facts.version ||
    !validVersion(facts.version + 1) ||
    ((facts.state === "executing" || facts.state === "uncertain") &&
      !same(checker?.run.checkerEffect, {
        attemptId: target.attempt.id,
        generation,
        state: facts.state,
      }))
  );
}

function checkerTransition(facts: EffectState, next: EffectStatus) {
  const target = facts.reservation.target;
  if (target.kind !== "ordinary-check") return {};
  const effectGeneration = facts.version + 1;
  if (next === "executing" || next === "uncertain")
    return {
      effectGeneration,
      checkerHold: {
        attemptId: target.attempt.id,
        generation: effectGeneration,
        state: next,
      },
    };
  if (facts.ordinaryChecker?.run.checkerEffect?.attemptId === target.attempt.id)
    return { effectGeneration, checkerHold: null };
  return { effectGeneration };
}

function checkerRelease(facts: EffectState) {
  const target = facts.reservation.target;
  const checker = facts.ordinaryChecker;
  if (target.kind !== "ordinary-check" || !checker) return {};
  return {
    nextCheckerGate: settleAbsentOrdinaryChecker(target.attempt, checker.gate),
  };
}

function settleUnstarted(
  command: Extract<EffectCommand, { kind: "settle-unstarted" }>,
  facts: EffectState,
) {
  if (facts.state !== "reserved" || !validVersion(facts.version + 1))
    return snapshot({
      kind: "rejected" as const,
      reason: "effect-not-unstarted" as const,
    });
  if (!hasCurrentAuthority(command, facts))
    return snapshot({
      kind: "rejected" as const,
      reason: "authority-unverified" as const,
    });
  const observation = command.observation;
  if (
    !isExactObservation(observation, facts) ||
    observation.status !== "absent"
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "absence-unverified" as const,
    });
  return snapshot({
    kind: "eligible" as const,
    intent: {
      expected: facts,
      observation,
      at: command.now,
      ...checkerRelease(facts),
      ...checkerTransition(facts, "verified-absent"),
      ...refHoldChange(facts, "verified-absent"),
      next: "verified-absent" as const,
      disposition: "preserve" as const,
    },
  });
}

function decideStart(
  command: Extract<EffectCommand, { kind: "start" }>,
  facts: EffectState,
  source?: EffectLookup,
) {
  const target = facts.reservation.target;
  if (target.kind === "model" && target.jvmModel)
    return snapshot({
      kind: "rejected" as const,
      reason: "jvm-model-start-unqualified" as const,
    });
  const checker = checkerStartEvidence(facts, source);
  if (!checker)
    return snapshot({
      kind: "rejected" as const,
      reason: "ordinary-check-source-stale" as const,
    });
  const blocked =
    startActivityBlock(facts) ?? startEvidenceBlock(facts, source);
  if (blocked) return blocked;
  if (!hasCurrentAuthority(command, facts))
    return snapshot({
      kind: "rejected" as const,
      reason: "authority-unverified" as const,
    });
  if (facts.state === "executing" || facts.state === "uncertain")
    return snapshot({
      kind: "paused" as const,
      reason: "effect-uncertain" as const,
    });
  if (facts.state !== "reserved")
    return snapshot({
      kind: "rejected" as const,
      reason: "effect-already-settled" as const,
    });
  const commit = commitStartEvidence(facts, source);
  if (!commit)
    return snapshot({
      kind: "rejected" as const,
      reason: "ordinary-commit-source-stale" as const,
    });
  const syncCommit = syncCommitStartEvidence(facts, source);
  if (!syncCommit)
    return snapshot({
      kind: "rejected" as const,
      reason: "sync-commit-source-stale" as const,
    });
  return snapshot({
    kind: "eligible" as const,
    intent: {
      expected: facts,
      observation: null,
      at: command.now,
      ...checker,
      ...commit,
      ...syncCommit,
      ...checkerTransition(facts, "executing"),
      ...refHoldChange(facts, "executing"),
      next: "executing" as const,
      disposition: "start" as const,
    },
  });
}

function checkerStartEvidence(
  facts: EffectState,
  source: EffectLookup | undefined,
): Pick<EffectIntent, "verifiedApproval"> | null {
  const { target } = facts.reservation;
  if (target.kind !== "ordinary-check" || facts.state !== "reserved") return {};

  const checker = facts.ordinaryChecker;
  if (!checker) return null;
  const { run, gate } = checker;
  const { attempt } = target;
  if (run.state.history.at(-1)?.profile.version === 1)
    return ordinaryCheckerMayStart(attempt, checker) ? {} : null;

  const lookup = source?.ordinaryCheckLookup;
  const digest = source?.digest?.bind(source);
  if (
    !lookup ||
    !digest ||
    !same(run, lookup.ordinaryRun(facts.reservation.owner)) ||
    !same(gate, lookup.ordinaryCheckGate(ordinaryCheckKey(attempt.subject))) ||
    !same(attempt, lookup.ordinaryCheckAttempt(attempt.id)) ||
    !ordinaryCheckerMayStart(attempt, checker, { digest, source: lookup })
  )
    return null;

  // The trusted approval replay matched this exact state at the effect's version.
  return { verifiedApproval: { state: run.state, stateVersion: run.version } };
}

function commitStartEvidence(
  facts: EffectState,
  source: EffectLookup | undefined,
): Pick<EffectIntent, "verifiedApproval" | "jvmCommitStart"> | null {
  const { reservation, ordinaryCheck } = facts;
  const { owner, target } = reservation;
  if (target.kind !== "commit") return {};

  const lookup = source?.ordinaryCommitLookup;
  const run = lookup?.ordinaryRun(owner);
  if (
    !target.jvmCommit &&
    ordinaryCheck?.run.state.history.at(-1)?.profile.version === 1 &&
    (!lookup || run?.state.history.at(-1)?.profile.version === 1)
  )
    return {};

  const digest = source?.digest?.bind(source);
  return run && lookup && digest
    ? verifyJvmCardCommitStart(
        { ...reservation, target },
        facts,
        run,
        digest,
        lookup,
      )
    : null;
}

function syncCommitStartEvidence(
  facts: EffectState,
  source: EffectLookup | undefined,
): Pick<EffectIntent, "verifiedApproval" | "jvmSyncCommitStart"> | null {
  const { reservation, ordinaryCheck } = facts;
  const { owner, target } = reservation;
  if (target.kind !== "sync") return {};

  const lookup = source?.syncCommitLookup;
  const run = lookup?.syncCommitRun(owner);
  const projectedState = ordinaryCheck?.run.state;
  if (
    !target.jvmSyncCommit &&
    projectedState?.history.at(-1)?.profile.version !== 2 &&
    (!lookup || run?.state.history.at(-1)?.profile.version === 1)
  )
    return {};

  const digest = source?.digest?.bind(source);
  return run &&
    lookup &&
    digest &&
    (!projectedState || same(projectedState, run.state))
    ? verifyJvmSyncCommitStart(
        { ...reservation, target },
        facts,
        run,
        digest,
        lookup,
      )
    : null;
}

function startActivityBlock(facts: EffectState) {
  const target = facts.reservation.target;
  if (
    (target.kind === "commit" || target.kind === "sync") &&
    facts.state !== "reserved"
  ) {
    return facts.state === "executing" || facts.state === "uncertain"
      ? snapshot({
          kind: "paused" as const,
          reason: "effect-uncertain" as const,
        })
      : snapshot({
          kind: "rejected" as const,
          reason: "effect-already-settled" as const,
        });
  }
  if (
    (target.kind === "commit" || target.kind === "sync") &&
    (facts.checkerHold !== null ||
      !same(facts.refHold, refEffectHold(facts.reservation, "reserved")))
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "ref-or-checker-activity-unresolved" as const,
    });
  if (
    (target.kind === "create-worktree" || target.kind === "remove-worktree") &&
    !holdsCustody(
      facts.custody,
      target.worktree,
      target.gitCommonDirectory,
      target.kind === "create-worktree" ? "pending" : "linked",
    )
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "worktree-custody-unverified" as const,
    });
  return null;
}

function startEvidenceBlock(facts: EffectState, source?: ConflictChainLookup) {
  const target = facts.reservation.target;
  if (
    target.kind === "model" &&
    target.assignment.role === "conflict-resolution" &&
    target.sync &&
    target.conflictPacket
  ) {
    const blocked = conflictStageBlock(
      facts.stageCheckGate,
      {
        owner: facts.reservation.owner,
        binding: target.sync,
        packet: target.conflictPacket,
        assignmentId: target.assignment.id,
        attemptId: target.assignment.attemptId,
        version: facts.version,
        permit: target.conflictRecovery ?? null,
      },
      "reserved",
    );
    if (blocked)
      return snapshot({ kind: "rejected" as const, reason: blocked });
  }
  if (
    target.kind === "model" &&
    target.assignment.role === "conflict-resolution" &&
    (!target.conflictChain ||
      !target.sync ||
      !conflictChainCurrent(
        target.conflictChain,
        target.sync,
        facts.conflictChain,
        source,
      ))
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "sync-cards-unverified" as const,
    });
  if (
    (target.kind === "model" || target.kind === "commit") &&
    target.ordinaryChecks &&
    !ordinaryCheckCurrent(
      target.ordinaryChecks,
      facts.ordinaryCheck,
      facts.version,
      target.kind === "commit" ? facts.reservation.id : undefined,
    )
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "ordinary-checks-superseded" as const,
    });
  const stageReview =
    target.kind === "sync" || target.kind === "model"
      ? target.stageReview
      : undefined;
  if (stageReview && !stageCheckAllowsReview(facts.stageCheckGate, stageReview))
    return snapshot({
      kind: "rejected" as const,
      reason:
        stageCheckBlock(facts.stageCheckGate, stageReview.subject) ??
        "sync-checks-superseded",
    });
  const binding =
    target.kind === "sync"
      ? target.binding
      : target.kind === "model"
        ? target.sync
        : undefined;
  if (
    (binding && !syncBindingMatches(binding, facts.sync)) ||
    (target.kind === "model" &&
      target.conflictPacket &&
      !same(target.conflictPacket, facts.conflictPacket))
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "sync-inputs-stale" as const,
    });
  return null;
}

function decideRecovery(
  command: Extract<EffectCommand, { kind: "recover" }>,
  facts: EffectState,
) {
  const target = facts.reservation.target;
  const checker = facts.ordinaryChecker;
  const interruptedBeforeStart =
    target.kind === "ordinary-check" && facts.state === "reserved";
  if (
    facts.state !== "executing" &&
    facts.state !== "uncertain" &&
    !interruptedBeforeStart
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "effect-not-recoverable" as const,
    });
  const observation = command.observation;
  if (
    interruptedBeforeStart &&
    checker &&
    (!ordinaryRefAvailable(checker.run) || checker.run.checkerEffect !== null)
  )
    return snapshot({
      kind: "paused" as const,
      reason: "effect-uncertain" as const,
    });
  if (interruptedBeforeStart && observation?.status === "absent")
    return snapshot({
      kind: "rejected" as const,
      reason: "checker-absence-requires-settlement" as const,
    });
  const bound = isExactObservation(observation, facts);
  const disposition: EffectIntent["disposition"] =
    bound && observation.status === "absent" && !interruptedBeforeStart
      ? "preserve"
      : bound &&
          observation.status === "observed" &&
          matchesResult(facts.reservation.target, observation.result)
        ? "recover"
        : "pause";
  const next: EffectStatus =
    disposition === "preserve"
      ? "verified-absent"
      : disposition === "recover"
        ? "observed"
        : "uncertain";
  return snapshot({
    kind: "eligible" as const,
    intent: {
      expected: facts,
      observation,
      next,
      disposition,
      ...(disposition === "preserve" ? checkerRelease(facts) : {}),
      ...checkerTransition(facts, next),
      ...refHoldChange(facts, next),
    },
  });
}

/** Projection of the same stable slot used by checker reservation CAS. */
export function refEffectHold(
  reservation: EffectReservation,
  state: EffectStatus,
): OrdinaryRefHold | null {
  const target = reservation.target;
  return target.kind === "commit" || target.kind === "sync"
    ? snapshot({
        id: reservation.id,
        repository: reservation.owner.repository,
        ref: target.update.ref,
        parent: target.update.parents[0],
        state,
      })
    : null;
}

function refHoldChange(facts: EffectState, state: EffectStatus) {
  const refHold = refEffectHold(facts.reservation, state);
  return refHold &&
    same(facts.refHold, refEffectHold(facts.reservation, facts.state))
    ? { refHold }
    : {};
}

/** Compare the whole reservation, version, current authorization and independently sourced
 * observations. Compare start and no-start settlement against the same logical effect slot.
 * Write verified absence and its observation atomically without granting a retry, recording a
 * role result, or changing usage. Compare exact checker snapshots and write
 * any next checker gate, effect generation and shared checker/task-ref holds
 * with the same effect slot transition. For JVM checker starts, compare the verified
 * approval at the expected run version, exact held attempt and gate, and revalidate
 * current Git and worker or historical proof under the same guard. Ref starts compare
 * verified absence of an executing or uncertain checker in the same transaction.
 * For a JVM commit, repeat the trusted START reads and compare the entire
 * verified approval and JVM commit evidence under the same write guard. For a
 * JVM sync, reload the held slot and original intent and compare the current
 * run, approval, pinned refs, merge derivation, review and check proofs under
 * that guard. Read the JVM sync START fence again under that same guard.
 * If the START transaction result is unknown, the JVM sync writer must fence
 * the exact reservation ID and ordinal before redelivery can be admitted,
 * even when the durable slot still reads reserved. Expose that fence through
 * the independent START lookup until explicit reconciliation of the same
 * reservation.
 * Only a reserved-to-executing winner can invoke the effect.
 * A technical failure with an unknown transaction result requires reconciliation. */
export interface EffectPort extends EffectLookup {
  apply(intent: EffectIntent): Promise<"recorded" | "conflict">;
}
export async function recordEffect(
  command: EffectCommand,
  facts: EffectState | null,
  port: EffectPort,
) {
  const decision = decideEffect(command, facts, port);
  if (decision.kind !== "eligible") return decision;
  if ((await port.apply(decision.intent)) !== "recorded")
    return snapshot({
      kind: "rejected" as const,
      reason: "state-conflict" as const,
    });
  return snapshot({
    kind:
      decision.intent.disposition === "start"
        ? ("started" as const)
        : ("reconciled" as const),
    reservationId: decision.intent.expected.reservation.id,
    state: decision.intent.next,
    disposition: decision.intent.disposition,
  });
}
