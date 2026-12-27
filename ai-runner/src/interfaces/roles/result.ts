import { z } from "zod";
import type { DeepReadonly } from "../../domain/contracts.js";
import {
  id,
  same,
  snapshot,
  validVersion,
} from "../../domain/coordination/identity.js";
import {
  ordinaryCheckCurrent,
  type OrdinaryCheckObservation,
} from "../../domain/coordination/ordinary-checks.js";
import { decideRoleCompletion } from "../../domain/coordination/roles.js";
import {
  deny,
  evidenceUnavailable,
  roleThreadAvailable,
  type PreparedRole,
  type RoleThread,
} from "./context.js";
import { exactIds, recheckOutput, workerOutput } from "./correction.js";

type Completion = Parameters<typeof decideRoleCompletion>[0];
type Facts = Parameters<typeof decideRoleCompletion>[1];
type Observation = NonNullable<Facts["observation"]>;
type Result = Observation["result"];

/** Minimum result surface shared with the locked F4 SDK adapter. */
export type RoleObservation = DeepReadonly<{
  kind: string;
  exit: "stopped" | "unknown" | "not-started";
  threadId: string | null;
  observed: Observation["observed"];
  output?: unknown;
  reason?: string;
}>;

export type RoleSettlement = Readonly<{
  command: Completion;
  facts: Omit<Facts, "observation" | "review" | "blocker">;
  /** Current trusted observation and binding, loaded for this reservation and observation ID. */
  sdk: RoleObservation;
  binding: RoleThread | null;
  priorThreads: readonly RoleThread[] | null;
  ordinaryCheck?: OrdinaryCheckObservation;
  /** Independent Git observation taken after the owned process has exited. */
  candidate?: Readonly<{
    observationId: string;
    reservationId: string;
    assignmentId: string;
    base: string;
    tree: string;
    changedPaths: readonly string[];
  }>;
}>;

const validateCompletion = z.strictObject({
  kind: z.literal("completed"),
}).safeParse;
const review = z.strictObject({
  kind: z.literal("review"),
  findings: z.array(z.unknown()),
});
const blocker = z.strictObject({
  kind: z.literal("blocker"),
  question: z.strictObject({
    id,
    generation: z.number().safe().int().positive(),
    text: id,
    consequence: id,
    recommendation: id,
    affectedIds: z.array(id).min(1),
  }),
});

function roleObservation(
  { request: { assignment }, reservation }: PreparedRole,
  { command, sdk }: RoleSettlement,
  result: Result,
  exit: Observation["exit"] = "stopped",
): Observation {
  return {
    assignment,
    reservationId: reservation.id,
    observationId: command.observationId,
    exit,
    observed: sdk.observed,
    result,
  };
}

function decide(
  prepared: PreparedRole,
  settled: RoleSettlement,
  result: Result,
  exit: Observation["exit"] = "stopped",
) {
  return decideRoleCompletion(settled.command, {
    ...settled.facts,
    observation: roleObservation(prepared, settled, result, exit),
  });
}

function candidate(prepared: PreparedRole, settled: RoleSettlement) {
  const { candidate: change, command } = settled;
  const { assignment } = prepared.request;
  if (
    !change ||
    change.observationId !== command.observationId ||
    change.reservationId !== command.reservationId ||
    change.assignmentId !== assignment.id ||
    change.base !== assignment.input
  )
    return null;
  return {
    kind: "candidate" as const,
    tree: change.tree,
    changedPaths: change.changedPaths,
  };
}

function corrected(prepared: PreparedRole, settled: RoleSettlement) {
  const verified = validateCorrectionOutput(prepared, settled);
  if (verified.kind === "rejected") return verified;
  const { packet, output } = verified;
  const result = candidate(prepared, settled);
  if (!result) return evidenceUnavailable("candidate-observation-unavailable");
  if (packet.reservation.recheckId) {
    if (!canProjectStop(settled)) return deny("stale-role-response");
    const disposition = decide(prepared, settled, result);
    if (disposition.kind !== "eligible") return disposition;
    return snapshot({
      kind: "correction-observed" as const,
      observation: disposition.intent.evidence.observation,
      output,
    });
  }
  if (!exactIds(packet.requiredIds, output.responses))
    return deny("finding-ids-mismatch");
  if (result.tree === packet.reservation.originalTree)
    return evidenceUnavailable("correction-tree-unchanged");
  return decide(prepared, settled, result);
}

/** Match a fresh stop to the current reservation or its recorded uncertain exit.
 * The trusted store evaluates the result and owns the completion transaction. */
function canProjectStop({ command, facts }: RoleSettlement) {
  if (command.expectedVersion !== facts.version) return false;
  const previous = facts.previous;
  if (!previous)
    return facts.role.state === "executing" || facts.role.state === "observed";
  return (
    (facts.role.state === "uncertain" || facts.role.state === "observed") &&
    previous.state === "uncertain" &&
    previous.effect === "uncertain" &&
    !previous.reconciles &&
    same(previous.expected.reservation, facts.role.reservation) &&
    command.expectedVersion > previous.transition.expectedStateVersion &&
    command.observationId !== previous.evidence.observation.observationId &&
    command.transitionId !== previous.transition.id &&
    command.eventId !== previous.event.id
  );
}

function reviewObservation(
  prepared: PreparedRole,
  settled: RoleSettlement,
  findings: readonly unknown[],
): Observation | null {
  const { assignment } = prepared.request;
  const subject = assignment.reviewSubject;
  if (!assignment.reviewId || !subject) return null;
  return roleObservation(prepared, settled, {
    kind: "review",
    submission: {
      reviewId: assignment.reviewId,
      reviewer: assignment.actor,
      ref: subject.ref,
      tree: assignment.input,
      findings,
    },
  });
}

const reviewedCorrection = recheckOutput.extend({
  reviewFindings: z.array(z.unknown()),
});

function rechecked(prepared: PreparedRole, settled: RoleSettlement) {
  if (!canProjectStop(settled)) return deny("stale-role-response");
  const decoded = validateRecheckOutput(prepared, settled);
  if (decoded.kind === "rejected") return decoded;
  const { reviewFindings, ...output } = decoded.data;
  const observation = reviewObservation(prepared, settled, reviewFindings);
  return observation
    ? snapshot({ kind: "review-observed" as const, observation, output })
    : deny("recheck-output-unverified");
}

/** Map the stopped SDK evidence to one role observation. The trusted store
 * records review, blocker and structured correction evidence before evaluation. */
export function mapRoleResult(prepared: PreparedRole, settled: RoleSettlement) {
  const input = validateRoleResultInput(prepared, settled);
  if (input.kind === "rejected") return input;
  const { sdk, request } = input;
  if (sdk.exit === "unknown")
    return decide(
      prepared,
      settled,
      { kind: "uncertain", reason: sdk.reason ?? "unverified-process-exit" },
      "unknown",
    );
  if (sdk.exit === "not-started")
    return evidenceUnavailable("role-did-not-start");
  if (sdk.kind !== "completed" && sdk.kind !== "blocker")
    return decide(prepared, settled, {
      kind: sdk.kind === "cancelled" ? "cancelled" : "failed",
      reason: sdk.reason ?? "role-result-unavailable",
    });
  const refusal = validateStoppedRole(prepared, settled);
  if (refusal) return refusal;

  if (sdk.kind === "blocker") return decodeBlocker(prepared, settled);
  if (request.outputMode?.kind === "correction")
    return corrected(prepared, settled);
  if (request.outputMode?.kind === "review-and-recheck")
    return rechecked(prepared, settled);
  if (request.assignment.role === "reviewer")
    return decodeReview(prepared, settled);
  if (!validateCompletion(sdk.output).success)
    return deny("worker-output-unverified");
  const result = candidate(prepared, settled);
  return result
    ? decide(prepared, settled, result)
    : evidenceUnavailable("candidate-observation-unavailable");
}

function validateCorrectionOutput(
  prepared: PreparedRole,
  settled: RoleSettlement,
) {
  const packet = prepared.correction;
  const output = workerOutput.safeParse(settled.sdk.output);
  const a = prepared.request.assignment;
  if (
    !packet ||
    !output.success ||
    output.data.correctionId !== packet.correlationId ||
    output.data.worker !== a.actor
  )
    return deny("correction-output-unverified");
  return { kind: "valid" as const, packet, output: output.data };
}

function validateRecheckOutput(
  prepared: PreparedRole,
  settled: RoleSettlement,
) {
  const packet = prepared.correction;
  const a = prepared.request.assignment;
  const decoded = reviewedCorrection.safeParse(settled.sdk.output);
  if (
    !packet?.worker ||
    !decoded.success ||
    decoded.data.correctionId !== packet.correlationId ||
    decoded.data.reviewer !== a.actor ||
    decoded.data.tree !== a.input
  )
    return deny("recheck-output-unverified");
  return { kind: "valid" as const, data: decoded.data };
}

function validateRoleResultInput(
  prepared: PreparedRole,
  settled: RoleSettlement,
) {
  const { command, facts, sdk } = settled;
  const { request } = prepared;
  if (
    !same(command.assignment, request.assignment) ||
    !same(facts.role.reservation, prepared.reservation) ||
    command.reservationId !== request.reservationId ||
    ![command.observationId, command.transitionId, command.eventId].every(
      (value) => id.safeParse(value).success,
    ) ||
    !validVersion(command.expectedVersion) ||
    command.expectedVersion <= prepared.reservation.expectedVersion ||
    (command.expectedVersion !== facts.version && !facts.previous) ||
    (sdk.observed.model !== null &&
      sdk.observed.model !== request.assignment.requested.model) ||
    (sdk.observed.effort !== null &&
      sdk.observed.effort !== request.assignment.requested.effort)
  )
    return deny("stale-role-response");
  return { kind: "valid" as const, sdk, request };
}

function validateStoppedRole(prepared: PreparedRole, settled: RoleSettlement) {
  const { priorThreads, binding, sdk, facts } = settled;
  const { request } = prepared;
  if (!priorThreads || !binding)
    return evidenceUnavailable("thread-observation-unavailable");
  if (
    sdk.threadId !== binding.threadId ||
    !roleThreadAvailable(prepared, binding, priorThreads)
  )
    return deny("role-thread-unverified");
  if (
    prepared.approval.kind === "ordinary-review" &&
    !ordinaryCheckCurrent(
      prepared.approval.expected.proof,
      settled.ordinaryCheck,
      facts.version,
      request.reservationId,
    )
  )
    return evidenceUnavailable("checked-candidate-stale");

  return null;
}

function decodeBlocker(prepared: PreparedRole, settled: RoleSettlement) {
  if (!canProjectStop(settled)) return deny("stale-role-response");
  const question = blocker.safeParse(settled.sdk.output);
  if (!question.success || prepared.request.assignment.scope.kind !== "card")
    return deny("blocker-output-unverified");
  return snapshot({
    kind: "blocker-observed" as const,
    observation: roleObservation(prepared, settled, {
      kind: "blocker",
      question: question.data.question,
    }),
  });
}

function decodeReview(prepared: PreparedRole, settled: RoleSettlement) {
  if (!canProjectStop(settled)) return deny("stale-role-response");
  const output = review.safeParse(settled.sdk.output);
  const observation = output.success
    ? reviewObservation(prepared, settled, output.data.findings)
    : null;
  return observation
    ? snapshot({
        kind: "review-observed" as const,
        observation,
        output: undefined,
      })
    : deny("review-output-unverified");
}
