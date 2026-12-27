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
  sameJvmBuildContext,
  type JvmBuildContext,
  type MachineReceipt,
} from "../evidence.js";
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
type Input = z.infer<typeof command>;
export type ReviewReservationIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: PlanState;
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
    ContributorLookup,
    PlanApprovalLookup {
  apply(
    intent: ReviewReservationIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export type JvmReviewCheckRequest = Pick<
  ReviewReservationIntent,
  "state" | "planRef" | "expectedVersion" | "authority"
> & { phase: Subject["phase"] };

/** Read verified current Git and check settlements from trusted custody for the
 * requested run. The build seal and receipts must come from the same observation. */
export type JvmReviewCheckReader = (
  request: JvmReviewCheckRequest,
) => Readonly<{
  version: number;
  ref: string;
  build: JvmBuildContext;
  receipts: readonly MachineReceipt[];
}> | null;

export function verifiedJvmReviewBuild(
  request: JvmReviewCheckRequest,
  subject: Subject,
  read: JvmReviewCheckReader | undefined,
) {
  const { state, planRef, expectedVersion, authority, phase } = request;
  const evidence = read?.({
    state,
    planRef,
    expectedVersion,
    authority,
    phase,
  });
  if (
    !evidence ||
    evidence.version !== expectedVersion ||
    evidence.ref !== subject.ref ||
    !sameJvmBuildContext(evidence.build, subject.jvmBuild)
  )
    return null;
  const receipts = new Map(
    evidence.receipts.map((receipt) => [receipt.id, receipt]),
  );
  return receipts.size === evidence.receipts.length &&
    receipts.size === subject.checkReceipts.length &&
    subject.checkReceipts.every(
      (receipt) =>
        JSON.stringify(receipts.get(receipt.id)) === JSON.stringify(receipt),
    )
    ? evidence.build
    : null;
}

export function decideReview(
  raw: unknown,
  port: Omit<ReviewReservationPort, "apply">,
  readJvmReviewChecks?: JvmReviewCheckReader,
) {
  const input = validateReviewInput(raw, port);
  if (input.kind === "rejected") return input;
  const { c, state, active, cardId } = input;
  const step = inspectStep(port, {
    runId: state.runId,
    planRef: c.planRef,
    role: "reviewer",
    scope: c.scope.kind,
    cardId,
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
    return invalidState();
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
    !checkedSubject(schedule, active.plan.cards, chain.cards, cardId)
  )
    return invalidState();
  const independent = validateReviewerIndependence(input, chain, port);
  if (independent.kind === "rejected") return independent;
  const { contributors } = independent;
  const target = validateReviewTarget(input, chain, contributors, port);
  if (target.kind === "rejected") return target;
  const { reservation } = target;
  const checked = validateCheckedSubject(
    input,
    chain,
    schedule,
    reservation,
    port,
    readJvmReviewChecks,
  );
  if (checked.kind === "rejected") return checked;
  const { subject } = checked;
  if (!validateReviewChecks(input, chain, contributors, checked.jvmBuild))
    return invalidState();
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

export async function reserveReview(
  raw: unknown,
  port: ReviewReservationPort,
  readJvmReviewChecks?: JvmReviewCheckReader,
) {
  const decision = decideReview(raw, port, readJvmReviewChecks);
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

function validateReviewInput(raw: unknown, port: PlanApprovalLookup) {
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
    !c.workerExited ||
    c.workerEffects.some(
      (effect) => effect.status !== "blocked-and-verified-stopped",
    ) ||
    new Set(c.workerEffects.map((effect) => effect.cardId)).size !==
      c.workerEffects.length ||
    c.workerEffects.some(
      (effect) =>
        !plan.active.plan.cards.some((card) => card.id === effect.cardId),
    ) ||
    c.worker === c.reviewer ||
    c.started >= plan.active.profile.limits.sessions
  )
    return invalidState();
  return {
    kind: "valid" as const,
    c,
    ...plan,
    cardId: c.scope.kind === "card" ? c.scope.cardId : null,
  };
}

type ReviewInput = Extract<
  ReturnType<typeof validateReviewInput>,
  { kind: "valid" }
>;
type Chain = NonNullable<ReturnType<typeof validateDeliveryChain>>;

function validateReviewerIndependence(
  { c, state, active, cardId }: ReviewInput,
  chain: Chain,
  port: ContributorLookup,
) {
  const contributors = readContributors(
    port,
    state.runId,
    c.planRef,
    active.plan.cards.map((card) => card.id),
  );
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
  return { kind: "valid" as const, contributors };
}

function validateReviewTarget(
  { c, active, state }: ReviewInput,
  chain: Chain,
  contributors: Contributor[],
  port: CompletionLookup,
) {
  if (c.scope.kind === "stage") {
    if (c.workerAttemptId !== null) return invalidState();
    if (
      chain.cards.length !== active.plan.cards.length ||
      c.observedRef !== active.profile.target.branch ||
      c.links.at(-1)?.candidate !== c.observedTree
    )
      return invalidState();
    return { kind: "valid" as const, reservation: null };
  }
  if (!c.workerAttemptId)
    return freeze({
      kind: "rejected" as const,
      reason: "unverified-worker-result" as const,
    });
  const cardId = c.scope.cardId;
  const reservation = readWorker(port, {
    runId: state.runId,
    planRef: c.planRef,
    cardId,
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
        entry.role === reservation.step,
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "unverified-worker-result" as const,
    });
  return { kind: "valid" as const, reservation };
}

function validateCheckedSubject(
  { c, state, active, cardId }: ReviewInput,
  chain: Chain,
  schedule: Schedule,
  reservation: WorkerReservation | null,
  port: SubjectLookup,
  readJvmReviewChecks: JvmReviewCheckReader | undefined,
) {
  const subject = readSubject(port, state.runId, c.planRef, c.phase);
  const jvmBuild =
    subject && active.profile.version === 2
      ? verifiedJvmReviewBuild({ ...c, state }, subject, readJvmReviewChecks)
      : undefined;
  const correctionAttemptId =
    reservation?.step === "correction" ? reservation.attemptId : null;
  if (
    !subject ||
    (active.profile.version === 2 && !jvmBuild) ||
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
      jvmBuild: jvmBuild ?? undefined,
    })
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-subject" as const,
    });
  return { kind: "valid" as const, subject, jvmBuild: jvmBuild ?? undefined };
}

function validateReviewChecks(
  { c, state, active }: ReviewInput,
  chain: Chain,
  contributors: Contributor[],
  jvmBuild: JvmBuildContext | undefined,
) {
  const scope =
    c.scope.kind === "stage"
      ? { scope: "stage" as const }
      : { scope: "card" as const, cardId: c.scope.cardId };
  const attempts = [
    c.attemptId,
    ...c.checkReceipts.map((check) => check.attemptId),
  ];
  return (
    new Set(attempts).size === attempts.length &&
    !attempts.some(
      (id) =>
        chain.attempts.includes(id) ||
        contributors.some((author) => author.attemptId === id),
    ) &&
    !c.checkReceipts.some((check) => chain.receipts.includes(check.id)) &&
    checksEvidenceComplete(
      active.profile,
      scope,
      c.checkBindings,
      c.checkReceipts,
      {
        runId: state.runId,
        planRef: c.planRef,
        candidate: c.candidate,
        attempts: c.attempts,
        jvmBuild,
      },
    )
  );
}

function invalidState() {
  return freeze({
    kind: "rejected" as const,
    reason: "invalid-state" as const,
  });
}
