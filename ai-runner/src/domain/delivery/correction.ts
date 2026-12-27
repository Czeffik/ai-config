import { independentExtension } from "./links.js";
import {
  completeObligations,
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
import {
  jvmBuildContext,
  machineReceipt,
  receiptMatchesCheck,
  sameJvmBuildContext,
  verifyJvmBuildContext,
  type JvmBuildContext,
  type JvmBuildFacts,
  type MachineReceipt,
} from "../evidence.js";
import { reviewEvidence, type ReviewEvidence } from "../operations.js";
import type { PlanState } from "../plans/lifecycle.js";
import {
  approvedPlanSnapshot,
  planSnapshot,
  type PlanApprovalLookup,
} from "./approval.js";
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
const jvmStatus = z.strictObject({
  stateVersion: command.shape.expectedVersion,
  completed: command.shape.completed,
  started: command.shape.started,
  spentUsd: command.shape.spentUsd,
  ownerHold: z.enum(["disputed", "requirement-change"]).nullable(),
});
export type JvmCorrectionStatus = z.infer<typeof jvmStatus>;
export type JvmCorrectionQuery = Readonly<{
  owner: Readonly<{ runId: string; repository: string; planRef: string }>;
  cardId: string;
  authority: Input["authority"];
  trigger: Readonly<{ kind: "review" | "check"; attemptId: string }>;
}>;
export type JvmCorrectionObservation = Readonly<{
  status: JvmCorrectionStatus;
  evidence: MachineReceipt | ReviewEvidence;
  currentCheckReceiptIds: readonly string[];
  sealedBuild: JvmBuildContext;
  git: JvmBuildFacts;
}>;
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
    jvmCorrection?: {
      status: JvmCorrectionStatus;
      build: JvmBuildContext;
      currentCheckReceiptIds: string[];
    };
  }
>;
/** CAS the full plan, chain, count, worker exit, assignment and reviewed submission;
 * verify the recorded F7a outcome or failing trusted check against the independently
 * owned attempt, identity, budget and bindings;
 * external usage imports cannot supply authorization. For JVM, compare the
 * verified approval and expected version, the current independent evidence and
 * status, reobserve Git against the build seal, and confirm the recheck ID is
 * unused under the guard. Then persist the correction reservation and event. */
export interface AuthorizedCorrectionPort
  extends
    IntegrationLookup,
    ScheduleLookup,
    StepLookup,
    CorrectionLookup,
    PlanApprovalLookup {
  /** All reserved correction attempts, including failed and stopped workers. */
  correctionStarts?(runId: string, planRef: string, cardId: string): unknown;
  checkAttempt?(id: string): unknown;
  /** Sole outstanding failure for this card, independent of any proposed receipt.
   * CAS it with the current chain and schedule. Its old tree is context only. */
  currentCorrection?(runId: string, planRef: string, cardId: string): unknown;
  /** Independently verify the current actor, source settlement, check receipt IDs
   * and versioned limits for the card. Git facts must come from live custody. */
  currentJvmCorrection?(
    query: JvmCorrectionQuery,
  ): JvmCorrectionObservation | null;
  apply(
    intent: AuthorizedCorrectionIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function requestAuthorizedCorrection(
  raw: unknown,
  port: AuthorizedCorrectionPort,
) {
  const input = validateCorrectionInput(raw, port);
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

  const jvm =
    active.profile.version === 2 ? validateJvmCorrection(input, port) : null;
  if (active.profile.version === 2 && !jvm) return invalidState();
  if (jvm?.status.ownerHold)
    return freeze({
      kind: "paused" as const,
      reason: "review-decision-required" as const,
    });
  const trigger = validateCorrectionTrigger(input, port, jvm?.build);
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
  const stored = validateCurrentCorrection(
    input,
    chain,
    trigger,
    port,
    jvm?.build,
  );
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
  const { recheckId } = c;
  if (
    (requiredFindings.length === 0) !== (recheckId === null) ||
    (jvm &&
      recheckId !== null &&
      (recheckId === trigger.id ||
        jvm.currentCheckReceiptIds.includes(recheckId) ||
        chain.receipts.includes(recheckId) ||
        history.some(
          (item) =>
            item.recheckId === recheckId || item.sourceReceiptId === recheckId,
        )))
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-recheck" as const,
    });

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
      ...(jvm ? { jvmCorrection: jvm } : {}),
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

function validateCorrectionInput(raw: unknown, port: PlanApprovalLookup) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, port);
  if (!plan) return invalidState();
  return { kind: "valid" as const, c, ...plan };
}

type CorrectionInput = Extract<
  ReturnType<typeof validateCorrectionInput>,
  { kind: "valid" }
>;
type Chain = NonNullable<ReturnType<typeof validateDeliveryChain>>;
type Trigger = z.infer<typeof source>["evidence"];

const parseJvmStatus = jvmStatus.safeParse;
const parseJvmBuild = jvmBuildContext.safeParse;
const parseCorrectionEvidence = source.shape.evidence.safeParse;
const parseCheckReceiptIds = z.array(id).safeParse;
function validateJvmCorrection(
  { c, state }: CorrectionInput,
  port: AuthorizedCorrectionPort,
) {
  const proposed = c.review ?? c.failedCheck;
  if (!proposed) return null;
  const observation = port.currentJvmCorrection?.({
    owner: {
      runId: state.runId,
      repository: state.repository,
      planRef: c.planRef,
    },
    cardId: c.cardId,
    authority: c.authority,
    trigger: {
      kind: c.review ? "review" : "check",
      attemptId: proposed.attemptId,
    },
  });
  if (!observation) return null;
  const { git } = observation;
  const status = parseJvmStatus(observation.status);
  const seal = parseJvmBuild(observation.sealedBuild);
  const evidence = parseCorrectionEvidence(observation.evidence);
  const checkReceiptIds = parseCheckReceiptIds(
    observation.currentCheckReceiptIds,
  );
  if (
    !status.success ||
    !seal.success ||
    !evidence.success ||
    !checkReceiptIds.success ||
    (c.review && !checkReceiptIds.data.length)
  )
    return null;
  const sealedBuild = seal.data;
  const build = verifyJvmBuildContext(
    {
      runId: state.runId,
      planRef: c.planRef,
      phase: "ordinary-card",
      head: c.observedHead,
      tree: c.candidate,
      sourceId: sealedBuild.sourceId,
      generation: sealedBuild.generation,
    },
    git,
  );
  return status.data.stateVersion === c.expectedVersion &&
    status.data.started === c.started &&
    status.data.completed === c.completed &&
    status.data.spentUsd === c.spentUsd &&
    !!build &&
    build.generation <= c.expectedVersion &&
    sameJvmBuildContext(sealedBuild, build) &&
    JSON.stringify(evidence.data) === JSON.stringify(proposed)
    ? {
        build,
        status: status.data,
        currentCheckReceiptIds: checkReceiptIds.data,
      }
    : null;
}

function validateCorrectionTrigger(
  { c, state, active }: CorrectionInput,
  port: AuthorizedCorrectionPort,
  jvmBuild?: JvmBuildContext,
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
      jvmBuild,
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
  jvmBuild?: JvmBuildContext,
) {
  const stored = source.safeParse(
    port.currentCorrection?.(state.runId, c.planRef, c.cardId),
  );
  if (
    !stored.success ||
    stored.data.runId !== state.runId ||
    stored.data.cardId !== c.cardId ||
    (jvmBuild && stored.data.head !== jvmBuild.head) ||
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
  if (
    !history ||
    (active.profile.version === 2 &&
      history.some(
        (item, index) => !completeObligations(history.slice(0, index), item),
      ))
  )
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
