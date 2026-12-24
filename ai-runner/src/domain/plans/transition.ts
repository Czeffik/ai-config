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
} from "./lifecycle.js";

type PlanState = Extract<
  ReturnType<typeof askQuestion>,
  { kind: "asked" }
>["state"];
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
const command = z.strictObject({
  action: z.enum(["save", "review", "approve", "replan", "ask", "answer"]),
  command: z.unknown(),
  expectedStateVersion: z.number().int().nonnegative().safe(),
  eventId: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0),
  authority: z.strictObject({
    actor: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    proofId: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
  }),
  reviewReceiptId: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0)
    .optional(),
});
/** State, operator and clock observations must come from trusted application boundaries. */
export async function transitionPlan(raw: unknown, port: PlanTransitionPort) {
  const parsed = command.safeParse(raw);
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
  const decision =
    action === "save"
      ? savePlan(input)
      : action === "review"
        ? reviewPlan(input)
        : action === "approve"
          ? approvePlan(input)
          : action === "replan"
            ? replan(input)
            : action === "ask"
              ? askQuestion(input)
              : answerQuestion(input);
  if (
    decision.kind === "rejected" ||
    (action === "review" && !reviewReceiptId) ||
    (action !== "review" && reviewReceiptId)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-decision" as const,
    });
  const active = decision.state.history.at(-1);
  if (
    (action === "review" && active?.review?.receiptId !== reviewReceiptId) ||
    (action === "approve" && active?.approval?.proofId !== authority.proofId)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-decision" as const,
    });
  if (decision.state.owner !== authority.actor)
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
/** Verify the exact current stored state, authenticated actor, independent review receipt,
 * and human approval attestation and their run/revision/ref bindings. The caller must
 * reserve or revalidate this result atomically before any external launch. */
export interface PlanAuthorizationPort {
  verify(
    intent: PlanAuthorizationIntent,
  ): Promise<Readonly<{ kind: "verified" | "conflict" }>>;
}
export async function authorizeRecordedPlan(
  raw: unknown,
  port: PlanAuthorizationPort,
) {
  const parsed = z
    .strictObject({
      command: z.unknown(),
      expectedStateVersion: z.number().int().nonnegative().safe(),
      authority: z.strictObject({
        actor: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0),
        proofId: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0),
      }),
    })
    .safeParse(raw);
  if (!parsed.success)
    return freeze({ kind: "rejected" as const, reason: "invalid-command" });
  const eligible = evaluatePlanAuthorization(parsed.data.command);
  if (eligible.kind !== "eligible")
    return freeze({ kind: "rejected" as const, reason: "invalid-plan" });
  const command = parsed.data.command as {
    state: PlanState;
    operator: string;
    repository: string;
    head: string;
  };
  const active = command.state.history.at(-1);
  if (
    !active?.review ||
    !active.approval ||
    parsed.data.authority.actor !== command.operator
  )
    return freeze({ kind: "rejected" as const, reason: "invalid-authority" });
  const checked = await port.verify(
    freeze({
      state: structuredClone(command.state),
      expectedStateVersion: parsed.data.expectedStateVersion,
      planRef: eligible.planRef,
      repository: command.repository,
      head: command.head,
      authority: parsed.data.authority,
      reviewReceiptId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  return checked.kind === "verified"
    ? freeze({ kind: "authorized" as const, planRef: eligible.planRef })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" });
}
