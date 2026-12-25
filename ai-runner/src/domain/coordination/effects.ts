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

export type RefUpdate = Readonly<{
  ref: string;
  commit: string;
  tree: string;
  parents: readonly [string] | readonly [string, string];
  mainTip: string | null;
}>;
export type EffectTarget =
  | Readonly<{
      kind: "model";
      assignment: ModelAssignment;
      sync?: SyncBinding;
      conflictPacket?: ConflictPacket;
      conflictChain?: CompletedConflictChain;
      conflictRecovery?: ConflictStagePermit | null;
      stageReview?: StageReviewBinding;
    }>
  | Readonly<{
      kind: "create-worktree" | "remove-worktree";
      worktree: Worktree;
      gitCommonDirectory: string;
    }>
  | Readonly<{ kind: "commit"; update: RefUpdate }>
  | Readonly<{
      kind: "sync";
      update: RefUpdate;
      binding: SyncBinding;
      stageReview: StageReviewBinding;
    }>;
export type EffectReservation<T extends EffectTarget = EffectTarget> =
  Readonly<{
    id: string;
    expectedVersion: number;
    owner: Owner;
    target: T;
  }>;
export type EffectStatus =
  "reserved" | "executing" | "uncertain" | "observed" | "verified-absent";
export type EffectSlot = Readonly<{
  reservation: EffectReservation;
  state: EffectStatus;
}>;
/** Read and CAS this stable subject as well as the assigned effect ID. A new
 * effect ID cannot free a live model attempt, worktree custody or ref transition. */
export function effectKey(r: EffectReservation): readonly string[] {
  const t = r.target;
  switch (t.kind) {
    case "model":
      return [r.owner.runId, "model", t.assignment.attemptId];
    case "create-worktree":
    case "remove-worktree":
      return [
        r.owner.repository,
        t.kind,
        t.worktree.id,
        t.worktree.claimId,
        String(t.worktree.generation),
      ];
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
  observation: Observation | null;
  at?: number;
  next: EffectStatus;
  disposition: "start" | "pause" | "recover" | "preserve";
}>;

function matchesResult(target: EffectTarget, result: EffectResult) {
  switch (target.kind) {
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
    case "model":
      return (
        sameOwner(owner, target.assignment) &&
        (!target.stageReview ||
          (target.assignment.role === "reviewer" &&
            target.assignment.scope.kind === "stage" &&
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
          ? u.parents.length === 1 && u.mainTip === null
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

function currentAuthority(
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

function exactObservation(
  observation: Observation | null,
  facts: EffectState,
): observation is Observation {
  return (
    observation !== null &&
    same(observation, facts.observation) &&
    id.safeParse(observation.id).success &&
    observation.reservationId === facts.reservation.id &&
    sameOwner(observation.owner, facts.reservation.owner) &&
    same(observation.target, facts.reservation.target)
  );
}

/** A lease acquisition/redelivery cannot change this state. Recovery consumes an independent
 * inspection of the exact effect. Verified absence retires this reservation without granting a retry. */
export function decideEffect(
  command: EffectCommand,
  facts: EffectState | null,
  source?: ConflictChainLookup,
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
  if (command.kind === "settle-unstarted") {
    if (facts.state !== "reserved" || !validVersion(facts.version + 1))
      return snapshot({
        kind: "rejected" as const,
        reason: "effect-not-unstarted" as const,
      });
    if (!currentAuthority(command, facts))
      return snapshot({
        kind: "rejected" as const,
        reason: "authority-unverified" as const,
      });
    const observation = command.observation;
    if (
      !exactObservation(observation, facts) ||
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
        next: "verified-absent" as const,
        disposition: "preserve" as const,
      },
    });
  }
  if (command.kind === "start") {
    const target = facts.reservation.target;
    if (
      (target.kind === "create-worktree" ||
        target.kind === "remove-worktree") &&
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
    const stageReview =
      target.kind === "sync" || target.kind === "model"
        ? target.stageReview
        : undefined;
    if (
      stageReview &&
      !stageCheckAllowsReview(facts.stageCheckGate, stageReview)
    )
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
    if (!currentAuthority(command, facts))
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
    return snapshot({
      kind: "eligible" as const,
      intent: {
        expected: facts,
        observation: null,
        at: command.now,
        next: "executing" as const,
        disposition: "start" as const,
      },
    });
  }
  if (facts.state !== "executing" && facts.state !== "uncertain")
    return snapshot({
      kind: "rejected" as const,
      reason: "effect-not-recoverable" as const,
    });
  const o = command.observation;
  const bound = exactObservation(o, facts);
  const disposition: EffectIntent["disposition"] =
    bound && o.status === "absent"
      ? "preserve"
      : bound &&
          o.status === "observed" &&
          matchesResult(facts.reservation.target, o.result)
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
    intent: { expected: facts, observation: o, next, disposition },
  });
}

/** Compare the whole reservation, version, current authorization and independently sourced
 * observations. Compare start and no-start settlement against the same logical effect slot.
 * Write verified absence and its observation atomically without granting a retry, recording a
 * role result, or changing usage. Only a reserved-to-executing winner can invoke the effect.
 * A technical failure with an unknown transaction result requires reconciliation. */
export interface EffectPort extends ConflictChainLookup {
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
