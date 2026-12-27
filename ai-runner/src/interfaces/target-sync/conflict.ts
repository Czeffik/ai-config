import {
  decideEffect,
  type EffectPort,
} from "../../domain/coordination/effects.js";
import {
  same,
  sameOwner,
  snapshot,
  type SyncBinding,
  type Worktree,
} from "../../domain/coordination/identity.js";
import { conflictChainCurrent } from "../../domain/conflicts/chain.js";
import {
  type TargetBranches,
  sameTargetBranches,
} from "../../domain/conflicts/target.js";
import type { decideResolution } from "../../domain/conflicts/sync.js";
import type { ConflictPacket } from "../../domain/operations.js";
import {
  decodeConflictRoleResult,
  prepareConflictRole,
  type CurrentConflict,
} from "../conflict-role/index.js";

type Start = Extract<Parameters<typeof decideEffect>[0], { kind: "start" }>;
type EffectFacts = Parameters<typeof decideEffect>[1];
type Prepared = Extract<
  Awaited<ReturnType<typeof prepareConflictRole>>,
  { kind: "prepared" }
>["request"];
type Proposal = Extract<
  ReturnType<typeof decodeConflictRoleResult>,
  { kind: "proposal" }
>["proposal"];
type Resolution = Parameters<typeof decideResolution>[0];
type Projection = Readonly<{
  directory: string;
  object: string;
  access: "read";
}>;
type ConflictTurn = Readonly<{
  kind: string;
  exit: "stopped" | "not-started" | "unknown";
  output?: Readonly<{ kind: string; wire?: string }>;
}>;

type ConflictAccess = Readonly<{
  effects: EffectPort;
  readEffect: (id: string) => EffectFacts;
  git: {
    branches(integration: Worktree): TargetBranches;
    resolve(
      integration: Worktree,
      sync: SyncBinding,
      packet: ConflictPacket,
      edits: Proposal["edits"],
    ): Pick<Resolution, "tree" | "changedPaths" | "unresolvedPaths">;
    resolveObsolete?: ConflictAccess["git"]["resolve"];
  };
}>;
type DispatchPorts<T extends ConflictTurn> = ConflictAccess &
  Readonly<{
    git: ConflictAccess["git"] & {
      history(
        integration: Worktree,
        sync: SyncBinding,
        packet: ConflictPacket,
      ): Parameters<typeof prepareConflictRole>[1];
      projectConflict(
        integration: Worktree,
        sync: SyncBinding,
        packet: ConflictPacket,
      ): Projection;
    };
    pinnedMainMoved?: (error: unknown) => boolean;
    readProcedure: Parameters<typeof prepareConflictRole>[2];
    readConflictDecisions: Parameters<typeof prepareConflictRole>[3];
    transport(
      request: Prepared,
      projection: Projection,
      signal?: AbortSignal,
    ): Promise<T>;
  }>;

const stale = { kind: "rejected", reason: "stale-conflict-input" } as const;
const staleStart = { kind: "not-dispatched", reason: stale.reason } as const;

function currentConflict(ports: ConflictAccess, id: string): CurrentConflict {
  const active = ports.readEffect(id);
  const slot = active?.slot;
  return {
    slot:
      slot &&
      slot.reservation.id === id &&
      active.state === slot.state &&
      same(slot.reservation, active.reservation)
        ? slot
        : null,
    sync: active?.sync ?? null,
    packet: active?.conflictPacket ?? null,
    conflictChain: active?.conflictChain ?? null,
    source: ports.effects,
  };
}

function readBranches(integration: Worktree, ports: ConflictAccess) {
  try {
    return ports.git.branches(integration);
  } catch {
    return null;
  }
}

function movedMainOnly(sync: SyncBinding, branches: TargetBranches | null) {
  return (
    !!branches &&
    branches.mainTip !== sync.mainTip &&
    sameTargetBranches(sync, { ...branches, mainTip: sync.mainTip })
  );
}

/** Dispatch only a current F8a conflict start. F8c owns recording the trusted
 * stopped observation and the model usage, including outcomes without wire. */
export async function startConflictRole<T extends ConflictTurn>(
  command: Start,
  integration: Worktree,
  ports: DispatchPorts<T>,
  signal?: AbortSignal,
) {
  const { reservation } = command;
  const input = validateConflictStart(reservation, integration);
  if (input.kind === "rejected") return input;
  const { sync, conflictPacket, chain } = input;
  const decision = decideEffect(
    command,
    ports.readEffect(reservation.id),
    ports.effects,
  );
  if (decision.kind !== "eligible") return decision;
  if (signal?.aborted) return stale;
  const initial = readBranches(integration, ports);
  if (!initial || !sameTargetBranches(sync, initial))
    return movedMainOnly(sync, initial) ? staleStart : stale;

  let mainHistory: Parameters<typeof prepareConflictRole>[1];
  try {
    mainHistory = ports.git.history(integration, sync, conflictPacket);
  } catch (error) {
    if (ports.pinnedMainMoved?.(error)) return staleStart;
    return { kind: "paused", reason: "conflict-context-unverified" } as const;
  }
  const prepared = await prepareConflictRole(
    decision,
    mainHistory,
    ports.readProcedure,
    ports.readConflictDecisions,
  );
  if (prepared.kind !== "prepared") return prepared;

  let projection: Projection;
  try {
    projection = ports.git.projectConflict(integration, sync, conflictPacket);
  } catch (error) {
    if (ports.pinnedMainMoved?.(error)) return staleStart;
    return {
      kind: "paused",
      reason: "conflict-projection-unverified",
    } as const;
  }
  if (signal?.aborted) return stale;
  const beforeStart = readBranches(integration, ports);
  if (!beforeStart || !sameTargetBranches(sync, beforeStart))
    return movedMainOnly(sync, beforeStart) ? staleStart : stale;
  try {
    if ((await ports.effects.apply(decision.intent)) !== "recorded")
      return { kind: "rejected", reason: "state-conflict" } as const;
    const current = currentConflict(ports, reservation.id);
    if (
      current.slot?.state !== "executing" ||
      !same(reservation, current.slot.reservation) ||
      !same(sync, current.sync) ||
      !same(conflictPacket, current.packet) ||
      !conflictChainCurrent(
        chain,
        sync,
        current.conflictChain,
        current.source,
      ) ||
      signal?.aborted
    )
      return { kind: "paused", reason: "conflict-start-unobserved" } as const;
    const afterStart = readBranches(integration, ports);
    if (!afterStart || !sameTargetBranches(sync, afterStart))
      return movedMainOnly(sync, afterStart)
        ? staleStart
        : ({ kind: "paused", reason: "conflict-start-unobserved" } as const);
    const observation = await ports.transport(
      prepared.request,
      projection,
      signal,
    );
    return {
      kind: "dispatched",
      prepared: prepared.request,
      observation,
    } as const;
  } catch {
    return { kind: "paused", reason: "conflict-effect-uncertain" } as const;
  }
}

/** The supplied reader must authenticate the stopped turn for this exact
 * reservation. Recompute the binding and UTF-8 limit from current authority,
 * including on restart. The returned tree is evidence for decideResolution. */
export async function inspectStoppedConflict(
  prepared: Prepared,
  integration: Worktree,
  readStopped: (reservationId: string) => Promise<ConflictTurn | null>,
  ports: ConflictAccess,
) {
  const { reservation } = prepared;
  if (!sameOwner(reservation.owner, integration)) return stale;
  let stopped: ConflictTurn | null;
  try {
    stopped = await readStopped(reservation.id);
  } catch {
    return { kind: "paused", reason: "conflict-result-unobserved" } as const;
  }
  const output = validateStoppedConflict(stopped);
  if (output.kind === "paused") return output;

  const current = currentConflict(ports, reservation.id);
  const { target } = reservation;
  const { sync, packet } = current;
  if (!sync || !packet || target.kind !== "model") return stale;
  const result = decodeConflictRoleResult(prepared, current, output.wire);
  if (result.kind !== "proposal") return result;

  const { assignment } = target;
  const observation = (
    physical: ReturnType<ConflictAccess["git"]["resolve"]>,
    obsolete: boolean,
  ) =>
    snapshot({
      kind: "resolution-observed" as const,
      obsolete,
      observation: {
        ...physical,
        assignmentId: assignment.id,
        attemptId: assignment.attemptId,
        worker: assignment.actor,
        packet,
        previewId: sync.previewId,
        stopped: true,
        observationId: `${reservation.id}:resolution`,
      },
    });
  const branches = readBranches(integration, ports);
  if (!branches) return stale;
  const live = sameTargetBranches(sync, branches);
  try {
    if (live)
      return observation(
        ports.git.resolve(integration, sync, packet, result.proposal.edits),
        false,
      );
  } catch {
    // Movement during verification can still leave a verifiable old proposal.
  }
  try {
    if ((live || movedMainOnly(sync, branches)) && ports.git.resolveObsolete)
      return observation(
        ports.git.resolveObsolete(
          integration,
          sync,
          packet,
          result.proposal.edits,
        ),
        true,
      );
  } catch {
    // Only the exact old resolution under verified forward main can retire.
  }
  return live
    ? ({ kind: "paused", reason: "resolution-unverified" } as const)
    : stale;
}

function validateConflictStart(
  reservation: Start["reservation"],
  integration: Worktree,
) {
  const { target, owner } = reservation;
  if (
    target.kind !== "model" ||
    target.assignment.role !== "conflict-resolution" ||
    !target.conflictPacket ||
    !target.conflictChain ||
    !target.sync ||
    !sameOwner(owner, integration)
  )
    return stale;
  const { sync, conflictPacket } = target;
  return {
    kind: "valid" as const,
    sync,
    conflictPacket,
    chain: target.conflictChain,
  };
}

function validateStoppedConflict(stopped: ConflictTurn | null) {
  const output = stopped?.output;
  if (
    stopped?.exit !== "stopped" ||
    stopped.kind !== "completed" ||
    (output?.kind !== "proposal" && output?.kind !== "question") ||
    typeof output.wire !== "string"
  )
    return { kind: "paused", reason: "conflict-result-unobserved" } as const;

  return { kind: "valid" as const, wire: output.wire };
}
