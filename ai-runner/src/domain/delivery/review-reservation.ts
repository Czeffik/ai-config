import {
  readSubject,
  sameCheckedSubject,
  type Subject,
  type SubjectLookup,
} from "./subject.js";
import {
  readWorker,
  readCompletion,
  type CompletionLookup,
  type WorkerReservation,
} from "./worker.js";
import {
  readSchedule,
  checkedSubject,
  type Schedule,
  type ScheduleLookup,
} from "./schedule.js";
import { z } from "zod";
import { usdAmount } from "../usage.js";
import { budgetStatus } from "./limits.js";
import {
  readContributors,
  includesAuthors,
  type ContributorLookup,
  type Contributor,
} from "./contributors.js";
import {
  inspectStep,
  type StepLookup,
  type PriorAttempt,
  type StepSnapshot,
} from "./steps.js";
import { checkRecipeId, freeze, type DeepReadonly } from "../contracts.js";
import {
  checkAttemptsByRecipe,
  checksEvidenceComplete,
  machineReceipt,
} from "../evidence.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
import {
  deliveryLink,
  type IntegrationLookup,
  validateDeliveryChain,
  workerEffect,
} from "./authorization.js";
const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  phase: z.literal("checked"),
  observedHead: gitObject,
  links: z.array(deliveryLink),
  scope: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("card"), cardId: id }),
    z.strictObject({ kind: z.literal("stage") }),
  ]),
  candidate: gitObject,
  candidateRef: id,
  observedRef: id,
  observedTree: gitObject,
  checkBindings: z.array(
    z.strictObject({ recipeId: checkRecipeId, receiptId: id }),
  ),
  checkReceipts: z.array(machineReceipt),
  attempts: checkAttemptsByRecipe,
  worker: id,
  workerAttemptId: id.nullable(),
  reviewer: id,
  assignmentId: id,
  attemptId: id,
  stepGeneration: z.number().int().positive().safe(),
  previousAttemptId: id.nullable(),
  eventId: id,
  workerExited: z.boolean(),
  workerEffects: z.array(workerEffect),
  started: z.number().int().nonnegative().safe(),
  spentUsd: usdAmount.nullable(),
  uncertain: z.boolean(),
});
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type Input = z.infer<typeof command>;
export type ReviewReservationIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: State;
    subject: Subject;
    planReviewId: string;
    approvalProofId: string;
    role: "reviewer";
    step: StepSnapshot;
    priorAttempt: PriorAttempt | null;
    schedule: Schedule;
    contributors: Contributor[];
    reservation: WorkerReservation | null;
  }
>;
/** CAS the full plan, chain, count, exact candidate and check provenance; verify the
 * worker exit, budget, exact independently observed ref/tree and independent fresh role/thread assignment under the approved
 * profile; external usage imports cannot supply authorization.
 * Atomically reserve the unique reviewer attempt and event before any start. */
export interface ReviewReservationPort
  extends
    IntegrationLookup,
    ScheduleLookup,
    StepLookup,
    CompletionLookup,
    SubjectLookup,
    ContributorLookup {
  apply(
    intent: ReviewReservationIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export function decideReview(
  raw: unknown,
  port: Omit<ReviewReservationPort, "apply">,
) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const state = c.state as State;
  if (!state || typeof state !== "object" || !Array.isArray(state.history))
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const active = state.history.at(-1);
  if (
    !active ||
    evaluatePlanAuthorization({
      state,
      digest: c.digest,
      planRef: c.planRef,
      operator: c.operator,
      repository: state.repository,
      head: active.head,
    }).kind !== "eligible" ||
    !active.review ||
    !active.approval ||
    c.authority.actor !== c.operator ||
    c.uncertain ||
    !c.workerExited ||
    c.workerEffects.some(
      (effect) => effect.status !== "blocked-and-verified-stopped",
    ) ||
    new Set(c.workerEffects.map((effect) => effect.cardId)).size !==
      c.workerEffects.length ||
    c.workerEffects.some(
      (effect) =>
        !active.plan.cards.some(
          (card: { id: string }) => card.id === effect.cardId,
        ),
    ) ||
    c.worker === c.reviewer ||
    c.started >= active.profile.limits.sessions
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const step = inspectStep(port, {
    runId: state.runId,
    planRef: c.planRef,
    role: "reviewer",
    scope: c.scope.kind,
    cardId: c.scope.kind === "card" ? c.scope.cardId : null,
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
  const chain = validateDeliveryChain(
    active,
    state.runId,
    c.planRef,
    c.links,
    port,
  );
  if (
    !chain ||
    chain.head !== c.observedHead ||
    c.candidateRef !== c.observedRef ||
    c.candidate !== c.observedTree
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  if (c.scope.kind === "stage" && c.workerEffects.length)
    return freeze({ kind: "paused" as const, reason: "blocked-work" as const });
  const schedule = readSchedule(
    port,
    state.runId,
    c,
    active.plan.cards,
    chain.cards,
  );
  if (
    !schedule ||
    !checkedSubject(
      schedule,
      active.plan.cards,
      chain.cards,
      c.scope.kind === "card" ? c.scope.cardId : null,
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const scope =
    c.scope.kind === "stage"
      ? { scope: "stage" as const }
      : { scope: "card" as const, cardId: c.scope.cardId };
  const contributors = readContributors(
    port,
    state.runId,
    c.planRef,
    active.plan.cards.map((card: { id: string }) => card.id),
  );
  const cardId = c.scope.kind === "card" ? c.scope.cardId : null;
  if (
    !contributors ||
    contributors.some(
      (entry) =>
        (cardId === null || entry.cardId === cardId) &&
        entry.actor === c.reviewer,
    ) ||
    !includesAuthors(contributors, chain.authors)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "reviewer-not-independent" as const,
    });
  let reservation: WorkerReservation | null = null;
  if (c.scope.kind === "stage") {
    if (c.workerAttemptId !== null)
      return freeze({
        kind: "rejected" as const,
        reason: "invalid-state" as const,
      });
    if (
      chain.cards.length !== active.plan.cards.length ||
      c.observedRef !== active.profile.target.branch ||
      c.links.at(-1)?.candidate !== c.observedTree
    )
      return freeze({
        kind: "rejected" as const,
        reason: "invalid-state" as const,
      });
  } else {
    if (!c.workerAttemptId)
      return freeze({
        kind: "rejected" as const,
        reason: "unverified-worker-result" as const,
      });
    reservation = readWorker(port, {
      runId: state.runId,
      planRef: c.planRef,
      cardId: c.scope.cardId,
      attemptId: c.workerAttemptId,
      head: chain.head,
      status: "registered",
    });
    const completion = reservation && readCompletion(port, reservation);
    if (
      !reservation ||
      !completion ||
      completion.candidate !== c.candidate ||
      completion.ref !== c.candidateRef ||
      completion.worker !== c.worker ||
      !contributors.some(
        (entry) =>
          entry.cardId === cardId &&
          entry.actor === c.worker &&
          entry.attemptId === c.workerAttemptId &&
          entry.role === reservation?.step,
      )
    )
      return freeze({
        kind: "rejected" as const,
        reason: "unverified-worker-result" as const,
      });
  }
  const subject = readSubject(port, state.runId, c.planRef, c.phase);
  const correctionAttemptId =
    reservation?.step === "correction" ? reservation.attemptId : null;
  if (
    !subject ||
    subject.reviewAttemptId !== null ||
    (cardId !== null &&
      schedule.corrections.includes(cardId) !==
        (correctionAttemptId !== null)) ||
    !sameCheckedSubject(subject, {
      cardId,
      head: chain.head,
      candidate: c.candidate,
      ref: c.candidateRef,
      worker: c.worker,
      workerAttemptId: c.workerAttemptId,
      workerGeneration: reservation?.generation ?? null,
      correctionAttemptId,
      checkReceipts: c.checkReceipts,
    })
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-subject" as const,
    });
  const attempts = [
    c.attemptId,
    ...c.checkReceipts.map((check) => check.attemptId),
  ];
  if (
    new Set(attempts).size !== attempts.length ||
    attempts.some(
      (id) =>
        chain.attempts.includes(id) ||
        contributors.some((author) => author.attemptId === id),
    ) ||
    c.checkReceipts.some((check) => chain.receipts.includes(check.id)) ||
    !checksEvidenceComplete(
      active.profile,
      scope,
      c.checkBindings,
      c.checkReceipts,
      {
        runId: state.runId,
        planRef: c.planRef,
        candidate: c.candidate,
        attempts: c.attempts,
      },
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const { digest: _digest, ...rest } = c;
  const authorized: ReviewReservationIntent = freeze({
    ...rest,
    state: structuredClone(state),
    planReviewId: active.review.receiptId,
    approvalProofId: active.approval.proofId,
    role: "reviewer" as const,
    step: step.step,
    priorAttempt: step.priorAttempt,
    subject,
    schedule,
    contributors,
    reservation,
  });
  return freeze({ kind: "eligible" as const, intent: authorized });
}

export async function reserveReview(raw: unknown, port: ReviewReservationPort) {
  const decision = decideReview(raw, port);
  if (decision.kind !== "eligible") return decision;
  const c = decision.intent;
  const result = await port.apply(c);
  return result.kind === "recorded"
    ? freeze({
        kind: "reserved" as const,
        planRef: c.planRef,
        attemptId: c.attemptId,
        evidenceIds: c.checkBindings.map((binding) => binding.receiptId),
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}
