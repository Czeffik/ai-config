import { independentExtension } from "./links.js";
import {
  earlierCorrections,
  requiredIds,
  type CorrectionLookup,
  type CorrectionReservation,
} from "./correction-binding.js";
import {
  readSchedule,
  selectedWork,
  type Schedule,
  type ScheduleLookup,
} from "./schedule.js";
import { z } from "zod";
import { usdAmount } from "../usage.js";
import { budgetStatus } from "./limits.js";
import {
  inspectStep,
  type StepLookup,
  type PriorAttempt,
  type StepSnapshot,
} from "./steps.js";
import { checkRecipeId, freeze, type DeepReadonly } from "../contracts.js";
import { machineReceipt, receiptMatchesCheck } from "../evidence.js";
import { reviewEvidence } from "../operations.js";
import type { PlanState } from "../plans/lifecycle.js";
import { isApprovedPlan, planSnapshot } from "./approval.js";
import {
  deliveryLink,
  type IntegrationLookup,
  validateDeliveryChain,
  workerEffect,
} from "./authorization.js";
const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const source = z.strictObject({
  runId: id,
  cardId: id,
  head: gitObject,
  evidence: z.union([reviewEvidence, machineReceipt]),
});
const correctionStarts = z.strictObject({
  runId: id,
  planRef: id,
  cardId: id,
  attempts: z.array(id),
});
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  phase: z.literal("fixing"),
  observedHead: gitObject,
  links: z.array(deliveryLink),
  cardId: id,
  candidate: gitObject,
  review: reviewEvidence.nullable(),
  failedCheck: machineReceipt.nullable(),
  failedAttemptId: id.nullable(),
  recheckId: id.nullable(),
  completed: z.number().int().nonnegative().safe(),
  started: z.number().int().nonnegative().safe(),
  spentUsd: usdAmount.nullable(),
  workerEffects: z.array(workerEffect),
  attemptId: id,
  stepGeneration: z.number().int().positive().safe(),
  previousAttemptId: id.nullable(),
  eventId: id,
  uncertain: z.boolean(),
});
type Input = z.infer<typeof command>;
export type AuthorizedCorrectionIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: PlanState;
    role: "implementer";
    step: StepSnapshot;
    priorAttempt: PriorAttempt | null;
    schedule: Schedule;
    planReviewId: string;
    approvalProofId: string;
    requiredFindings: string[];
    sourceFindingIds: string[];
    trigger: z.infer<typeof source>;
    earlierCorrections: CorrectionReservation[];
    correctionStarts: z.infer<typeof correctionStarts>;
  }
>;
/** CAS the full plan, chain, count, worker exit, assignment and reviewed submission;
 * verify the recorded F7a outcome or failing trusted check against the independently
 * owned attempt, identity, budget and bindings;
 * external usage imports cannot supply authorization. Then
 * persist a unique correction reservation and event before launch. */
export interface AuthorizedCorrectionPort
  extends IntegrationLookup, ScheduleLookup, StepLookup, CorrectionLookup {
  /** All reserved correction attempts, including failed and stopped workers. */
  correctionStarts?(runId: string, planRef: string, cardId: string): unknown;
  checkAttempt?(id: string): unknown;
  /** Sole outstanding failure for this card, independent of any proposed receipt.
   * CAS it with the current chain and schedule. Its old tree is context only. */
  currentCorrection?(runId: string, planRef: string, cardId: string): unknown;
  apply(
    intent: AuthorizedCorrectionIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function requestAuthorizedCorrection(
  raw: unknown,
  port: AuthorizedCorrectionPort,
) {
  const input = validateCorrectionInput(raw);
  if (input.kind === "rejected") return input;
  const { c, state, active } = input;
  const chain = validateDeliveryChain(
    active,
    state.runId,
    c.planRef,
    c.links,
    port,
  );
  const card = active.plan.cards.find(
    (item: { id: string }) => item.id === c.cardId,
  );
  if (
    !chain ||
    !card ||
    chain.cards.includes(c.cardId) ||
    card.dependsOn.some((dep: string) => !chain.cards.includes(dep)) ||
    chain.head !== c.observedHead
  )
    return invalidState();

  const trigger = validateCorrectionTrigger(input, port);
  if (!trigger) return invalidState();
  const schedule = readSchedule(
    port,
    state.runId,
    c,
    active.plan.cards,
    chain.cards,
  );
  if (
    !schedule ||
    !selectedWork(schedule, active.plan.cards, chain.cards, c.cardId, true)
  )
    return invalidState();
  const stored = validateCurrentCorrection(input, chain, trigger, port);
  if (stored.kind === "rejected") return stored;
  const newFindings = (c.review?.findings ?? [])
    .filter((f) => f.severity !== "nice-to-have")
    .map((f) => f.id);
  if (c.review && !newFindings.length)
    return freeze({ kind: "advisory" as const });
  if (correctionUnavailable(input))
    return freeze({
      kind: "paused" as const,
      reason: "correction-unavailable" as const,
    });
  const obligations = validateCorrectionHistory(
    input,
    trigger,
    newFindings,
    port,
  );
  if (obligations.kind !== "valid") return obligations;
  const { history, starts, requiredFindings } = obligations;

  const budget = budgetStatus(c.spentUsd, active.profile.limits.budgetUsd);
  if (budget !== "available")
    return freeze({
      kind: "paused" as const,
      reason:
        budget === "unknown"
          ? ("budget-unknown" as const)
          : ("budget-exhausted" as const),
    });
  const step = inspectStep(port, {
    runId: state.runId,
    planRef: c.planRef,
    role: "correction",
    scope: "card",
    cardId: c.cardId,
    attemptId: c.attemptId,
    generation: c.stepGeneration,
    previousAttemptId: c.previousAttemptId,
  });
  if (step.kind !== "eligible") return freeze(step);
  const { digest: _digest, ...rest } = c;
  const result = await port.apply(
    freeze({
      ...rest,
      state: structuredClone(state),
      role: "implementer" as const,
      step: step.step,
      priorAttempt: step.priorAttempt,
      schedule,
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
      requiredFindings,
      sourceFindingIds: newFindings,
      trigger: stored.source,
      earlierCorrections: history,
      correctionStarts: starts,
    }),
  );
  return result.kind === "recorded"
    ? freeze({
        kind: "requested" as const,
        planRef: c.planRef,
        attemptId: c.attemptId,
        evidenceIds: [trigger.id],
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}
export { requestAuthorizedCorrection as requestCorrection };
export type CorrectionPort = AuthorizedCorrectionPort;

function validateCorrectionInput(raw: unknown) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = planSnapshot(c.state);
  if (!isApprovedPlan(plan, c)) return invalidState();
  return { kind: "valid" as const, c, ...plan };
}

type CorrectionInput = Extract<
  ReturnType<typeof validateCorrectionInput>,
  { kind: "valid" }
>;
type Chain = NonNullable<ReturnType<typeof validateDeliveryChain>>;
type Trigger = z.infer<typeof source>["evidence"];

function validateCorrectionTrigger(
  { c, state, active }: CorrectionInput,
  port: AuthorizedCorrectionPort,
) {
  const { review, failedCheck, failedAttemptId } = c;
  if (review) {
    if (
      failedCheck ||
      failedAttemptId !== null ||
      c.recheckId === null ||
      review.planRef !== c.planRef ||
      review.scope !== "card" ||
      review.candidate !== c.candidate ||
      new Set(review.findings.map((f) => f.id)).size !== review.findings.length
    )
      return null;
    return review;
  }
  if (!failedCheck || !failedAttemptId) return null;
  const attempt = z
    .strictObject({
      id,
      kind: z.literal("check-attempt"),
      runId: id,
      planRef: id,
      cardId: id,
      candidate: gitObject,
      recipeId: checkRecipeId,
    })
    .safeParse(port.checkAttempt?.(failedAttemptId));
  if (
    !attempt.success ||
    attempt.data.id !== failedAttemptId ||
    attempt.data.runId !== state.runId ||
    attempt.data.planRef !== c.planRef ||
    attempt.data.cardId !== c.cardId ||
    attempt.data.candidate !== c.candidate ||
    attempt.data.recipeId !== failedCheck.recipeId
  )
    return null;
  const check = active.profile.checks.find(
    (entry: { recipeId: string }) => entry.recipeId === failedCheck.recipeId,
  );
  if (
    !check ||
    failedCheck.passed ||
    failedCheck.scope !== "card" ||
    failedCheck.cardId !== c.cardId ||
    !receiptMatchesCheck(failedCheck, check, {
      runId: state.runId,
      planRef: c.planRef,
      attemptId: failedAttemptId,
      candidate: c.candidate,
      checkerDigest: active.profile.checker.digest,
      imageId: active.profile.checker.imageId,
    })
  )
    return null;

  return failedCheck;
}

function validateCurrentCorrection(
  { c, state, active }: CorrectionInput,
  chain: Chain,
  trigger: Trigger,
  port: AuthorizedCorrectionPort,
) {
  const stored = source.safeParse(
    port.currentCorrection?.(state.runId, c.planRef, c.cardId),
  );
  if (
    !stored.success ||
    stored.data.runId !== state.runId ||
    stored.data.cardId !== c.cardId ||
    !independentExtension(active, c.cardId, c.links, stored.data.head) ||
    JSON.stringify(stored.data.evidence) !== JSON.stringify(trigger) ||
    trigger.attemptId === c.attemptId ||
    chain.attempts.includes(c.attemptId) ||
    chain.attempts.includes(trigger.attemptId) ||
    chain.receipts.includes(trigger.id)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "unverified-trigger" as const,
    });
  return { kind: "valid" as const, source: stored.data };
}

function correctionUnavailable({ c, active }: CorrectionInput) {
  return (
    c.uncertain ||
    c.workerEffects.some(
      (effect) =>
        effect.status !== "blocked-and-verified-stopped" ||
        effect.cardId === c.cardId ||
        !active.plan.cards.some(
          (card: { id: string }) => card.id === effect.cardId,
        ),
    ) ||
    new Set(c.workerEffects.map((effect) => effect.cardId)).size !==
      c.workerEffects.length ||
    c.completed >= active.profile.limits.corrections ||
    c.started >= active.profile.limits.sessions
  );
}

function validateCorrectionHistory(
  { c, state, active }: CorrectionInput,
  trigger: Trigger,
  newFindings: string[],
  port: AuthorizedCorrectionPort,
) {
  const starts = correctionStarts.safeParse(
    port.correctionStarts?.(state.runId, c.planRef, c.cardId),
  );
  if (
    !starts.success ||
    starts.data.runId !== state.runId ||
    starts.data.planRef !== c.planRef ||
    starts.data.cardId !== c.cardId ||
    new Set(starts.data.attempts).size !== starts.data.attempts.length ||
    starts.data.attempts.includes(c.attemptId) ||
    starts.data.attempts.length !== c.stepGeneration - 1 ||
    (starts.data.attempts.at(-1) ?? null) !== c.previousAttemptId ||
    starts.data.attempts.length < c.completed
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-correction-count" as const,
    });
  if (starts.data.attempts.length >= active.profile.limits.corrections)
    return freeze({
      kind: "paused" as const,
      reason: "correction-unavailable" as const,
    });
  const history = earlierCorrections(port, starts.data, starts.data.attempts);
  if (!history)
    return freeze({
      kind: "rejected" as const,
      reason: "missing-correction-history" as const,
    });
  const requiredFindings = requiredIds(history, {
    sourceReceiptId: trigger.id,
    sourceFindingIds: newFindings,
  });
  if (!requiredFindings)
    return freeze({
      kind: "paused" as const,
      reason: "ambiguous-finding" as const,
    });
  if ((requiredFindings.length === 0) !== (c.recheckId === null))
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-recheck" as const,
    });
  return {
    kind: "valid" as const,
    starts: starts.data,
    history,
    requiredFindings,
  };
}

function invalidState() {
  return freeze({
    kind: "rejected" as const,
    reason: "invalid-state" as const,
  });
}
