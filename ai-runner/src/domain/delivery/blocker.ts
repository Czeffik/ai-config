import { z } from "zod";
import { contributor, validateContributors } from "./contributors.js";
const id = z.string().refine((value) => value.trim().length > 0);
const generation = z.number().int().positive().safe();
const reservation = z.strictObject({
  runId: id,
  planRef: id,
  cardId: id,
  claimId: id,
  claimGeneration: generation,
  ownerAttemptId: id,
  ownerActor: id,
  actor: id,
  attemptId: id,
  role: z.enum(["implementer", "correction", "reviewer"]),
  head: z.string().regex(/^[a-f0-9]{40}$/),
});
const proof = z.strictObject({
  contributors: z.array(contributor),
  reservation,
  result: reservation.extend({
    kind: z.literal("blocker"),
    questionId: id,
    generation,
    questionText: id,
    consequence: id,
    recommendation: id,
    affectedIds: z.array(id).min(1),
    output: id,
  }),
  effect: z.strictObject({
    attemptId: id,
    status: z.literal("verified-stopped"),
  }),
});
export type Blocker = z.infer<typeof proof>;
export interface BlockerLookup {
  /** Join the producing attempt's reservation, immutable output, complete card contributor inventory and independent exit observation. */
  blocker?(attemptId: string): unknown;
}
const parseBlockerProof = proof.safeParse;

export function readBlocker(
  port: BlockerLookup,
  runId: string,
  planRef: string,
  head: string,
  integratedAttempts: readonly string[],
  attemptId: string,
  claim: { id: string; generation: number; cardId: string; attemptId: string },
  question: {
    id: string;
    generation: number;
    text: string;
    consequence: string;
    recommendation: string;
    affectedIds: readonly string[];
  },
) {
  const parsed = parseBlockerProof(port.blocker?.(attemptId));
  if (!parsed.success) return null;
  const { reservation: r, result: q, effect } = parsed.data;
  const authors = validateContributors(
    parsed.data.contributors,
    runId,
    planRef,
    [claim.cardId],
  );
  if (
    !authors ||
    integratedAttempts.includes(attemptId) ||
    authors.some((entry) => integratedAttempts.includes(entry.attemptId)) ||
    !authors.some(
      (entry) =>
        entry.attemptId === claim.attemptId && entry.actor === r.ownerActor,
    ) ||
    (r.role === "reviewer"
      ? authors.some(
          (entry) => entry.actor === r.actor || entry.attemptId === attemptId,
        )
      : !authors.some(
          (entry) =>
            entry.role === r.role &&
            entry.attemptId === attemptId &&
            entry.actor === r.actor,
        )) ||
    r.runId !== runId ||
    r.planRef !== planRef ||
    r.head !== head ||
    r.cardId !== claim.cardId ||
    r.claimId !== claim.id ||
    r.claimGeneration !== claim.generation ||
    r.ownerAttemptId !== claim.attemptId ||
    r.attemptId !== attemptId ||
    effect.attemptId !== attemptId ||
    (r.role === "reviewer" && attemptId === claim.attemptId) ||
    (r.role === "implementer" && attemptId !== claim.attemptId) ||
    reservation.keyof().options.some((key) => q[key] !== r[key]) ||
    q.questionId !== question.id ||
    q.generation !== question.generation ||
    q.questionText !== question.text ||
    q.consequence !== question.consequence ||
    q.recommendation !== question.recommendation ||
    new Set(q.affectedIds).size !== q.affectedIds.length ||
    JSON.stringify([...new Set([r.cardId, ...q.affectedIds])]) !==
      JSON.stringify(question.affectedIds)
  )
    return null;
  return parsed.data;
}

/** Preserve the report intact even when resolving it may require a new approved plan. */
export function questionDisposition(
  affected: readonly string[],
  recorded: readonly string[],
) {
  const recordedAffectedIds = affected.filter((id) => recorded.includes(id));
  return {
    recordedAffectedIds,
    disposition: recordedAffectedIds.length
      ? ("owner-replan-required" as const)
      : ("blocked" as const),
  };
}
