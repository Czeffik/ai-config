import {
  decideResolution,
  type ConflictReservation,
} from "../../domain/conflicts/sync.js";
import {
  sameTargetBranches,
  type TargetBranches,
} from "../../domain/conflicts/target.js";
import {
  decideConflictOwnerHold,
  type ConflictOwnerHold,
} from "../../domain/conflicts/owner-hold.js";
import {
  effectKey,
  type EffectReservation,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import {
  same,
  sameOwner,
  type Owner,
  type SyncBinding,
} from "../../domain/coordination/identity.js";
import type {
  CodexArtifacts,
  CodexObservation,
  ThreadBinding,
} from "../codex/adapter.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import {
  bump,
  currentRun,
  requireRun,
  runEvent,
  runOwner,
  writeRun,
  type Reader,
  type Supervisor,
} from "./ledger.js";
import { requireCurrent, type Storage } from "./storage.js";

type Stop = Readonly<{
  reservation: EffectReservation;
  observation: CodexObservation;
}>;

function verifiedStop(tx: Reader, owner: Owner, id: string) {
  const run = currentRun(tx, owner.runId);
  const stop = tx.get<Stop>("runtime-stop", [id]);
  const slot = tx.get<EffectSlot>("effect", [id]);
  const thread = tx.get<ThreadBinding>("codex-thread", [owner.runId, id]);
  const started = tx.get<number>("effect-start", [id]);
  const target = slot?.reservation.target;
  const artifacts = tx.get<CodexArtifacts>("codex-artifacts", [id]);
  const sync = tx.get<SyncBinding>("sync-binding", [
    owner.runId,
    owner.planRef,
  ]);
  const profile = run?.state.history.at(-1)?.profile;
  if (
    !run ||
    !sameOwner(owner, runOwner(run)) ||
    !stop ||
    !slot ||
    !["executing", "observed"].includes(slot.state) ||
    !same(tx.get("effect-key", effectKey(slot.reservation)), id) ||
    started === null ||
    started <= slot.reservation.expectedVersion ||
    started > run.version ||
    !same(stop.reservation, slot.reservation) ||
    !sameOwner(slot.reservation.owner, owner) ||
    target?.kind !== "model" ||
    target.assignment.role !== "conflict-resolution" ||
    target.assignment.scope.kind !== "sync" ||
    !target.sync ||
    !same(target.sync, sync) ||
    target.sync.previewId !== target.assignment.scope.previewId ||
    !target.conflictPacket ||
    !same(
      target.conflictPacket,
      tx.get("conflict-packet", [owner.runId, owner.planRef]),
    ) ||
    !same(
      target.assignment,
      tx.get("model-assignment", [target.assignment.attemptId]),
    ) ||
    stop.observation.exit !== "stopped" ||
    stop.observation.kind !== "completed" ||
    !profile ||
    profile.id !== target.assignment.profileId ||
    !artifacts?.identity ||
    !same(artifacts, stop.observation.artifacts) ||
    !thread ||
    !same(thread.outputMode, {
      kind: "conflict",
      version: 1,
      previewId: target.sync.previewId,
    }) ||
    thread.role !== "conflict-resolution" ||
    thread.threadId !== stop.observation.threadId ||
    thread.runId !== owner.runId ||
    thread.planRef !== owner.planRef ||
    thread.reservationId !== id ||
    thread.assignmentId !== target.assignment.id ||
    thread.sessionId !== target.assignment.sessionId ||
    thread.attemptId !== target.assignment.attemptId
  )
    return null;
  const output = stop.observation.output;
  if (
    (output.kind !== "proposal" && output.kind !== "question") ||
    Buffer.byteLength(output.wire, "utf8") > profile.limits.outputBytes
  )
    return null;
  return { observation: stop.observation, assignment: target.assignment };
}

/** The reader reconstructs the full binding on each call, including after process restart. */
export function stoppedConflictReader(store: Storage, owner: Owner) {
  return async (id: string) =>
    store.read((tx) => verifiedStop(tx, owner, id)?.observation ?? null);
}

export function recordConflictOwnerHold(
  store: Storage,
  supervisor: Supervisor,
  hold: ConflictOwnerHold,
) {
  const { owner } = hold;
  return writeRun(store, supervisor, owner.runId, (tx) => {
    const run = requireRun(tx, owner);
    const key = [owner.runId, owner.planRef];
    const binding = tx.get<SyncBinding>("sync-binding", key);
    const previous = tx.get<ConflictOwnerHold>("conflict-owner-hold", key);
    const stopped = hold.stop
      ? verifiedStop(tx, owner, hold.stop.reservationId)
      : null;
    const completion =
      stopped &&
      tx.get<RoleCompletionIntent>("role-result", [
        owner.runId,
        stopped.assignment.attemptId,
      ]);
    const stop =
      stopped &&
      completion?.effect === "observed" &&
      completion.evidence.observation.exit === "stopped"
        ? {
            reservationId: completion.evidence.observation.reservationId,
            attemptId: stopped.assignment.attemptId,
            observationId: completion.evidence.observation.observationId,
          }
        : null;
    const outcome = decideConflictOwnerHold(hold, {
      owner: runOwner(run),
      binding,
      version: run.version,
      phase: run.phase,
      stop,
      previous,
    });
    requireCurrent(outcome.kind !== "rejected");
    if (outcome.kind === "duplicate") return;
    tx.insert("conflict-owner-hold", key, outcome.intent.hold);
    runEvent(tx, owner, hold.eventId, "conflict-owner-hold", hold);
    bump(tx, run, { phase: outcome.intent.phase });
  });
}

type Resolution = Parameters<typeof decideResolution>[0];

export type ObsoleteConflictResolution = Readonly<{
  reservationId: string;
  observationId: string;
  observation: Resolution;
  replacement: TargetBranches;
}>;

/** Preserve the result and retire only its authority over this preview. */
export function recordObsoleteConflictResolution(
  store: Storage,
  supervisor: Supervisor,
  owner: Owner,
  attempt: ConflictReservation,
  completion: RoleCompletionIntent,
  observation: Resolution,
  replacement: TargetBranches,
) {
  const { binding, attemptId } = attempt.approval;
  const { id } = completion.expected.reservation;
  return writeRun(store, supervisor, owner.runId, (tx) => {
    const run = requireRun(tx, owner);
    const scope = [owner.runId, owner.planRef];
    const key = [...scope, binding.previewId];
    const stop = verifiedStop(tx, owner, id);
    const effect = tx.get<EffectSlot>("effect", [id]);
    const conflict = tx.get<{
      reservation: ConflictReservation;
      status: string;
    }>("conflict-slot", key);
    requireCurrent(
      run.phase !== "paused" &&
        run.phase !== "accepted" &&
        stop?.observation.kind === "completed" &&
        stop.observation.output.kind === "proposal" &&
        conflict?.status === "resolved" &&
        same(conflict.reservation, attempt) &&
        sameTargetBranches(binding, {
          ...replacement,
          mainTip: binding.mainTip,
        }) &&
        replacement.mainTip !== binding.mainTip,
    );
    tx.expect("sync-binding", scope, binding);
    tx.expect("conflict-owner-hold", scope, null);
    tx.expect("sync-candidate", scope, null);
    tx.expect("role-result", [owner.runId, attemptId], completion);
    const resolved = decideResolution(observation, {
      branch: binding,
      observation,
      effect,
      completion,
      assignment: {
        assignmentId: stop!.assignment.id,
        worker: stop!.assignment.actor,
        reservation: attempt,
      },
    });
    requireCurrent(resolved.kind === "prepare-checks");
    const retired = {
      reservationId: id,
      observationId: observation.observationId,
      observation,
      replacement,
    } satisfies ObsoleteConflictResolution;
    tx.insert("obsolete-conflict-resolution", key, retired);
    runEvent(
      tx,
      owner,
      `obsolete-conflict:${id}`,
      "conflict-resolution-obsolete",
      retired,
    );
    bump(tx, run);
  });
}
