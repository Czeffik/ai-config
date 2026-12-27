import { z } from "zod";
import {
  freeze,
  relativePath,
  relativePattern,
  type DeepReadonly,
} from "./contracts.js";
import { usdAmount } from "./usage.js";
import { checkReceiptBindings } from "./evidence.js";

const id = z.string().min(1);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const finding = z.strictObject({
  id,
  location: id,
  severity: z.enum(["must-fix", "should-fix", "nice-to-have"]),
  priority: id,
  rule: id,
  trigger: id,
  impact: id,
  evidence: z.array(id).min(1),
  reproduction: id,
  expectedResolution: id,
});

// Shape validation cannot authenticate an author or substitute for trusted invocation.
export const reviewEvidence = z
  .strictObject({
    version: z.literal(1),
    id,
    planRef: id,
    attemptId: id,
    candidate: gitObject,
    reviewedRef: id,
    scope: z.enum(["card", "stage"]),
    worker: id,
    reviewer: id,
    findings: z.array(finding),
  })
  .refine((review) => review.worker !== review.reviewer, {
    message: "Review must be independent",
  })
  .transform(freeze);

/** The store must atomically record the result, linked evidence and event. */
export const roleTransition = z
  .strictObject({
    version: z.literal(1),
    id,
    runId: id,
    planRef: id,
    expectedStateVersion: z.number().int().nonnegative(),
    attemptId: id,
    result: z.enum(["completed", "failed", "uncertain"]),
    eventId: id,
    evidenceIds: z.array(id).min(1),
  })
  .transform(freeze);

// Imports are reporting observations, never permission to transition a run.
export const usageImport = z
  .strictObject({
    version: z.literal(1),
    runId: id,
    planRef: id,
    sessionId: id,
    segmentId: id,
    attemptId: id,
    planningRevision: id,
    windowStart: z.iso.datetime(),
    windowEnd: z.iso.datetime(),
    sourceId: id,
    role: z.enum([
      "planning",
      "plan-review",
      "external-coordinator",
      "implementer",
      "reviewer",
    ]),
    amountUsd: usdAmount.nullable(),
    observedAt: z.iso.datetime(),
  })
  .refine(
    (observation) =>
      Date.parse(observation.windowStart) < Date.parse(observation.windowEnd),
    { message: "Usage window must be ordered" },
  )
  .transform(freeze);
export type ReviewEvidence = DeepReadonly<z.infer<typeof reviewEvidence>>;
export type RoleTransition = DeepReadonly<z.infer<typeof roleTransition>>;
export type UsageImport = DeepReadonly<z.infer<typeof usageImport>>;

export interface RoleTransitionPort {
  apply(
    intent: RoleTransition,
  ): Promise<
    Readonly<
      | { version: 1; kind: "recorded"; eventId: string }
      | { version: 1; kind: "rejected"; reason: string }
    >
  >;
}

export const question = z
  .strictObject({
    version: z.literal(1),
    id,
    planRef: id,
    generation: z.number().int().positive(),
    cardIds: z.array(id).min(1),
    consequence: id,
    recommendation: id,
  })
  .transform(freeze);
export const questionAnswer = z
  .strictObject({
    version: z.literal(1),
    questionId: id,
    generation: z.number().int().positive(),
    kind: z.enum(["clarification", "requirement-change"]),
    text: id,
    operator: id,
  })
  .transform(freeze);

function validateAnswerInput(rawQuestion: unknown, rawAnswer: unknown) {
  const q = question.safeParse(rawQuestion);
  const a = questionAnswer.safeParse(rawAnswer);
  if (
    !q.success ||
    !a.success ||
    q.data.id !== a.data.questionId ||
    q.data.generation !== a.data.generation
  )
    return null;
  return a.data;
}

/** No answer may release work for another question generation. */
export function classifyAnswer(
  rawQuestion: unknown,
  rawAnswer: unknown,
): Readonly<{ version: 1; kind: "clarified" | "replan" | "rejected" }> {
  const answer = validateAnswerInput(rawQuestion, rawAnswer);
  if (!answer) return Object.freeze({ version: 1, kind: "rejected" });
  return Object.freeze({
    version: 1,
    kind: answer.kind === "requirement-change" ? "replan" : "clarified",
  });
}

/** Inputs for a true conflict only; a clean preview skips delegation. */
export const conflictPacket = z
  .strictObject({
    version: z.literal(1),
    planRef: id,
    taskHead: gitObject,
    mainTip: gitObject,
    base: gitObject,
    scope: z.array(relativePattern).min(1),
    intent: id,
    hunks: z.array(z.strictObject({ path: relativePath, content: id })).min(1),
    targetHistory: z.array(gitObject).min(1),
  })
  .transform(freeze);
export type ConflictPacket = DeepReadonly<z.infer<typeof conflictPacket>>;

/** Stable identity permits independent, at-least-once delivery per consumer. */
export const outboxEvent = z
  .strictObject({
    version: z.literal(1),
    id,
    runId: id,
    planRef: id,
    transitionId: id,
    attemptId: id,
    kind: z.literal("role-result"),
    evidenceIds: z.array(id).min(1),
  })
  .transform(freeze);
export const deliveryObservation = z
  .strictObject({
    version: z.literal(1),
    eventId: id,
    consumerId: id,
    deliveryCount: z.number().int().positive(),
    state: z.enum(["pending", "acknowledged", "uncertain"]),
  })
  .transform(freeze);
export type OutboxEvent = DeepReadonly<z.infer<typeof outboxEvent>>;
export type DeliveryObservation = DeepReadonly<
  z.infer<typeof deliveryObservation>
>;

/** A recorded intent is required before a trusted Git adapter can commit. */
export const commitIntent = z
  .strictObject({
    version: z.literal(1),
    runId: id,
    planRef: id,
    cardId: id,
    parent: gitObject,
    tree: gitObject,
    commit: gitObject,
    checkReceipts: checkReceiptBindings,
    reviewReceiptId: id,
  })
  .transform(freeze);
export const syncIntent = z
  .strictObject({
    version: z.literal(1),
    runId: id,
    planRef: id,
    taskParent: gitObject,
    mainParent: gitObject,
    tree: gitObject,
    checkReceipts: checkReceiptBindings,
    reviewReceiptId: id,
  })
  .refine((intent) => intent.taskParent !== intent.mainParent, {
    message: "Sync requires two distinct parents",
  })
  .transform(freeze);
/** An inspection record is not proof that an uncertain effect occurred. */
export const reconciliation = z
  .strictObject({
    version: z.literal(1),
    runId: id,
    attemptId: id,
    operator: id,
    observationId: id,
    effect: z.enum(["observed", "not-observed", "unknown"]),
  })
  .transform(freeze);
export type CommitIntent = DeepReadonly<z.infer<typeof commitIntent>>;
export type SyncIntent = DeepReadonly<z.infer<typeof syncIntent>>;
export type Reconciliation = DeepReadonly<z.infer<typeof reconciliation>>;

const attemptFields = {
  version: z.literal(1),
  id,
  runId: id,
  planRef: id,
  assignmentId: id,
  role: z.enum(["implementer", "reviewer"]),
  profileId: id,
  worktreeId: id,
  ordinal: z.number().int().positive(),
};
/** Reservation is persisted before launch; its shape alone is not authorization. */
export const attemptReservation = z
  .discriminatedUnion("scope", [
    z.strictObject({ ...attemptFields, scope: z.literal("card"), cardId: id }),
    z.strictObject({
      ...attemptFields,
      scope: z.literal("stage"),
      role: z.literal("reviewer"),
    }),
  ])
  .transform(freeze);
export type AttemptReservation = DeepReadonly<
  z.infer<typeof attemptReservation>
>;
