import { z } from "zod";
import type { DeepReadonly } from "../../domain/contracts.js";
import {
  same,
  type Owner,
  type SyncBinding,
} from "../../domain/coordination/identity.js";

export type ConflictDecisionSubject = Readonly<{
  owner: Owner;
  operator: string;
  reservationId: string;
  version: number;
  sync: SyncBinding;
  base: string;
  files: readonly string[];
  cardIds: readonly string[];
}>;

type RecordedClarification = DeepReadonly<z.infer<typeof clarification>>;

/** Authenticate the lookup and join the durable owner answer row to its original
 * event at the requested version. A verified empty array represents complete
 * coverage with no applicable decisions. */
export type ReadConflictDecisions = (
  subject: ConflictDecisionSubject,
) => Promise<
  | Readonly<{
      kind: "verified";
      subject: ConflictDecisionSubject;
      clarifications: readonly RecordedClarification[];
    }>
  | Readonly<{ kind: "unavailable" }>
>;

const id = z.string().refine((value) => value.trim().length > 0);
const generation = z.number().int().positive().safe();
const answeredQuestion = z.strictObject({
  id,
  generation,
  affectedCards: z.array(id).min(1),
  text: id,
  askedAt: z.iso.datetime(),
  answer: z.strictObject({
    text: id,
    kind: z.enum(["clarification", "requirement-change"]),
    at: z.iso.datetime(),
  }),
});
const clarification = z.strictObject({
  runId: id,
  planRef: id,
  operator: id,
  eventId: id,
  question: answeredQuestion,
  event: z.strictObject({
    id,
    kind: z.literal("execution-question-answered"),
    runId: id,
    planRef: id,
    repository: id,
    evidence: answeredQuestion,
  }),
});
const clarifications = z.array(clarification);

export async function readConflictClarifications(
  read: ReadConflictDecisions,
  subject: ConflictDecisionSubject,
  approvedAt: string,
  approvedCards: readonly string[],
) {
  let evidence: Awaited<ReturnType<ReadConflictDecisions>>;
  try {
    evidence = await read(subject);
  } catch {
    return null;
  }
  return validateClarifications(evidence, subject, approvedAt, approvedCards);
}

function validateClarifications(
  evidence: Awaited<ReturnType<ReadConflictDecisions>>,
  subject: ConflictDecisionSubject,
  approvedAt: string,
  approvedCards: readonly string[],
) {
  if (evidence?.kind !== "verified" || !same(evidence.subject, subject))
    return null;
  const parsed = clarifications.safeParse(evidence.clarifications);
  if (!parsed.success) return null;

  const eventIds = new Set<string>();
  const questions = new Set<string>();
  const applicable = [];
  for (const {
    runId,
    planRef,
    operator,
    eventId,
    event,
    question,
  } of parsed.data) {
    const questionKey = JSON.stringify([question.id, question.generation]);
    if (
      runId !== subject.owner.runId ||
      planRef !== subject.owner.planRef ||
      operator !== subject.operator ||
      eventId !== event.id ||
      event.runId !== runId ||
      event.planRef !== planRef ||
      event.repository !== subject.owner.repository ||
      !same(event.evidence, question) ||
      question.answer.kind !== "clarification" ||
      eventIds.has(event.id) ||
      questions.has(questionKey) ||
      Date.parse(question.askedAt) < Date.parse(approvedAt) ||
      Date.parse(question.answer.at) < Date.parse(question.askedAt) ||
      new Set(question.affectedCards).size !== question.affectedCards.length ||
      question.affectedCards.some((cardId) => !approvedCards.includes(cardId))
    )
      return null;

    eventIds.add(event.id);
    questions.add(questionKey);
    const cardIds = question.affectedCards.filter((cardId) =>
      subject.cardIds.includes(cardId),
    );
    if (cardIds.length)
      applicable.push({
        eventId: event.id,
        questionId: question.id,
        generation: question.generation,
        cardIds,
        question: question.text,
        answer: question.answer.text,
      });
  }
  return applicable;
}
