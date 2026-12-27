import type { CodexObservation, ThreadBinding } from "../codex/adapter.js";
import type { Reader } from "../sqlite/ledger.js";
import type { RoleAdmission } from "../../interfaces/roles/index.js";

/** Only a stopped, fully consumed SDK stream bound in both indexes owns token evidence. */
export function verifiedUsageThread(
  tx: Reader,
  reservation: RoleAdmission["reservation"],
  sdk: CodexObservation,
) {
  const { threadId } = sdk;
  if (
    sdk.exit !== "stopped" ||
    !threadId ||
    sdk.threadIdentityVerified !== true
  )
    return false;
  const a = reservation.target.assignment;
  const binding = tx.get<ThreadBinding>("codex-thread", [
    a.runId,
    reservation.id,
  ]);
  return (
    binding?.threadId === threadId &&
    binding.reservationId === reservation.id &&
    binding.runId === a.runId &&
    binding.planRef === a.planRef &&
    binding.assignmentId === a.id &&
    binding.attemptId === a.attemptId &&
    binding.sessionId === a.sessionId &&
    binding.role === a.role &&
    tx.get<string>("codex-thread-id", [threadId]) === reservation.id
  );
}
