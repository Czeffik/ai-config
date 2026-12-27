import { z } from "zod";
import {
  jvmBuildContext,
  jvmReceiptMatchesBuild,
  machineReceipt,
  sameJvmBuildContext,
  type JvmBuildContext,
} from "../evidence.js";
import type { ReviewEvidence } from "../operations.js";
const id = z.string().refine((value) => value.trim().length > 0);
const object = z.string().regex(/^[a-f0-9]{40}$/);
export const reviewSubject = z.strictObject({
  runId: id,
  planRef: id,
  phase: z.enum(["checked", "reviewed", "fixing"]),
  cardId: id.nullable(),
  head: object,
  candidate: object,
  ref: id,
  worker: id,
  workerAttemptId: id.nullable(),
  workerGeneration: z.number().int().positive().safe().nullable(),
  correctionAttemptId: id.nullable(),
  checkReceipts: z.array(machineReceipt).min(1),
  jvmBuild: jvmBuildContext.optional(),
  reviewAttemptId: id.nullable(),
  reviewId: id.nullable(),
});
export type Subject = z.infer<typeof reviewSubject>;
export interface SubjectLookup {
  /** Load the sole current subject by run, never by a caller-selected historic attempt. */
  currentSubject?(runId: string, planRef: string): unknown;
}
const parseReviewSubject = reviewSubject.safeParse;

export function readSubject(
  port: SubjectLookup,
  runId: string,
  planRef: string,
  phase: Subject["phase"],
) {
  const current = parseReviewSubject(port.currentSubject?.(runId, planRef));
  if (!current.success) return null;
  const s = current.data;
  if (
    s.runId !== runId ||
    s.planRef !== planRef ||
    s.phase !== phase ||
    (s.cardId === null) !== (s.workerAttemptId === null) ||
    (s.cardId === null) !== (s.workerGeneration === null) ||
    (s.correctionAttemptId !== null &&
      s.correctionAttemptId !== s.workerAttemptId) ||
    (s.reviewId === null) !== (s.reviewAttemptId === null) ||
    (s.jvmBuild !== undefined &&
      (s.jvmBuild.phase !==
        (s.cardId === null ? "ordinary-stage" : "ordinary-card") ||
        s.jvmBuild.head !== s.head ||
        s.jvmBuild.tree !== s.candidate)) ||
    s.checkReceipts.some(
      (check) =>
        !check.passed ||
        check.runId !== runId ||
        check.planRef !== planRef ||
        (check.version === 2
          ? !s.jvmBuild || !jvmReceiptMatchesBuild(check, s.jvmBuild)
          : s.jvmBuild !== undefined || check.candidate !== s.candidate) ||
        (check.scope === "stage" ? null : check.cardId) !== s.cardId,
    )
  )
    return null;
  return s;
}

export function sameCheckedSubject(
  subject: Subject,
  expected: {
    cardId: string | null;
    head: string;
    candidate: string;
    ref: string;
    worker: string;
    workerAttemptId: string | null;
    workerGeneration: number | null;
    checkReceipts: readonly z.infer<typeof machineReceipt>[];
    jvmBuild?: JvmBuildContext | undefined;
    correctionAttemptId: string | null;
  },
) {
  return (
    subject.cardId === expected.cardId &&
    subject.head === expected.head &&
    subject.candidate === expected.candidate &&
    subject.ref === expected.ref &&
    subject.worker === expected.worker &&
    subject.workerAttemptId === expected.workerAttemptId &&
    subject.workerGeneration === expected.workerGeneration &&
    subject.correctionAttemptId === expected.correctionAttemptId &&
    sameJvmBuildContext(subject.jvmBuild, expected.jvmBuild) &&
    JSON.stringify(subject.checkReceipts) ===
      JSON.stringify(expected.checkReceipts)
  );
}

export function sameReviewedSubject(
  subject: Subject,
  stored: {
    head: string;
    cardId: string | null;
    workerAttemptId: string | null;
    workerGeneration: number | null;
    checkReceipts: readonly z.infer<typeof machineReceipt>[];
    jvmBuild?: JvmBuildContext | undefined;
    review: ReviewEvidence;
  },
  correctionAttemptId: string | null,
) {
  const { review } = stored;
  return (
    subject.reviewAttemptId === review.attemptId &&
    subject.reviewId === review.id &&
    sameCheckedSubject(subject, {
      ...stored,
      candidate: review.candidate,
      ref: review.reviewedRef,
      worker: review.worker,
      correctionAttemptId,
    })
  );
}
