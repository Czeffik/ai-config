import { z } from "zod";
import type { DeepReadonly } from "../../domain/contracts.js";
import { matchingCheckRecord } from "../../domain/conflicts/checks.js";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import type { OrdinaryCheckRecord } from "../../domain/coordination/ordinary-checks.js";
import type { OrdinaryReviewReservation } from "../../domain/coordination/ordinary-delivery.js";
import type { AuthorizedCorrectionIntent } from "../../domain/delivery/correction.js";
import {
  completeObligations,
  correctionReservation,
} from "../../domain/delivery/correction-binding.js";
import {
  reviewEvidence,
  type ReviewEvidence,
} from "../../domain/operations.js";
import { receiptMatchesCheck } from "../../domain/evidence.js";

const response = z.strictObject({
  id: z.string().trim().min(1),
  decision: z.enum(["fixed", "disputed"]),
  evidence: z.string().trim().min(1),
});
const resolution = response.extend({
  decision: z.enum(["resolved", "reopened"]),
});
export const workerOutput = z.strictObject({
  kind: z.literal("correction"),
  correctionId: z.string().min(1),
  worker: z.string().min(1),
  responses: z.array(response),
});
export const recheckOutput = z.strictObject({
  kind: z.literal("recheck"),
  correctionId: z.string().min(1),
  reviewer: z.string().min(1),
  tree: z.string().regex(/^[a-f0-9]{40}$/),
  findings: z.array(resolution),
});
type WorkerOutput = DeepReadonly<z.infer<typeof workerOutput>>;
export type CompletedCorrection = Readonly<{
  attemptId: string;
  observationId: string;
  worker: string;
  tree: string;
  output: WorkerOutput;
}>;

export type CorrectionBasis = Readonly<{
  reservation: unknown;
  earlier: readonly unknown[];
  /** Durable blocking review evidence read by each source receipt ID. */
  sourceReviews: readonly unknown[];
  /** Independent check records on the previously failing or blocked subject. */
  previousChecks: readonly OrdinaryCheckRecord[];
  worker?: CompletedCorrection;
}>;

type Approval =
  | { kind: "correction"; intent: AuthorizedCorrectionIntent }
  | ({ kind: "ordinary-review" } & OrdinaryReviewReservation);

type Slot = z.infer<typeof correctionReservation>;

export function exactIds(
  required: readonly string[],
  supplied: readonly { id: string }[],
) {
  const actual = new Set(supplied.map(({ id }) => id));
  return (
    actual.size === supplied.length &&
    actual.size === required.length &&
    required.every((id) => actual.has(id))
  );
}

function blockingFindings(history: Slot[], source: readonly unknown[]) {
  const byId = validateSourceReviews(source);
  if (!byId) return null;
  const findings = new Map<
    string,
    ReviewEvidence["findings"][number] & {
      reviewId: string;
      reviewer: string;
      tree: string;
    }
  >();
  for (const slot of history) {
    if (!slot.sourceFindingIds.length) continue;
    const review = byId.get(slot.sourceReceiptId);
    if (
      !review ||
      review.planRef !== slot.planRef ||
      review.scope !== "card" ||
      review.candidate !== slot.originalTree
    )
      return null;
    const blocking = review.findings.filter(
      ({ severity }) => severity !== "nice-to-have",
    );
    if (!exactIds(slot.sourceFindingIds, blocking)) return null;
    for (const finding of blocking) {
      const previous = findings.get(finding.id);
      if (previous && previous.reviewId !== review.id) return null;
      findings.set(finding.id, {
        ...finding,
        reviewId: review.id,
        reviewer: review.reviewer,
        tree: review.candidate,
      });
    }
  }
  return [...findings.values()];
}

function previousChecks(
  approval: Approval,
  slot: Slot,
  basis: CorrectionBasis,
) {
  const { intent } = approval;
  const active = intent.state.history.at(-1)!;
  const checker = active.profile.checker;
  const checks = basis.previousChecks;
  if (!checks.length) return null;
  const trigger =
    approval.kind === "correction" ? approval.intent.failedCheck : null;
  if (
    trigger &&
    !checks.some(({ execution }) => same(execution.receipt, trigger))
  )
    return null;
  const ids = new Set<string>();
  const attempts = new Set<string>();
  for (const record of checks) {
    const subject = record.attempt.subject;
    const { receipt } = record.execution;
    const recipe = active.profile.checks.find(
      (entry) =>
        entry.scope === "card" &&
        entry.cardId === slot.cardId &&
        entry.recipeId === receipt.recipeId,
    );
    if (
      !recipe ||
      subject.phase !== "ordinary-card" ||
      !sameOwner(subject.owner, {
        runId: slot.runId,
        planRef: slot.planRef,
        repository: intent.state.repository,
      }) ||
      subject.tree !== slot.originalTree ||
      ids.has(receipt.id) ||
      attempts.has(record.attempt.id) ||
      !matchingCheckRecord(subject, receipt, intent.expectedVersion, record) ||
      !receiptMatchesCheck(receipt, recipe, {
        runId: slot.runId,
        planRef: slot.planRef,
        attemptId: record.attempt.id,
        candidate: slot.originalTree,
        checkerDigest: checker.digest,
        imageId: checker.imageId,
      })
    )
      return null;
    ids.add(receipt.id);
    attempts.add(record.attempt.id);
  }
  if (
    !slot.sourceFindingIds.length &&
    !checks.some(
      ({ execution: { receipt } }) =>
        receipt.id === slot.sourceReceiptId && !receipt.passed,
    )
  )
    return null;
  if (
    approval.kind === "ordinary-review" &&
    approval.expected.proof.records.some(
      ({ attempt, execution }) =>
        attempts.has(attempt.id) ||
        ids.has(execution.receipt.id) ||
        checks.some((prior) => attempt.expectedVersion < prior.recordedVersion),
    )
  )
    return null;
  return checks.map(({ execution }) => execution.receipt);
}

export function correctionPacket(
  approval: Approval,
  basis: CorrectionBasis | undefined,
) {
  if (!basis) return null;
  const input = validateCorrectionInput(approval, basis);
  if (!input) return null;
  const { slot, history } = input;
  const findings = blockingFindings(history, basis.sourceReviews);
  if (!findings || !exactIds(slot.requiredFindingIds, findings)) return null;
  const checks = previousChecks(approval, slot, basis);
  if (!checks) return null;
  const correlationId = slot.recheckId ?? slot.attemptId;
  let worker: CompletedCorrection | null = null;
  if (approval.kind === "ordinary-review") {
    worker = validateCompletedCorrection(
      basis.worker,
      approval.intent,
      slot,
      correlationId,
    );
    if (!worker) return null;
  }
  return {
    correlationId,
    requiredIds: slot.requiredFindingIds,
    reservation: slot,
    worker,
    instructions: {
      originalTree: slot.originalTree,
      sourceReceiptId: slot.sourceReceiptId,
      checks,
      findings,
      requiredIds: slot.requiredFindingIds,
      ...(worker ? { responses: worker.output.responses } : {}),
    },
  };
}

function validateSourceReviews(source: readonly unknown[]) {
  const byId = new Map<string, ReviewEvidence>();
  for (const raw of source) {
    const parsed = reviewEvidence.safeParse(raw);
    if (!parsed.success) return null;
    const previous = byId.get(parsed.data.id);
    if (previous && !same(previous, parsed.data)) return null;
    byId.set(parsed.data.id, parsed.data);
  }
  return byId;
}

function validateCorrectionInput(approval: Approval, basis: CorrectionBasis) {
  const reservation = correctionReservation.safeParse(basis.reservation);
  const earlier = z.array(correctionReservation).safeParse(basis.earlier);
  if (!reservation.success || !earlier.success) return null;
  const slot = reservation.data;
  const { intent } = approval;
  const cardId =
    approval.kind === "correction"
      ? approval.intent.cardId
      : approval.intent.subject.cardId;
  const attempt =
    approval.kind === "correction"
      ? approval.intent.attemptId
      : approval.intent.subject.correctionAttemptId;
  if (
    slot.runId !== intent.state.runId ||
    slot.planRef !== intent.planRef ||
    slot.cardId !== cardId ||
    slot.attemptId !== attempt ||
    earlier.data.some(
      (row) =>
        row.runId !== slot.runId ||
        row.planRef !== slot.planRef ||
        row.cardId !== slot.cardId ||
        row.attemptId === slot.attemptId,
    ) ||
    new Set(earlier.data.map(({ attemptId }) => attemptId)).size !==
      earlier.data.length ||
    !completeObligations(earlier.data, slot)
  )
    return null;
  if (
    approval.kind === "correction" &&
    (slot.originalTree !== approval.intent.candidate ||
      slot.sourceReceiptId !== approval.intent.trigger.evidence.id ||
      slot.recheckId !== approval.intent.recheckId ||
      !same(slot.requiredFindingIds, approval.intent.requiredFindings) ||
      !same(slot.sourceFindingIds, approval.intent.sourceFindingIds) ||
      !same(earlier.data, approval.intent.earlierCorrections))
  )
    return null;
  if (
    approval.kind === "correction" &&
    approval.intent.review &&
    !basis.sourceReviews.some((source) => same(source, approval.intent.review))
  )
    return null;
  return { slot, history: [...earlier.data, slot] };
}

function validateCompletedCorrection(
  completed: CompletedCorrection | undefined,
  intent: OrdinaryReviewReservation["intent"],
  slot: Slot,
  correlationId: string,
) {
  const output = workerOutput.safeParse(completed?.output);
  if (
    !completed ||
    !output.success ||
    !completed.observationId ||
    completed.attemptId !== slot.attemptId ||
    completed.worker !== intent.worker ||
    completed.tree !== intent.candidate ||
    output.data.worker !== completed.worker ||
    output.data.correctionId !== correlationId ||
    !exactIds(slot.requiredFindingIds, output.data.responses) ||
    output.data.responses.some(({ decision }) => decision === "disputed") ||
    slot.originalTree === completed.tree
  )
    return null;
  return { ...completed, output: output.data };
}
