import { z } from "zod";
import { reviewEvidence, type ReviewEvidence } from "../operations.js";
import { machineReceipt } from "../evidence.js";
import type { Contributor } from "./contributors.js";

const id = z.string().refine((value) => value.trim().length > 0);
export const reviewReceipt = z.strictObject({
  kind: z.literal("code-review"),
  runId: id,
  cardId: id.nullable(),
  head: z.string().regex(/^[a-f0-9]{40}$/),
  workerAttemptId: id.nullable(),
  workerGeneration: z.number().int().positive().safe().nullable(),
  review: reviewEvidence,
  checkReceipts: z.array(machineReceipt),
  outcome: z.literal("passed"),
});
export interface CodeReviewLookup {
  codeReview(id: string): unknown;
}

/** One recorded F7a outcome binds a checked subject, including the parent and the worker attempt. */
export function passingCodeReview(
  stored: z.infer<typeof reviewReceipt>,
  expected: {
    runId: string;
    planRef: string;
    cardId: string | null;
    head: string;
    candidate: string;
    review: ReviewEvidence;
    checkReceipts: readonly z.infer<typeof machineReceipt>[];
    contributors: readonly Contributor[];
  },
) {
  const { review, cardId, contributors } = expected;
  if (
    stored.runId !== expected.runId ||
    stored.cardId !== cardId ||
    (cardId === null) !== (stored.workerGeneration === null) ||
    stored.head !== expected.head ||
    review.scope !== (cardId === null ? "stage" : "card") ||
    review.planRef !== expected.planRef ||
    review.candidate !== expected.candidate ||
    review.findings.some((f) => f.severity !== "nice-to-have") ||
    JSON.stringify(stored.review) !== JSON.stringify(review) ||
    JSON.stringify(stored.checkReceipts) !==
      JSON.stringify(expected.checkReceipts) ||
    contributors.some(
      (entry) =>
        (cardId === null || entry.cardId === cardId) &&
        entry.actor === review.reviewer,
    )
  )
    return false;
  if (cardId === null) return stored.workerAttemptId === null;
  return contributors.some(
    (entry) =>
      entry.cardId === cardId &&
      entry.attemptId === stored.workerAttemptId &&
      entry.actor === review.worker,
  );
}
