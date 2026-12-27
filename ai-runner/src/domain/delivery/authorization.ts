import { z } from "zod";
import { usdAmount } from "../usage.js";
import { budgetStatus } from "./limits.js";
import { freeze, type DeepReadonly } from "../contracts.js";
import {
  deliveryLink,
  validateDeliveryChain,
  type IntegrationLookup,
} from "./links.js";
export { deliveryLink, validateDeliveryChain, type IntegrationLookup };
import type { PlanState } from "../plans/lifecycle.js";
import {
  approvedPlanSnapshot,
  planSnapshot,
  type PlanApprovalLookup,
} from "./approval.js";
import {
  workerEffect,
  selectedWork,
  readSchedule,
  type Schedule,
  type ScheduleLookup,
} from "./schedule.js";
export { workerEffect };
import {
  inspectStep,
  type StepLookup,
  type PriorAttempt,
  type StepSnapshot,
} from "./steps.js";

const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  phase: z.enum(["implementing", "fixing"]),
  observedHead: gitObject,
  links: z.array(deliveryLink),
  started: z.number().int().nonnegative().safe(),
  spentUsd: usdAmount.nullable(),
  attemptId: id,
  stepGeneration: z.number().int().positive().safe(),
  previousAttemptId: id.nullable(),
  cardId: id,
  uncertain: z.boolean(),
  baseline: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("unresolved") }),
    z.strictObject({
      kind: z.literal("approved-baseline"),
      approvalId: id,
      completedCards: z.array(id),
    }),
  ]),
  workerEffects: z.array(workerEffect),
  blockedCards: z.array(id),
  activeCards: z.array(id),
});
type Link = z.infer<typeof deliveryLink>;
type DeliveryHeadRequest = Readonly<{
  planRef: string;
  expectedVersion: number;
  observedHead: string;
}>;

type JvmTaskHead = Readonly<{
  runId: string;
  planRef: string;
  version: number;
  repository: string;
  ref: string;
  head: string;
  clean: boolean;
}>;

export interface JvmTaskHeadLookup {
  /** Independently observe the owned task checkout and the current run version. */
  jvmTaskHead?(runId: string, planRef: string): JvmTaskHead | null;
}

export function matchesJvmTaskHead(
  port: JvmTaskHeadLookup,
  runId: string,
  request: DeliveryHeadRequest,
  target: Readonly<{ repository: string; branch: string }>,
): boolean {
  const task = port.jvmTaskHead?.(runId, request.planRef);
  return (
    !!task &&
    task.runId === runId &&
    task.planRef === request.planRef &&
    task.version === request.expectedVersion &&
    task.repository === target.repository &&
    task.ref === target.branch &&
    task.head === request.observedHead &&
    task.clean === true
  );
}
export type DeliveryReservationIntent = DeepReadonly<{
  state: PlanState;
  role: "implementer";
  expectedVersion: number;
  phase: "implementing" | "fixing";
  authority: { actor: string; proofId: string };
  planReviewId: string;
  approvalProofId: string;
  observedHead: string;
  links: Link[];
  started: number;
  spentUsd: string | null;
  baseline: z.infer<typeof command>["baseline"];
  attemptId: string;
  step: StepSnapshot;
  priorAttempt: PriorAttempt | null;
  schedule: Schedule;
  cardId: string;
  blockedCards: string[];
  activeCards: string[];
  workerEffects: {
    cardId: string;
    status:
      "reserved" | "running" | "blocked-and-verified-stopped" | "uncertain";
  }[];
}>;
/** Compare the complete state, chain and count with durable facts, authenticate the actor,
 * and check plan review, approval, each check, F7a passing review receipt, exact
 * run/card assignment and commit tree provenance in the same transaction as the
 * unique reservation. Compare the budget guard to trusted run accounting; external
 * usage imports cannot supply authorization. Confirm the baseline has no prior effects or that its explicit
 * owner approval covers exactly the prior effects and current plan. Compare worker effects with durable reservations and independently
 * observed process exit; unknown or running effects cannot start another worker.
 * Revalidate the observed Git head before launch.
 * For JVM, compare the verified approval at the expected version and revalidate the
 * clean task HEAD and historical Git proofs in the guarded write. */
export interface DeliveryReservationPort
  extends
    IntegrationLookup,
    ScheduleLookup,
    StepLookup,
    PlanApprovalLookup,
    JvmTaskHeadLookup {
  apply(
    intent: DeliveryReservationIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function reserveAuthorized(
  raw: unknown,
  port: DeliveryReservationPort,
) {
  const input = validateReservationInput(raw, port);
  if (input.kind !== "valid") return input;
  const { c, state, active } = input;
  const step = inspectStep(port, {
    runId: state.runId,
    planRef: c.planRef,
    role: "implementer",
    scope: "card",
    cardId: c.cardId,
    attemptId: c.attemptId,
    generation: c.stepGeneration,
    previousAttemptId: c.previousAttemptId,
  });
  if (step.kind !== "eligible") return freeze(step);
  const budget = budgetStatus(c.spentUsd, active.profile.limits.budgetUsd);
  if (budget !== "available")
    return freeze({
      kind: "paused" as const,
      reason:
        budget === "unknown"
          ? ("budget-unknown" as const)
          : ("budget-exhausted" as const),
    });
  const selected = validateReservationSchedule(input, port);
  if (selected.kind === "rejected") return selected;
  const { schedule } = selected;

  const result = await port.apply(
    freeze({
      state: structuredClone(state),
      role: "implementer" as const,
      expectedVersion: c.expectedVersion,
      phase: c.phase,
      authority: c.authority,
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
      observedHead: c.observedHead,
      links: c.links,
      started: c.started,
      spentUsd: c.spentUsd,
      baseline: c.baseline,
      attemptId: c.attemptId,
      step: step.step,
      priorAttempt: step.priorAttempt,
      schedule,
      cardId: c.cardId,
      blockedCards: c.blockedCards,
      activeCards: c.activeCards,
      workerEffects: c.workerEffects,
    }),
  );
  return result.kind === "recorded"
    ? freeze({
        kind: "reserved" as const,
        planRef: c.planRef,
        attemptId: c.attemptId,
        evidenceIds: c.links.map((link) => link.id),
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}

function validateReservationInput(raw: unknown, port: PlanApprovalLookup) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, port);
  if (
    !plan ||
    c.uncertain ||
    c.workerEffects.some(
      (effect) => effect.status !== "blocked-and-verified-stopped",
    ) ||
    c.started >= plan.active.profile.limits.sessions ||
    !plan.active.plan.cards.some((card) => card.id === c.cardId)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  if (c.baseline.kind === "unresolved")
    return freeze({ kind: "paused" as const });
  if (
    (plan.state.revision === 1 && c.baseline.kind !== "none") ||
    (c.baseline.kind === "approved-baseline" &&
      new Set(c.baseline.completedCards).size !==
        c.baseline.completedCards.length)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const baselineCards =
    c.baseline.kind === "approved-baseline" ? c.baseline.completedCards : [];
  return { kind: "valid" as const, c, ...plan, baselineCards };
}

type ReservationInput = Extract<
  ReturnType<typeof validateReservationInput>,
  { kind: "valid" }
>;

function validateReservationSchedule(
  { c, state, active, baselineCards }: ReservationInput,
  port: IntegrationLookup & ScheduleLookup & JvmTaskHeadLookup,
) {
  const chain = validateDeliveryChain(
    active,
    state.runId,
    c.planRef,
    c.links,
    port,
  );
  if (
    !chain ||
    (active.profile.version === 2 &&
      !matchesJvmTaskHead(port, state.runId, c, active.profile.target))
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const { head, cards } = chain;
  const schedule = readSchedule(port, state.runId, c, active.plan.cards, cards);
  if (
    !schedule ||
    chain.attempts.includes(c.attemptId) ||
    head !== c.observedHead ||
    JSON.stringify(schedule.blockedCards) !== JSON.stringify(c.blockedCards) ||
    new Set(c.activeCards).size !== c.activeCards.length ||
    c.activeCards.length !== schedule.workerEffects.length ||
    c.activeCards.some(
      (id) => !schedule.workerEffects.some((effect) => effect.cardId === id),
    ) ||
    !selectedWork(
      schedule,
      active.plan.cards,
      cards,
      c.cardId,
      false,
      baselineCards,
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, schedule };
}
