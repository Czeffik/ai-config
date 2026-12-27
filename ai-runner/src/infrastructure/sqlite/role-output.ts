import { z } from "zod";
import {
  gitObject,
  id,
  same,
  type ModelAssignment,
} from "../../domain/coordination/identity.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { CorrectionReservation } from "../../domain/delivery/correction-binding.js";
import type { Reader } from "./ledger.js";
import { requireCurrent, type Transaction } from "./storage.js";

const response = z.strictObject({
  id,
  decision: z.enum(["fixed", "disputed"]),
  evidence: id,
});
const finding = z.strictObject({
  id,
  decision: z.enum(["resolved", "reopened"]),
  evidence: id,
});
const output = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("correction"),
    correctionId: id,
    worker: id,
    responses: z.array(response),
  }),
  z.strictObject({
    kind: z.literal("recheck"),
    correctionId: id,
    reviewer: id,
    tree: gitObject,
    findings: z.array(finding),
  }),
]);
export type CorrectionOutput = z.infer<typeof output>;
type Observation = RoleCompletionIntent["evidence"]["observation"];

export type CorrectionMode = Readonly<{
  kind: "correction" | "recheck";
  correctionId: string;
}>;

function reservedCorrection(tx: Reader, assignment: ModelAssignment) {
  const { role, scope } = assignment;
  if (scope.kind !== "card") return null;
  const attempt =
    role === "correction"
      ? assignment.attemptId
      : role === "reviewer"
        ? assignment.reviewSubject?.workerAttemptId
        : null;
  if (!attempt) return null;
  const record = tx.get<CorrectionReservation>("correction-reservation", [
    attempt,
  ]);
  if (
    !record?.recheckId ||
    record.attemptId !== attempt ||
    record.runId !== assignment.runId ||
    record.planRef !== assignment.planRef ||
    record.cardId !== scope.cardId
  )
    return null;
  const mode: CorrectionMode = {
    kind: role === "correction" ? "correction" : "recheck",
    correctionId: record.recheckId,
  };
  return { mode, requiredIds: record.requiredFindingIds };
}

export function correctionMode(tx: Reader, assignment: ModelAssignment) {
  return reservedCorrection(tx, assignment)?.mode ?? null;
}

export function requiredOutputMode(tx: Reader, observation: Observation) {
  const mode =
    tx.get<CorrectionMode>("role-output-mode", [observation.reservationId]) ??
    correctionMode(tx, observation.assignment);
  return (mode?.kind === "correction" &&
    observation.result.kind === "candidate") ||
    (mode?.kind === "recheck" && observation.result.kind === "review")
    ? mode
    : null;
}

type RecordedOutput = Readonly<{
  reservationId: string;
  assignmentId: string;
  output: CorrectionOutput;
}>;

const outputIdentity = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("correction"), correctionId: id, worker: id }),
  z.object({
    kind: z.literal("recheck"),
    correctionId: id,
    reviewer: id,
    tree: gitObject,
  }),
]);

export type RejectedCorrectionOutput = Readonly<{
  reason: "malformed-structured-output" | "finding-ids-mismatch";
  output: unknown;
  requiredFindingIds: readonly string[];
}>;

function validateCorrectionInput(
  tx: Reader,
  observation: Observation,
  received: unknown,
) {
  const { assignment, reservationId } = observation;
  const binding = reservedCorrection(tx, assignment);
  const identity = outputIdentity.safeParse(received);
  requireCurrent(
    binding &&
      observation.exit === "stopped" &&
      identity.success &&
      identity.data.kind === binding.mode.kind &&
      identity.data.correctionId === binding.mode.correctionId &&
      same(requiredOutputMode(tx, observation), binding.mode),
  );
  tx.expect("role-output-mode", [reservationId], binding.mode);
  const submitted = identity.data;
  requireCurrent(
    submitted.kind === "correction"
      ? submitted.worker === assignment.actor
      : submitted.reviewer === assignment.actor &&
          submitted.tree === assignment.input,
  );
  const parsed = output.safeParse(received);
  const { requiredIds } = binding;
  return { parsed, requiredIds };
}

/** Check the independently observed output against the reservation before settling. */
export function assessCorrectionOutput(
  tx: Reader,
  observation: Observation,
  received: unknown,
):
  | Readonly<{ kind: "verified"; output: CorrectionOutput }>
  | Readonly<{ kind: "rejected"; rejection: RejectedCorrectionOutput }> {
  const { parsed, requiredIds } = validateCorrectionInput(
    tx,
    observation,
    received,
  );
  const reject = (reason: RejectedCorrectionOutput["reason"]) => ({
    kind: "rejected" as const,
    rejection: { reason, output: received, requiredFindingIds: requiredIds },
  });
  if (!parsed.success) return reject("malformed-structured-output");
  const entries =
    parsed.data.kind === "correction"
      ? parsed.data.responses
      : parsed.data.findings;
  const actual = new Set(entries.map(({ id }) => id));
  if (
    entries.length !== requiredIds.length ||
    actual.size !== entries.length ||
    requiredIds.some((id) => !actual.has(id))
  )
    return reject("finding-ids-mismatch");
  return { kind: "verified", output: parsed.data };
}

export function recordCorrectionOutput(
  tx: Transaction,
  observation: Observation,
  submitted: CorrectionOutput,
) {
  tx.insert("role-structured-output", [observation.observationId], {
    reservationId: observation.reservationId,
    assignmentId: observation.assignment.id,
    output: submitted,
  } satisfies RecordedOutput);
}

export function recordedOutput(tx: Reader, observation: Observation) {
  const recorded = tx.get<RecordedOutput>("role-structured-output", [
    observation.observationId,
  ]);
  return recorded &&
    recorded.reservationId === observation.reservationId &&
    recorded.assignmentId === observation.assignment.id
    ? recorded.output
    : null;
}

export function completedOutput(tx: Reader, completion: RoleCompletionIntent) {
  const { observation } = completion.evidence;
  tx.expect("role-observation", [observation.observationId], observation);
  tx.expect(
    "role-observation-used",
    [observation.observationId],
    completion.transition.id,
  );
  return observation.reservationId === completion.expected.reservation.id &&
    same(
      completion.expected.reservation.target.assignment,
      observation.assignment,
    )
    ? recordedOutput(tx, observation)
    : null;
}
