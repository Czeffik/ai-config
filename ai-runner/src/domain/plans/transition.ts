import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import {
  savePlan,
  reviewPlan,
  approvePlan,
  replan,
  askQuestion,
  answerQuestion,
  evaluatePlanAuthorization,
  type CurrentDraftPlanApprovalReader,
  type PlanState,
} from "./lifecycle.js";

export type PlanTransitionIntent = DeepReadonly<{
  runId: string;
  expectedStateVersion: number;
  state: PlanState;
  previousState: PlanState;
  action: string;
  authority: { actor: string; proofId: string };
  reviewReceiptId: string | null;
  event: {
    id: string;
    kind: string;
    actor: string;
    planRef: string | null;
    reviewReceiptId: string | null;
  };
}>;
/** The trusted adapter atomically compares the version, verifies the actor proof,
 * compares the full previousState with stored state and stores state and event. For review it must also verify the independent,
 * passing receipt against the exact run, plan and reviewer; free text is not a receipt.
 * For approval it must verify the stored review receipt against the preceding
 * exact state and record the authenticated human approval proof. Conflicts have no effects. */
export interface PlanTransitionPort {
  apply(
    intent: PlanTransitionIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
const id = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const authorization = z.strictObject({
  command: z.unknown(),
  expectedStateVersion: z.number().int().nonnegative().safe(),
  authority: z.strictObject({ actor: id, proofId: id }),
});
const transition = authorization.extend({
  action: z.enum(["save", "review", "approve", "replan", "ask", "answer"]),
  eventId: id,
  reviewReceiptId: id.optional(),
});

const validateTransitionInput = transition.safeParse;
const validateAuthorizationInput = authorization.safeParse;

const decide = {
  save: savePlan,
  review: reviewPlan,
  approve: approvePlan,
  replan,
  ask: askQuestion,
  answer: answerQuestion,
};

function authorizedTransition(
  input: z.infer<typeof transition>,
  state: PlanState,
) {
  const { action, reviewReceiptId, authority } = input;
  if (state.owner !== authority.actor) return false;
  const active = state.history.at(-1);
  if (action === "review")
    return !!reviewReceiptId && active?.review?.receiptId === reviewReceiptId;
  if (reviewReceiptId) return false;
  return (
    action !== "approve" || active?.approval?.proofId === authority.proofId
  );
}

/** State, operator and clock observations must come from trusted application boundaries. */
export async function transitionPlan(raw: unknown, port: PlanTransitionPort) {
  const parsed = validateTransitionInput(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const {
    action,
    command: input,
    expectedStateVersion,
    eventId,
    authority,
    reviewReceiptId,
  } = parsed.data;
  const decision = decide[action](input);
  if (
    decision.kind === "rejected" ||
    !authorizedTransition(parsed.data, decision.state)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-decision" as const,
    });
  const result = await port.apply(
    freeze({
      action,
      authority,
      reviewReceiptId: reviewReceiptId ?? null,
      runId: decision.state.runId,
      expectedStateVersion,
      state: decision.state,
      previousState: structuredClone((input as { state: PlanState }).state),
      event: {
        id: eventId,
        kind: decision.kind,
        actor: authority.actor,
        planRef: decision.state.history.at(-1)?.ref ?? null,
        reviewReceiptId: reviewReceiptId ?? null,
      },
    }),
  );
  return result.kind === "recorded"
    ? freeze({ kind: "recorded" as const, eventId })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}

export type PlanAuthorizationIntent = DeepReadonly<{
  state: PlanState;
  expectedStateVersion: number;
  planRef: string;
  repository: string;
  head: string;
  authority: { actor: string; proofId: string };
  reviewReceiptId: string;
  approvalProofId: string;
}>;
/** Verify the exact current stored state and version, authenticated actor, independent
 * review and human approval bindings. The caller must reserve or revalidate this result
 * and live Git facts atomically before any external launch. */
export interface PlanAuthorizationPort {
  readCurrentApproval?: CurrentDraftPlanApprovalReader;
  verify(
    intent: PlanAuthorizationIntent,
  ): Promise<Readonly<{ kind: "verified" | "conflict" }>>;
}
export async function authorizeRecordedPlan(
  raw: unknown,
  port: PlanAuthorizationPort,
) {
  const parsed = validateAuthorizationInput(raw);
  if (!parsed.success)
    return freeze({ kind: "rejected" as const, reason: "invalid-command" });
  const { command, expectedStateVersion, authority } = parsed.data;
  const readCurrentApproval = port.readCurrentApproval?.bind(port);
  const eligible = evaluatePlanAuthorization(
    command,
    readCurrentApproval
      ? { expectedStateVersion, readCurrentApproval }
      : undefined,
  );
  if (eligible.kind !== "eligible")
    return freeze({ kind: "rejected" as const, reason: "invalid-plan" });
  const { verifiedApproval } = eligible;
  const state =
    verifiedApproval?.state ?? (command as { state: PlanState }).state;
  const active = state.history.at(-1);
  if (!active?.review || !active.approval || authority.actor !== state.owner)
    return freeze({ kind: "rejected" as const, reason: "invalid-authority" });
  const checked = await port.verify(
    freeze({
      state: structuredClone(state),
      expectedStateVersion:
        verifiedApproval?.stateVersion ?? expectedStateVersion,
      planRef: eligible.planRef,
      repository: state.repository,
      head: state.head,
      authority,
      reviewReceiptId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  return checked.kind === "verified"
    ? freeze({ kind: "authorized" as const, planRef: eligible.planRef })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" });
}
