import { z } from "zod";
const id = z.string().refine((value) => value.trim().length > 0);
export const correctionReservation = z.strictObject({
  kind: z.literal("correction-reservation"),
  runId: id,
  planRef: id,
  cardId: id,
  attemptId: id,
  originalTree: z.string().regex(/^[a-f0-9]{40}$/),
  sourceReceiptId: id,
  sourceFindingIds: z.array(id),
  requiredFindingIds: z.array(id),
  recheckId: id.nullable(),
});
export type CorrectionReservation = z.infer<typeof correctionReservation>;
export interface CorrectionLookup {
  correctionReservation?(attemptId: string): unknown;
}

export const correctionRecheck = z.strictObject({
  kind: z.literal("correction-recheck"),
  id,
  runId: id,
  planRef: id,
  cardId: id,
  attemptId: id,
  originalTree: z.string().regex(/^[a-f0-9]{40}$/),
  candidate: z.string().regex(/^[a-f0-9]{40}$/),
  requiredFindingIds: z.array(id).min(1),
  outcome: z.literal("passed"),
});

const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
export const correction = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("check"),
      recheckReceiptId: id.optional(),
      correctionAttemptId: id,
      originalTree: gitObject,
      previousCheckIds: z.array(id).min(1),
    }),
    z.strictObject({
      kind: z.literal("review"),
      correctionAttemptId: id,
      originalTree: gitObject,
      originalReviewId: id,
      previousCheckIds: z.array(id).min(1),
      requiredFindingIds: z.array(id).min(1),
      recheckReceiptId: id,
    }),
  ])
  .nullable();

export const correctionFacts = z.strictObject({
  correction,
  earlierCorrections: z.array(correctionReservation),
  reservation: correctionReservation.nullable(),
  recheck: correctionRecheck.nullable(),
});

type Scope = { runId: string; planRef: string; cardId: string };
function matches(reservation: CorrectionReservation, scope: Scope) {
  return (
    reservation.runId === scope.runId &&
    reservation.planRef === scope.planRef &&
    reservation.cardId === scope.cardId &&
    validFindingIds(reservation)
  );
}

function validFindingIds(reservation: CorrectionReservation) {
  return (
    reservation.sourceFindingIds.every((id) =>
      reservation.requiredFindingIds.includes(id),
    ) &&
    new Set(reservation.sourceFindingIds).size ===
      reservation.sourceFindingIds.length &&
    new Set(reservation.requiredFindingIds).size ===
      reservation.requiredFindingIds.length &&
    (reservation.requiredFindingIds.length === 0) ===
      (reservation.recheckId === null)
  );
}

const parseReservation = correctionReservation.safeParse;

export function earlierCorrections(
  port: CorrectionLookup,
  scope: Scope,
  attempts: readonly string[],
) {
  const history = [];
  for (const attempt of attempts) {
    const record = parseReservation(port.correctionReservation?.(attempt));
    if (
      !record.success ||
      record.data.attemptId !== attempt ||
      !matches(record.data, scope)
    )
      return null;
    history.push(record.data);
  }
  return history;
}

/** F7a IDs are local to a single review. A repeated label from another review
 * cannot be discharged by one bare-ID response. Preserve the receipts and pause. */
export function requiredIds(
  history: readonly CorrectionReservation[],
  trigger: Pick<CorrectionReservation, "sourceReceiptId" | "sourceFindingIds">,
) {
  const sources = new Map<string, string>();
  for (const receipt of [...history, trigger]) {
    for (const finding of receipt.sourceFindingIds) {
      const prior = sources.get(finding);
      if (prior && prior !== receipt.sourceReceiptId) return null;
      sources.set(finding, receipt.sourceReceiptId);
    }
  }
  if (
    history.some((item) =>
      item.requiredFindingIds.some((id) => !sources.has(id)),
    )
  )
    return null;
  return [...sources.keys()];
}

export function completeObligations(
  history: readonly CorrectionReservation[],
  reservation: CorrectionReservation,
) {
  const required = requiredIds(history, reservation);
  return (
    !!required &&
    validFindingIds(reservation) &&
    required.length === reservation.requiredFindingIds.length &&
    required.every((id) => reservation.requiredFindingIds.includes(id))
  );
}

/** Earlier obligations stay live across retries and check failures. Only a passing
 * F7a recheck of all of them against the final tree can discharge them. */
export function validCorrection(
  {
    correction,
    reservation,
    recheck,
    earlierCorrections: history,
  }: z.infer<typeof correctionFacts>,
  subject: Scope & { candidate: string },
  worker: { role: string; attemptId: string },
  correctionAttempts: readonly string[],
) {
  if (worker.role !== "correction")
    return (
      !correction &&
      !reservation &&
      !recheck &&
      !history.length &&
      !correctionAttempts.length
    );
  const earlier = correctionAttempts.filter((id) => id !== worker.attemptId);
  if (
    !correction ||
    !reservation ||
    !matches(reservation, subject) ||
    history.length !== earlier.length ||
    new Set(history.map((item) => item.attemptId)).size !== history.length ||
    history.some(
      (item) => !matches(item, subject) || !earlier.includes(item.attemptId),
    ) ||
    correction.correctionAttemptId !== worker.attemptId ||
    reservation.attemptId !== worker.attemptId ||
    correction.originalTree === subject.candidate ||
    reservation.originalTree !== correction.originalTree
  )
    return false;
  if (
    correction.kind === "check"
      ? reservation.sourceFindingIds.length !== 0 ||
        !correction.previousCheckIds.includes(reservation.sourceReceiptId)
      : reservation.sourceFindingIds.length === 0 ||
        reservation.sourceReceiptId !== correction.originalReviewId ||
        correction.requiredFindingIds.some(
          (id) => !reservation.requiredFindingIds.includes(id),
        ) ||
        new Set(correction.requiredFindingIds).size !==
          correction.requiredFindingIds.length ||
        correction.requiredFindingIds.length !==
          reservation.requiredFindingIds.length
  )
    return false;
  if (!completeObligations(history, reservation)) return false;
  const required = reservation.requiredFindingIds;
  if (required.length === 0) return !recheck && !correction.recheckReceiptId;
  return (
    !!recheck &&
    reservation.recheckId === correction.recheckReceiptId &&
    recheck.id === correction.recheckReceiptId &&
    recheck.runId === subject.runId &&
    recheck.planRef === subject.planRef &&
    recheck.cardId === subject.cardId &&
    recheck.attemptId === worker.attemptId &&
    recheck.originalTree === correction.originalTree &&
    recheck.candidate === subject.candidate &&
    required.length === recheck.requiredFindingIds.length &&
    required.every((id) => recheck.requiredFindingIds.includes(id))
  );
}
