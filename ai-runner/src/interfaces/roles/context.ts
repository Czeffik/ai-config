import { isAbsolute } from "node:path";
import { z } from "zod";
import type { DeepReadonly } from "../../domain/contracts.js";
import { relativePath } from "../../domain/contracts.js";
import {
  gitObject,
  id,
  same,
  sameOwner,
  type Owner,
  snapshot,
  type ModelAssignment,
} from "../../domain/coordination/identity.js";
import { decideRoleLaunch } from "../../domain/coordination/roles.js";
import { pathsWithinScope } from "../../domain/coordination/worktrees.js";
import { projectCard } from "../../domain/delivery/projection.js";
import { correctionPacket, type CorrectionBasis } from "./correction.js";

type Launch = Parameters<typeof decideRoleLaunch>[0];
type Facts = NonNullable<Parameters<typeof decideRoleLaunch>[1]>;
type OrdinaryApproval = Extract<
  Facts["approval"],
  { kind: "delivery" | "correction" | "ordinary-review" }
>;
type Reservation = Extract<
  ReturnType<typeof decideRoleLaunch>,
  { kind: "eligible" }
>["reservation"];

export type OutputMode = Readonly<{
  kind: "correction" | "review-and-recheck";
  correctionId: string;
}>;

/** Structural port for the ordinary roles of the locked SDK, injected by its caller. */
export type RoleRequest = DeepReadonly<{
  reservationId: string;
  assignment: ModelAssignment;
  outputMode?: OutputMode;
  projection: { directory: string; object: string; access: "read" | "write" };
  profile: {
    id: string;
    timeoutMs: number;
    maxPromptBytes: number;
    maxOutputBytes: number;
  };
  rules: string;
  task: string;
}>;

export type RoleThread = Readonly<
  Pick<
    ModelAssignment,
    "runId" | "planRef" | "attemptId" | "sessionId" | "role"
  > & {
    reservationId: string;
    assignmentId: string;
    threadId: string;
    outputMode?: OutputMode;
  }
>;

const change = z.strictObject({
  head: gitObject,
  tree: gitObject,
  base: gitObject,
  paths: z.array(relativePath),
  diff: z.string(),
});
export type Change = DeepReadonly<z.infer<typeof change>>;

const requiredText = z.string().refine((value) => value.trim().length > 0);
const stageDecision = z.strictObject({
  id: requiredText,
  generation: z.number().int().positive().safe(),
  affectedCards: z.array(requiredText).min(1),
  question: requiredText,
  answer: requiredText,
});
export type StageReviewContext = DeepReadonly<{
  owner: Owner;
  version: number;
  decisions: z.infer<typeof stageDecision>[];
}>;

const parseStageDecisions = z.array(stageDecision).safeParse;

/** Only current owner decisions for the approved cards can reach a stage reviewer. */
export function stageReviewDecisions(
  source: StageReviewContext | null | undefined,
  owner: Owner,
  version: number,
  cardIds: readonly string[],
) {
  if (!source || !sameOwner(source.owner, owner) || source.version !== version)
    return null;
  const parsed = parseStageDecisions(source.decisions);
  if (!parsed.success) return null;
  const generations = new Set<string>();
  for (const decision of parsed.data) {
    const { id, generation, affectedCards } = decision;
    const key = JSON.stringify([id, generation]);
    if (
      generations.has(key) ||
      new Set(affectedCards).size !== affectedCards.length ||
      affectedCards.some((cardId) => !cardIds.includes(cardId))
    )
      return null;
    generations.add(key);
  }
  return snapshot(parsed.data);
}

export type RoleAdmission = Readonly<{
  launch: Launch;
  facts: Facts;
  reservation: Reservation;
  projection: RoleRequest["projection"];
  rules: string;
  maxPromptBytes: number;
  /** Complete history of prior thread bindings for the run, including old revisions. */
  priorThreads: readonly RoleThread[] | null;
  /** Independently observed change for the checked candidate. */
  change?: Change;
  correction?: CorrectionBasis;
  stageContext?: StageReviewContext | null;
  /** Trusted owner decision read for this run, plan and admission version. */
  cardContext?: Readonly<{
    owner: Owner;
    version: number;
    reports: readonly unknown[];
    answers: readonly unknown[];
  }>;
}>;

export type PreparedRole = DeepReadonly<{
  kind: "prepared";
  request: RoleRequest;
  reservation: Reservation;
  priorThreads: readonly RoleThread[];
  approval: OrdinaryApproval;
  correction: NonNullable<ReturnType<typeof correctionPacket>> | null;
}>;

export function deny(reason: string) {
  return snapshot({ kind: "rejected" as const, reason });
}

export function evidenceUnavailable(reason: string) {
  return snapshot({ kind: "paused" as const, reason });
}

function linkSummary(link: OrdinaryApproval["intent"]["links"][number]) {
  return {
    cardId: link.cardId,
    commit: link.commit,
    tree: link.candidate,
    integrationReceiptId: link.id,
    checkReceiptIds: link.checkReceipts.map(({ id }) => id),
    reviewReceiptId: link.review.id,
  };
}

function threadHistoryAvailable(
  threads: readonly RoleThread[],
  assignment: ModelAssignment,
  reservation: Reservation,
) {
  return (
    threads.every(
      (entry) =>
        entry.runId === assignment.runId &&
        entry.sessionId !== assignment.sessionId &&
        entry.attemptId !== assignment.attemptId &&
        entry.assignmentId !== assignment.id &&
        entry.reservationId !== reservation.id &&
        id.safeParse(entry.threadId).success,
    ) &&
    new Set(threads.map(({ threadId }) => threadId)).size === threads.length
  );
}

/** Use this at the SDK thread-binding boundary, alongside the durable thread claim. */
export function roleThreadAvailable(
  prepared: PreparedRole,
  binding: RoleThread,
  prior = prepared.priorThreads,
) {
  const { assignment, reservationId, outputMode } = prepared.request;
  return (
    binding.runId === assignment.runId &&
    binding.planRef === assignment.planRef &&
    binding.attemptId === assignment.attemptId &&
    binding.assignmentId === assignment.id &&
    binding.sessionId === assignment.sessionId &&
    binding.role === assignment.role &&
    binding.reservationId === reservationId &&
    same(binding.outputMode, outputMode) &&
    id.safeParse(binding.threadId).success &&
    threadHistoryAvailable(prior, assignment, prepared.reservation) &&
    prepared.priorThreads.every((row) =>
      prior.some((item) => same(item, row)),
    ) &&
    !prior.some(({ threadId }) => threadId === binding.threadId)
  );
}

function validateCheckedChange(
  input: Change | undefined,
  approval: Extract<OrdinaryApproval, { kind: "ordinary-review" }>,
) {
  const parsed = change.safeParse(input);
  const { intent, expected } = approval;
  const { subject } = expected.proof.gate;
  if (
    !parsed.success ||
    parsed.data.tree !== subject.tree ||
    parsed.data.tree !== intent.candidate ||
    parsed.data.head !== subject.head ||
    parsed.data.head !== intent.observedHead ||
    parsed.data.base !==
      (intent.scope.kind === "stage"
        ? intent.state.history.at(-1)?.head
        : subject.head) ||
    parsed.data.paths.length > 0 !== parsed.data.diff.trim().length > 0 ||
    !same(intent.links, expected.run.links) ||
    new Set(parsed.data.paths).size !== parsed.data.paths.length
  )
    return null;
  return parsed.data;
}

/** Maps an already reserved assignment. The caller supplies authority from the
 * runner and an independently bound projection, outside model-controlled input. */
export function prepareRoleRequest(input: RoleAdmission) {
  const decision = decideRoleLaunch(input.launch, input.facts);
  if (decision.kind !== "eligible") return decision;
  const admission = validateRoleAdmission(input, decision.reservation);
  if (admission.kind !== "valid") return admission;
  const {
    assignment,
    approval,
    projection,
    priorThreads,
    reservation,
    active: { profile },
  } = admission;
  const preparedContext = prepareRoleContext(input, admission);
  if (preparedContext.kind !== "available") return preparedContext;
  const { context } = preparedContext;

  let correction: PreparedRole["correction"] = null;
  let task: object = context;
  let outputMode: OutputMode | undefined;
  if (approval.kind === "correction") {
    correction = correctionPacket(approval, input.correction);
    if (!correction)
      return evidenceUnavailable("correction-evidence-unavailable");
    outputMode = { kind: "correction", correctionId: correction.correlationId };
    task = { ...context, correction: correction.instructions };
  } else if (approval.kind === "ordinary-review") {
    const review = prepareReviewTask(input, admission, approval, context);
    if (review.kind !== "available") return review;
    correction = review.correction;
    outputMode = review.outputMode;
    task = review.task;
  }
  const limits = validateRoleLimits(
    input.maxPromptBytes,
    profile.limits.timeoutSeconds,
  );
  if (limits.kind !== "valid") return limits;
  const { timeoutMs } = limits;

  const request: RoleRequest = {
    reservationId: reservation.id,
    assignment,
    ...(outputMode ? { outputMode } : {}),
    projection,
    profile: {
      id: profile.id,
      timeoutMs,
      maxPromptBytes: input.maxPromptBytes,
      maxOutputBytes: profile.limits.outputBytes,
    },
    rules: input.rules,
    task: JSON.stringify(task),
  };
  const prepared: PreparedRole = {
    kind: "prepared",
    request,
    reservation,
    approval,
    priorThreads,
    correction,
  };
  return snapshot(prepared);
}

function validateRoleAdmission(input: RoleAdmission, expected: Reservation) {
  const { launch, facts, reservation, projection, priorThreads } = input;
  if (!same(expected, reservation)) return deny("stale-reservation");
  const { approval } = facts;
  if (approval.kind === "conflict" || approval.kind === "sync-review")
    return deny("unsupported-role");
  const { assignment } = launch;
  const { intent } = approval;
  const active = intent.state.history.at(-1)!;
  const { plan } = active;
  if (!priorThreads) return evidenceUnavailable("session-history-unavailable");
  if (!threadHistoryAvailable(priorThreads, assignment, reservation))
    return deny("role-session-reused");
  const cardId =
    assignment.scope.kind === "card" ? assignment.scope.cardId : null;
  const card = plan.cards.find(({ id }) => id === cardId);
  if (assignment.scope.kind === "card" && !card) return deny("unknown-card");
  if (
    projection.object !== assignment.input ||
    projection.access !== assignment.worktree.access ||
    !isAbsolute(projection.directory) ||
    projection.directory === assignment.worktree.path ||
    projection.directory === assignment.repository
  )
    return deny("projection-mismatch");
  return {
    kind: "valid" as const,
    assignment,
    approval,
    reservation,
    projection,
    priorThreads,
    card,
    active,
  };
}

type Admission = Extract<
  ReturnType<typeof validateRoleAdmission>,
  { kind: "valid" }
>;

function prepareRoleContext(
  input: RoleAdmission,
  { card, assignment, active, approval }: Admission,
) {
  const { facts } = input;
  const { intent } = approval;
  const { plan, profile } = active;
  let cardProjection: Extract<
    ReturnType<typeof projectCard>,
    { kind: "projected" }
  > | null = null;
  if (card) {
    const source = input.cardContext;
    if (
      !source ||
      !sameOwner(source.owner, assignment) ||
      source.version !== facts.stateVersion
    )
      return evidenceUnavailable("card-context-unavailable");
    const { runId, planRef } = assignment;
    const owner = { runId, planRef };
    const projected = projectCard(
      { ...owner, cardId: card.id },
      {
        context: () => ({
          ...owner,
          cards: plan.cards,
          receipts: intent.links.map((link) => ({
            runId: link.runId,
            planRef: link.planRef,
            cardId: link.cardId,
            receiptId: link.id,
          })),
          reports: source.reports,
          answers: source.answers,
        }),
      },
    );
    if (projected.kind !== "projected")
      return evidenceUnavailable("card-context-unavailable");
    cardProjection = projected;
  }
  const decisions =
    cardProjection?.decisions ??
    stageReviewDecisions(
      input.stageContext,
      assignment,
      facts.stateVersion,
      plan.cards.map(({ id }) => id),
    );
  if (!decisions) return evidenceUnavailable("stage-context-unavailable");
  const context = {
    instruction:
      assignment.scope.kind === "stage"
        ? "Perform only this assigned review. Return structured review findings and report any issue that prevents stage verification as a blocking finding."
        : "Perform only this assigned turn. Return the result or a concrete blocker for the runner.",
    assignment: {
      id: assignment.id,
      attemptId: assignment.attemptId,
      sessionId: assignment.sessionId,
      role: assignment.role,
      actor: assignment.actor,
    },
    approval: {
      ref: active.ref,
      revision: active.revision,
      planReviewId: intent.planReviewId,
      approvalProofId: intent.approvalProofId,
    },
    target: { branch: profile.target.branch, mainTip: profile.target.mainTip },
    settings: assignment.requested,
    limits: profile.limits,
    goal: plan.goal,
    constraints: plan.constraints,
    acceptance: plan.acceptance,
    card: card
      ? { id: card.id, outcome: card.outcome, dependsOn: card.dependsOn }
      : null,
    decisions,
    checks: profile.checks.filter((recipe) =>
      card
        ? recipe.scope === "card" && recipe.cardId === card.id
        : recipe.scope === "stage",
    ),
    prerequisites: cardProjection
      ? cardProjection.receipts.map(({ receiptId }) => {
          const link = intent.links.find(({ id }) => id === receiptId);
          return link
            ? {
                ...linkSummary(link),
                parent: link.parent,
                checkReceipts: link.checkReceipts,
                review: link.review,
              }
            : null;
        })
      : [],
  };
  if (context.prerequisites.includes(null))
    return evidenceUnavailable("prerequisite-receipt-unavailable");

  return { kind: "available" as const, context };
}

function prepareReviewTask(
  input: RoleAdmission,
  { card, assignment, priorThreads, active: { profile, plan } }: Admission,
  approval: Extract<OrdinaryApproval, { kind: "ordinary-review" }>,
  context: Extract<
    ReturnType<typeof prepareRoleContext>,
    { kind: "available" }
  >["context"],
) {
  let correction: PreparedRole["correction"] = null;
  let outputMode: OutputMode | undefined;
  const checked = validateCheckedChange(input.change, approval);
  const { intent: review, expected } = approval;
  if (!checked) return evidenceUnavailable("checked-change-unavailable");
  if (
    !pathsWithinScope(card?.allowedFiles ?? profile.allowedFiles, checked.paths)
  )
    return deny("change-outside-approved-scope");
  if (
    review.contributors.some(
      (author) =>
        (review.scope.kind === "stage" || author.cardId === card?.id) &&
        !priorThreads.some(
          (row) =>
            row.planRef === assignment.planRef &&
            row.attemptId === author.attemptId &&
            row.role === author.role,
        ),
    )
  )
    return evidenceUnavailable("contributor-thread-unavailable");
  const coverage = card
    ? []
    : plan.cards.map((entry) => {
        const link = review.links.find(({ cardId }) => cardId === entry.id);
        return link && { outcome: entry.outcome, ...linkSummary(link) };
      });
  if (
    coverage.includes(undefined) ||
    (!card && coverage.length !== review.links.length)
  )
    return evidenceUnavailable("stage-coverage-unavailable");
  if (review.subject.correctionAttemptId) {
    correction = correctionPacket(approval, input.correction);
    if (!correction)
      return evidenceUnavailable("correction-evidence-unavailable");
    if (correction.requiredIds.length)
      outputMode = {
        kind: "review-and-recheck",
        correctionId: correction.correlationId,
      };
  }
  const task = {
    ...context,
    review: {
      id: assignment.reviewId,
      ref: review.candidateRef,
      tree: checked.tree,
      head: checked.head,
      change: {
        base: checked.base,
        paths: checked.paths,
        diff: checked.diff,
      },
      checkReceipts: expected.proof.records.map(
        (record) => record.execution.receipt,
      ),
      coverage,
      ...(correction ? { correction: correction.instructions } : {}),
    },
  };
  return { kind: "available" as const, correction, outputMode, task };
}

function validateRoleLimits(maxPromptBytes: number, timeoutSeconds: number) {
  const timeoutMs = timeoutSeconds * 1_000;
  if (
    !Number.isSafeInteger(maxPromptBytes) ||
    maxPromptBytes <= 0 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs >= 2 ** 31 - 1
  )
    return deny("invalid-role-limits");

  return { kind: "valid" as const, timeoutMs };
}
