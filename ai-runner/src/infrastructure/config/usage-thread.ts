import { same } from "../../domain/coordination/identity.js";
import type { CodexObservation, ThreadBinding } from "../codex/adapter.js";
import { digest, type Reader } from "../sqlite/ledger.js";
import { requireCurrent, type Transaction } from "../sqlite/storage.js";
import type { RoleAdmission } from "../../interfaces/roles/index.js";

type Reservation = RoleAdmission["reservation"];
type ThreadOwner = Readonly<{
  version: 1;
  reservation: Reservation;
  binding: ThreadBinding;
}>;
type UsageCapture = Readonly<{
  version: 1;
  binding: ThreadBinding;
  stopDigest: string;
}>;

export type RuntimeStop = Readonly<{
  reservation: Reservation;
  observation: CodexObservation;
  /** Absent on legacy stops. Null records that no witness was captured. */
  usageCapture?: UsageCapture | null;
}>;

function matchesAssignment(
  binding: ThreadBinding | null | undefined,
  reservation: Reservation,
  threadId: string,
): binding is ThreadBinding {
  const a = reservation.target.assignment;
  return (
    !!binding &&
    binding.threadId === threadId &&
    binding.reservationId === reservation.id &&
    binding.runId === a.runId &&
    binding.planRef === a.planRef &&
    binding.assignmentId === a.id &&
    binding.attemptId === a.attemptId &&
    binding.sessionId === a.sessionId &&
    binding.role === a.role
  );
}

function threadOwner(
  reservation: Reservation,
  binding: ThreadBinding,
): ThreadOwner {
  return { version: 1, reservation, binding };
}

export function recordThreadBinding(
  tx: Transaction,
  reservation: Reservation,
  binding: ThreadBinding,
) {
  const threadId = binding.threadId;
  requireCurrent(threadId && matchesAssignment(binding, reservation, threadId));
  const owner = threadOwner(reservation, binding);
  const existing = tx.get<ThreadOwner>("codex-thread-owner", [threadId]);
  if (existing === null) tx.insert("codex-thread-owner", [threadId], owner);
  else requireCurrent(same(existing, owner));
  tx.insert("codex-thread-id", [threadId], reservation.id);
  tx.insert("codex-thread", [binding.runId, reservation.id], binding);
}

function stoppedThread(sdk: CodexObservation) {
  return sdk.exit === "stopped" && sdk.threadIdentityVerified === true
    ? sdk.threadId
    : null;
}

function currentBinding(
  tx: Reader,
  reservation: Reservation,
  threadId: string,
) {
  const binding = tx.get<ThreadBinding>("codex-thread", [
    reservation.target.assignment.runId,
    reservation.id,
  ]);
  return matchesAssignment(binding, reservation, threadId) &&
    tx.get<string>("codex-thread-id", [threadId]) === reservation.id
    ? binding
    : null;
}

function capture(
  reservation: Reservation,
  observation: CodexObservation,
  binding: ThreadBinding,
): UsageCapture {
  return {
    version: 1,
    binding,
    // Use the same JSON representation as the private stop row.
    stopDigest: digest(JSON.stringify({ reservation, observation, binding })),
  };
}

export function captureUsageThread(
  tx: Reader,
  reservation: Reservation,
  sdk: CodexObservation,
): UsageCapture | null {
  const threadId = stoppedThread(sdk);
  if (!threadId || !sdk.usage) return null;
  const binding = currentBinding(tx, reservation, threadId);
  return binding &&
    same(
      tx.get("codex-thread-owner", [threadId]),
      threadOwner(reservation, binding),
    )
    ? capture(reservation, sdk, binding)
    : null;
}

function verifiedCapture(tx: Reader, stop: RuntimeStop) {
  const { reservation, observation, usageCapture } = stop;
  const threadId = stoppedThread(observation);
  const binding = usageCapture?.binding;
  return (
    !!threadId &&
    !!observation.usage &&
    matchesAssignment(binding, reservation, threadId) &&
    same(usageCapture, capture(reservation, observation, binding)) &&
    same(
      tx.get("codex-thread-owner", [threadId]),
      threadOwner(reservation, binding),
    )
  );
}

function currentlyOwnedThread(tx: Reader, stop: RuntimeStop) {
  const { reservation, observation, usageCapture } = stop;
  const threadId = stoppedThread(observation);
  if (!threadId) return false;
  const binding = currentBinding(tx, reservation, threadId);
  if (!binding) return false;
  const owner = tx.get("codex-thread-owner", [threadId]);
  return owner === null
    ? usageCapture === undefined
    : same(owner, threadOwner(reservation, binding));
}

export function verifiedStoppedUsage(tx: Reader, stop: RuntimeStop) {
  const verified =
    stop.usageCapture == null
      ? currentlyOwnedThread(tx, stop)
      : verifiedCapture(tx, stop);
  return verified ? stop.observation.usage : null;
}

export function canQuoteStoppedThread(tx: Reader, stop: RuntimeStop) {
  return (
    currentlyOwnedThread(tx, stop) &&
    (stop.usageCapture == null || verifiedCapture(tx, stop))
  );
}
