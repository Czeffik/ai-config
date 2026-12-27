import {
  decideEffect,
  recordEffect,
  type EffectIntent,
  type EffectPort,
  type EffectSlot,
  type RefUpdate,
} from "../../domain/coordination/effects.js";
import {
  same,
  sameOwner,
  type Worktree,
} from "../../domain/coordination/identity.js";
import type { TargetBranches } from "../../domain/conflicts/target.js";
import {
  recordSyncHead,
  verifySyncCommit,
  type SyncHeadPort,
} from "../../domain/conflicts/sync.js";

type EffectFacts = Parameters<typeof decideEffect>[1];
type Start = Extract<Parameters<typeof decideEffect>[0], { kind: "start" }>;
type Signature = Readonly<{
  name: string;
  email: string;
  timestamp: number;
  message: string;
}>;
type SyncObservation = NonNullable<Parameters<typeof verifySyncCommit>[1]>;
type Inspection =
  | Readonly<{ status: "absent" | "unknown" }>
  | Readonly<{ status: "observed"; observation: SyncObservation }>;

type EffectAccess = Readonly<{
  effects: EffectPort;
  readEffect: (id: string) => EffectFacts;
}>;

export type SyncWriterMainAdvance = Readonly<{
  /** The tip from the exact Git compare rejection, when the writer reached it. */
  rejectedMain: string | null;
  observedMain: string;
}>;

type CommitPorts = EffectAccess &
  Readonly<{
    now: () => number;
    git: {
      hasUnappliedMainAdvance(
        integration: Worktree,
        pin: TargetBranches,
      ): boolean;
      prepare(
        integration: Worktree,
        pin: TargetBranches,
        tree: string,
        signature: Signature,
      ): Readonly<{ update: RefUpdate }>;
      update(
        integration: Worktree,
        intent: EffectIntent,
        signature: Signature,
        readEffect: EffectAccess["readEffect"],
      ): void | SyncWriterMainAdvance;
    };
  }>;

/** Use only an exact F8a reservation created after fresh checks and independent review. */
export async function startTargetSync(
  command: Start,
  integration: Worktree,
  signature: Signature,
  ports: CommitPorts,
) {
  const { reservation } = command;
  const { owner, target } = reservation;
  if (target.kind !== "sync" || !sameOwner(owner, integration))
    return { kind: "rejected", reason: "sync-reservation-unverified" } as const;

  const decision = decideEffect(
    command,
    ports.readEffect(reservation.id),
    ports.effects,
  );
  if (decision.kind !== "eligible") return decision;
  try {
    const prepared = ports.git.prepare(
      integration,
      target.binding,
      target.update.tree,
      signature,
    );
    if (!same(prepared.update, target.update))
      return { kind: "rejected", reason: "sync-commit-unverified" } as const;
  } catch {
    if (!ports.git.hasUnappliedMainAdvance(integration, target.binding))
      return {
        kind: "paused",
        reason: "sync-inputs-stale-or-unverified",
      } as const;
    const observation = {
      id: `${reservation.id}:ref:absent`,
      reservationId: reservation.id,
      owner,
      target,
      status: "absent" as const,
    };
    try {
      const stopped = await recordEffect(
        { ...command, kind: "settle-unstarted", observation, now: ports.now() },
        { ...decision.intent.expected, observation },
        ports.effects,
      );
      return stopped.kind === "reconciled" &&
        stopped.state === "verified-absent"
        ? ({ kind: "verified-absent" } as const)
        : stopped;
    } catch {
      return uncertain;
    }
  }
  try {
    if ((await ports.effects.apply(decision.intent)) !== "recorded")
      return { kind: "rejected", reason: "state-conflict" } as const;
    const updated = ports.git.update(
      integration,
      decision.intent,
      signature,
      ports.readEffect,
    );
    if (updated)
      return {
        kind: "stopped-absent",
        advance: updated,
        startedVersion: decision.intent.expected.version + 1,
      } as const;
    return { kind: "executed", reservationId: reservation.id } as const;
  } catch {
    return { kind: "paused", reason: "sync-effect-uncertain" } as const;
  }
}

type ReconcilePorts = EffectAccess &
  Readonly<{
    git: {
      inspect(integration: Worktree, slot: EffectSlot): Inspection;
      restoreUnapplied(integration: Worktree, slot: EffectSlot): Inspection;
    };
    /** Ref-effect custody confirms the original writer is no longer active. */
    writerStopped: (reservation: EffectSlot["reservation"]) => boolean;
    /** A foreground main-only rejection proves the writer already restored its checkout. */
    mainAdvancedBeforeWrite?: (slot: EffectSlot) => boolean;
    observeEffect: (
      observation: NonNullable<EffectIntent["observation"]>,
    ) => "recorded" | "conflict";
    observeCommit: (
      id: string,
      observation: SyncObservation,
    ) => "recorded" | "conflict";
    readSync: (id: string) => Parameters<typeof recordSyncHead>[1]["sync"];
    head: SyncHeadPort;
  }>;

const uncertain = { kind: "paused", reason: "sync-effect-uncertain" } as const;

/** Recover from the durable effect and the original writer's exact Git
 * transition once. A verified absence retires the intent. */
export async function reconcileTargetSync(
  reservationId: string,
  integration: Worktree,
  ports: ReconcilePorts,
) {
  const before = ports.readEffect(reservationId);
  const input = validateSyncSlot(before, reservationId, integration);
  if (input.kind === "paused") return input;
  const { slot, reservation, target } = input;
  if (slot.state === "verified-absent")
    return { kind: "verified-absent" } as const;
  if (slot.state === "reserved" || !ports.writerStopped(reservation))
    return uncertain;

  const inspection = ports.mainAdvancedBeforeWrite
    ? {
        status: ports.mainAdvancedBeforeWrite(slot)
          ? ("absent" as const)
          : ("unknown" as const),
      }
    : ports.git.inspect(integration, slot);
  const observed =
    inspection.status === "unknown" &&
    slot.state !== "observed" &&
    !ports.mainAdvancedBeforeWrite
      ? ports.git.restoreUnapplied(integration, slot)
      : inspection;
  if (observed.status === "unknown" && slot.state !== "executing")
    return uncertain;
  if (slot.state !== "observed") {
    const { owner } = reservation;
    const evidence = {
      id: `${reservationId}:ref:${observed.status}`,
      reservationId,
      owner,
      target,
    };
    const observation =
      observed.status === "observed"
        ? {
            ...evidence,
            status: "observed" as const,
            result: {
              kind: "ref-updated" as const,
              update: target.update,
              clean: true,
            },
          }
        : { ...evidence, status: observed.status };
    if (ports.observeEffect(observation) !== "recorded") return uncertain;

    const current = ports.readEffect(reservationId);
    if (!current || !same(current.reservation, reservation)) return uncertain;
    const result = await recordEffect(
      {
        kind: "recover",
        expectedVersion: current.version,
        reservation,
        observation,
      },
      current,
      ports.effects,
    );
    if (result.kind !== "reconciled") return result;
    if (result.state === "verified-absent")
      return { kind: "verified-absent" } as const;
  }
  const current = ports.readEffect(reservationId);
  if (
    current?.state !== "observed" ||
    !same(current.reservation, reservation) ||
    observed.status !== "observed"
  )
    return uncertain;
  // An interrupted earlier insert may already exist. The receipt transaction
  // compares the exact durable observation and rejects a conflicting row.
  ports.observeCommit(reservationId, observed.observation);
  return recordSyncHead(
    {
      expectedVersion: current.version,
      reservationId,
      receiptId: `${reservationId}:sync-head`,
    },
    {
      version: current.version,
      sync: ports.readSync(reservationId),
      observed: observed.observation,
    },
    ports.head,
  );
}

function validateSyncSlot(
  before: EffectFacts,
  reservationId: string,
  integration: Worktree,
) {
  const slot = before?.slot;
  const reservation = slot?.reservation;
  if (
    !before ||
    !slot ||
    !reservation ||
    reservation.id !== reservationId ||
    reservation.target.kind !== "sync" ||
    !sameOwner(reservation.owner, integration) ||
    !same(before.reservation, reservation) ||
    before.state !== slot.state
  )
    return uncertain;
  return {
    kind: "valid" as const,
    slot,
    reservation,
    target: reservation.target,
  };
}
