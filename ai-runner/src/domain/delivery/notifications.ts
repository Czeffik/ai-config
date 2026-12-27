import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import type { PlanState } from "../plans/lifecycle.js";
import { isApprovedPlan, planSnapshot } from "./approval.js";
const id = z.string().refine((value) => value.trim().length > 0);
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  question: z.strictObject({
    id,
    generation: z.number().int().positive().safe(),
    text: id,
    open: z.boolean(),
  }),
  generation: z.number().int().positive().safe(),
  attemptId: id,
  eventId: id,
  drainId: id,
  priorDrains: z.array(id),
  attempts: z.array(
    z.strictObject({
      id,
      result: z.enum(["failed", "delivered", "uncertain"]),
    }),
  ),
});
const fakeReceipt = z.strictObject({
  kind: z.literal("fake-receipt"),
  runId: id,
  planRef: id,
  question: command.shape.question,
  attemptId: id,
});
type Input = z.infer<typeof command>;
export type NotificationIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: PlanState;
    action: "reserve" | "finish";
    priorDelivery: z.infer<typeof fakeReceipt> | null;
    result: "failed" | "delivered" | null;
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS the full plan, stored question/generation, notification attempts and drain,
 * authenticate owner, and store the event. Finish requires the exact reserved attempt.
 * This is a fake receiver only; no notification result can answer a question. */
export interface NotificationPort {
  /** Independently read the deduplicating fake receiver's unique generation row.
   * Only null proves absence. Missing or unavailable evidence is unknown.
   * CAS absence or the exact row before reuse. No external provider is eligible. */
  fakeDelivery?(runId: string, questionId: string, generation: number): unknown;
  notification?(runId: string, questionId: string, generation: number): unknown;
  apply(
    intent: NotificationIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
async function applyNotification(
  raw: unknown,
  port: NotificationPort,
  action: "reserve" | "finish",
) {
  const input = validateNotificationInput(raw, action);
  if (input.kind === "rejected") return input;
  const { c, state, active } = input;
  if (!matchesNotification(c, state, port))
    return freeze({
      kind: "rejected" as const,
      reason: "stale-notification" as const,
    });
  if (
    action === "finish" &&
    !c.attempts.some(
      (attempt, index) =>
        attempt.id === c.attemptId &&
        attempt.result === "uncertain" &&
        c.priorDrains[index] === c.drainId,
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "missing-reservation" as const,
    });
  const prior = validatePriorDelivery(c, state, port);
  if (prior.kind === "paused") return prior;
  const { priorDelivery, delivered } = prior;
  if (action === "reserve") {
    if (delivered)
      return freeze({
        kind: "delivered" as const,
        notice: "fake-only" as const,
      });
    if (
      c.priorDrains.includes(c.drainId) ||
      c.attempts.some((attempt) => attempt.id === c.attemptId) ||
      c.attempts.length >= active.profile.limits.notificationAttempts
    )
      return freeze({
        kind: "rejected" as const,
        reason: "invalid-state" as const,
      });
  }
  const { digest: _digest, ...rest } = c;
  const result =
    "result" in c && (c.result === "failed" || c.result === "delivered")
      ? c.result
      : null;
  if (!priorDelivery && result === "delivered")
    return freeze({ kind: "paused" as const, reason: "uncertain" as const });
  if (priorDelivery && result === "failed")
    return freeze({
      kind: "rejected" as const,
      reason: "already-delivered" as const,
    });
  const stored = await port.apply(
    freeze({
      ...rest,
      state: structuredClone(state),
      action,
      priorDelivery,
      result,
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  return stored.kind === "recorded"
    ? freeze({
        kind:
          action === "reserve" ? ("reserved" as const) : ("recorded" as const),
        notice: "fake-only" as const,
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}
export function reserveFakeNotification(raw: unknown, port: NotificationPort) {
  return applyNotification(raw, port, "reserve");
}
export function finishFakeNotification(raw: unknown, port: NotificationPort) {
  return applyNotification(raw, port, "finish");
}

function validateNotificationInput(raw: unknown, action: "reserve" | "finish") {
  const parsed = (
    action === "reserve"
      ? command
      : command.extend({ result: z.enum(["failed", "delivered"]) })
  ).safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = planSnapshot(c.state);
  if (
    !isApprovedPlan(plan, c) ||
    !c.question.open ||
    c.question.generation !== c.generation ||
    c.priorDrains.length !== c.attempts.length ||
    c.attempts.length > plan.active.profile.limits.notificationAttempts ||
    new Set(c.priorDrains).size !== c.priorDrains.length ||
    new Set(c.attempts.map((attempt) => attempt.id)).size !== c.attempts.length
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, c, ...plan };
}

function matchesNotification(
  c: Input,
  state: PlanState,
  port: NotificationPort,
) {
  const snapshot = z
    .strictObject({
      question: command.shape.question,
      attempts: command.shape.attempts,
      priorDrains: command.shape.priorDrains,
    })
    .safeParse(port.notification?.(state.runId, c.question.id, c.generation));
  return (
    snapshot.success &&
    JSON.stringify(snapshot.data.question) === JSON.stringify(c.question) &&
    JSON.stringify(snapshot.data.attempts) === JSON.stringify(c.attempts) &&
    JSON.stringify(snapshot.data.priorDrains) === JSON.stringify(c.priorDrains)
  );
}

function validatePriorDelivery(
  c: Input,
  state: PlanState,
  port: NotificationPort,
) {
  const observed = fakeReceipt
    .nullable()
    .safeParse(port.fakeDelivery?.(state.runId, c.question.id, c.generation));
  if (!observed.success)
    return freeze({ kind: "paused" as const, reason: "uncertain" as const });
  const priorDelivery = observed.data;
  if (
    priorDelivery &&
    (priorDelivery.runId !== state.runId ||
      priorDelivery.planRef !== c.planRef ||
      JSON.stringify(priorDelivery.question) !== JSON.stringify(c.question) ||
      !c.attempts.some(
        (attempt) =>
          attempt.id === priorDelivery.attemptId && attempt.result !== "failed",
      ))
  )
    return freeze({ kind: "paused" as const, reason: "uncertain" as const });
  const delivered = c.attempts.some(
    (attempt) => attempt.result === "delivered",
  );
  if (delivered && !priorDelivery)
    return freeze({ kind: "paused" as const, reason: "uncertain" as const });
  return { kind: "valid" as const, priorDelivery, delivered };
}
