import { same, type Owner } from "../../domain/coordination/identity.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { CorrectionReservation } from "../../domain/delivery/correction-binding.js";
import type { ReviewEvidence } from "../../domain/operations.js";
import { evaluateCorrection } from "../../domain/review/contract.js";
import { runEvent, type Reader } from "./ledger.js";
import { completedOutput } from "./role-output.js";
import { requireCurrent, type Transaction } from "./storage.js";

export type CorrectionSubmission = Readonly<{
  correctionId: string;
  worker: string;
  tree: string;
  responses: readonly Readonly<{
    id: string;
    decision: "fixed" | "disputed";
    evidence: string;
  }>[];
  recheck?: Readonly<{
    reviewer: string;
    tree: string;
    findings: readonly Readonly<{
      id: string;
      decision: "resolved" | "reopened";
      evidence: string;
    }>[];
  }>;
}>;

type Outcome = ReturnType<typeof evaluateCorrection>;
export type StoredCorrectionOutcome = Readonly<{
  owner: Owner;
  correctionAttemptId: string;
  workerObservationId: string;
  reviewerAttemptId: string | null;
  reviewerObservationId: string | null;
  outcome: Outcome;
  submission: CorrectionSubmission;
}>;

export function correctionSources(tx: Reader, owner: Owner, cardId: string) {
  const attempts =
    tx.get<readonly string[]>("correction-start", [
      owner.runId,
      owner.planRef,
      cardId,
    ]) ?? [];
  return attempts.flatMap((id) => {
    const reservation = tx.get<CorrectionReservation>(
      "correction-reservation",
      [id],
    );
    const source =
      reservation &&
      tx.get<{ evidence: ReviewEvidence }>("blocking-review", [
        reservation.sourceReceiptId,
      ]);
    return source && reservation.sourceFindingIds.length
      ? [source.evidence]
      : [];
  });
}

export function evaluateBoundCorrection(
  tx: Reader,
  reservation: CorrectionReservation,
  submission: CorrectionSubmission,
  reviewer: string,
) {
  return evaluateCorrection(submission, {
    correctionAssignment: (id) =>
      id === reservation.recheckId
        ? {
            worker: submission.worker,
            reviewer,
            originalTree: reservation.originalTree,
            newTree: submission.tree,
            requiredIds: reservation.requiredFindingIds,
          }
        : null,
    correctionSubmissionBound: (id, command) =>
      id === reservation.recheckId && same(command, submission),
    correctionRecorded: (id) => tx.get("correction-outcome", [id]) !== null,
    requirementChanged: () => false,
    reviewSubmissionBound: () => false,
    reviewAssignment: () => null,
    reviewRecorded: () => false,
  });
}

export function saveCorrectionOutcome(
  tx: Transaction,
  record: StoredCorrectionOutcome,
) {
  tx.insert("correction-outcome", [record.submission.correctionId], record);
  runEvent(
    tx,
    record.owner,
    `correction-outcome:${record.submission.correctionId}`,
    "correction-result-recorded",
    record,
  );
}

/** An actual dispute is evaluated against the earlier independent finding and
 * recorded with the stopped result, before admission of another role. */
export function pauseDisputedCorrection(
  tx: Transaction,
  completion: RoleCompletionIntent,
) {
  const { observation } = completion.evidence;
  const { assignment: a, result, observationId } = observation;
  if (
    a.role !== "correction" ||
    a.scope.kind !== "card" ||
    result.kind !== "candidate"
  )
    return false;
  const output = completedOutput(tx, completion);
  const dispute =
    output?.kind === "correction" &&
    output.responses.find((response) => response.decision === "disputed");
  if (!dispute || output?.kind !== "correction") {
    const earliest = tx.get<string>("correction-base-tree", [a.attemptId]);
    requireCurrent(earliest === null || earliest !== result.tree);
    return false;
  }
  const reservation = tx.get<CorrectionReservation>("correction-reservation", [
    a.attemptId,
  ]);
  const source = correctionSources(tx, a, a.scope.cardId).find((review) =>
    review.findings.some(
      (finding) =>
        finding.id === dispute.id && finding.severity !== "nice-to-have",
    ),
  );
  requireCurrent(
    reservation?.recheckId === output.correctionId &&
      source &&
      source.reviewer !== a.actor,
  );
  const submission = {
    correctionId: output.correctionId,
    worker: output.worker,
    tree: result.tree,
    responses: output.responses,
  };
  const outcome = evaluateBoundCorrection(
    tx,
    reservation,
    submission,
    source.reviewer,
  );
  requireCurrent(outcome.kind === "paused");
  const { runId, planRef, repository } = a;
  saveCorrectionOutcome(tx, {
    owner: { runId, planRef, repository },
    correctionAttemptId: a.attemptId,
    workerObservationId: observationId,
    reviewerAttemptId: null,
    reviewerObservationId: null,
    outcome,
    submission,
  });
  return true;
}
