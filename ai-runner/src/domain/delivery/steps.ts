import { z } from "zod";
const id = z.string().refine((value) => value.trim().length > 0);
const step = z.strictObject({
  runId: id,
  planRef: id,
  role: z.enum(["implementer", "reviewer", "correction"]),
  scope: z.enum(["card", "stage"]),
  cardId: id.nullable(),
  generation: z.number().int().positive().safe(),
  status: z.enum(["eligible", "reserved", "running", "completed", "uncertain"]),
  previousAttemptId: id.nullable(),
  retryAuthorized: z.boolean(),
});
export type StepSnapshot = z.infer<typeof step>;
const priorAttempt = step
  .pick({
    runId: true,
    planRef: true,
    role: true,
    scope: true,
    cardId: true,
    generation: true,
  })
  .extend({ attemptId: id, status: z.enum(["completed", "verified-stopped"]) });
export type PriorAttempt = z.infer<typeof priorAttempt>;
export interface StepLookup {
  priorAttempt?(attemptId: string): unknown;
  step?(
    runId: string,
    planRef: string,
    role: "implementer" | "reviewer" | "correction",
    scope: "card" | "stage",
    cardId: string | null,
  ): unknown;
}
/** One trusted logical step may have one live attempt; retries require explicit eligibility. */
export function inspectStep(
  port: StepLookup,
  expected: Readonly<{
    runId: string;
    planRef: string;
    role: "implementer" | "reviewer" | "correction";
    scope: "card" | "stage";
    cardId: string | null;
    attemptId: string;
    generation: number;
    previousAttemptId: string | null;
  }>,
) {
  const parsed = step.safeParse(
    port.step?.(
      expected.runId,
      expected.planRef,
      expected.role,
      expected.scope,
      expected.cardId,
    ),
  );
  if (!parsed.success)
    return { kind: "rejected" as const, reason: "step-unavailable" as const };
  const s = parsed.data;
  if (
    s.runId !== expected.runId ||
    s.planRef !== expected.planRef ||
    s.role !== expected.role ||
    s.scope !== expected.scope ||
    s.cardId !== expected.cardId ||
    s.generation !== expected.generation ||
    s.previousAttemptId !== expected.previousAttemptId
  )
    return { kind: "rejected" as const, reason: "stale-step" as const };
  if (
    (s.generation === 1 &&
      (s.previousAttemptId !== null || s.retryAuthorized)) ||
    (s.generation > 1 &&
      (!s.previousAttemptId || s.previousAttemptId === expected.attemptId))
  )
    return { kind: "rejected" as const, reason: "invalid-generation" as const };
  if (
    s.status !== "eligible" ||
    (s.previousAttemptId !== null && !s.retryAuthorized)
  )
    return {
      kind: "paused" as const,
      reason:
        s.status === "uncertain"
          ? ("effect-uncertain" as const)
          : ("step-not-ready" as const),
    };
  if (!s.previousAttemptId)
    return { kind: "eligible" as const, step: s, priorAttempt: null };
  const prior = priorAttempt.safeParse(
    port.priorAttempt?.(s.previousAttemptId),
  );
  if (
    !prior.success ||
    prior.data.attemptId !== s.previousAttemptId ||
    prior.data.runId !== s.runId ||
    prior.data.planRef !== s.planRef ||
    prior.data.role !== s.role ||
    prior.data.scope !== s.scope ||
    prior.data.cardId !== s.cardId ||
    prior.data.generation !== s.generation - 1
  )
    return { kind: "rejected" as const, reason: "stale-predecessor" as const };
  return { kind: "eligible" as const, step: s, priorAttempt: prior.data };
}
