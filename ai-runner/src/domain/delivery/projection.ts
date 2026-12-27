import { z } from "zod";
import { freeze } from "../contracts.js";
import { validateGraph } from "../plans/decisions.js";
const id = z.string().refine((value) => value.trim().length > 0);
const scope = { runId: id, planRef: id };
const command = z.strictObject({ ...scope, cardId: id });
const question = {
  ...scope,
  questionId: id,
  generation: z.number().int().positive().safe(),
};
const report = z.strictObject({
  ...question,
  questionText: id,
  attemptId: id,
  output: id,
  affectedIds: z.array(id).min(1),
});
const resolution = z.strictObject({
  ...question,
  kind: z.enum(["clarification", "requirement-change"]),
  answer: id,
});
const context = z.strictObject({
  ...scope,
  cards: z.array(
    z.object({
      id,
      outcome: id,
      dependsOn: z.array(id),
      allowedFiles: z.array(id).optional(),
    }),
  ),
  receipts: z.array(z.strictObject({ ...scope, cardId: id, receiptId: id })),
  reports: z.array(report),
  answers: z.array(resolution),
});
export interface ContextLookup {
  /** Load the approved cards, verified integration receipts, reported blockers and owner resolutions in recorded order. */
  context(runId: string, planRef: string): unknown;
}
function rejected() {
  return freeze({
    kind: "rejected" as const,
    reason: "invalid-context" as const,
  });
}
const validateProjectionInput = command.safeParse;

/** Join a trusted report to its own resolution before disclosing the prior output. */
export function projectCard(raw: unknown, port: ContextLookup) {
  const parsed = validateProjectionInput(raw);
  if (!parsed.success) return rejected();
  const { runId, planRef, cardId } = parsed.data;
  const source = validateContext(port.context(runId, planRef), parsed.data);
  if (source.kind === "rejected") return source;
  const { card, direct, questions, answers } = source;
  const decisions = [];
  const key = (entry: { questionId: string; generation: number }) =>
    JSON.stringify([entry.questionId, entry.generation]);
  const pending = new Map(questions.map((item) => [key(item), item]));
  if (pending.size !== questions.length) return rejected();
  for (const answer of answers) {
    const item = pending.get(key(answer));
    if (!item || answer.kind === "requirement-change") return rejected();
    pending.delete(key(item));
    if (item.affectedIds.includes(cardId))
      decisions.push({
        id: item.questionId,
        generation: item.generation,
        question: item.questionText,
        answer: answer.answer,
        attempt: item.attemptId,
        output: item.output,
      });
  }
  if ([...pending.values()].some((entry) => entry.affectedIds.includes(cardId)))
    return rejected();
  return freeze({
    kind: "projected" as const,
    card,
    decisions,
    receipts: direct,
  });
}

function validateContext(
  raw: unknown,
  { runId, planRef, cardId }: z.infer<typeof command>,
) {
  const source = context.safeParse(raw);
  if (!source.success) return rejected();
  const sameScope = (item: { runId: string; planRef: string }) =>
    item.runId === runId && item.planRef === planRef;
  const { cards, receipts, reports, answers } = source.data;
  const card = cards.find((entry) => entry.id === cardId);
  if (
    !sameScope(source.data) ||
    !card ||
    validateGraph({
      cards: cards.map(({ id, dependsOn }) => ({ id, dependsOn })),
    }).kind !== "valid"
  )
    return rejected();
  const direct = [];
  for (const dependency of card.dependsOn) {
    const matches = receipts.filter(
      (item) => sameScope(item) && item.cardId === dependency,
    );
    const [receipt] = matches;
    if (!receipt || matches.length !== 1) return rejected();
    direct.push(receipt);
  }
  if (new Set(direct.map((item) => item.receiptId)).size !== direct.length)
    return rejected();
  return {
    kind: "valid" as const,
    card,
    direct,
    questions: reports.filter(sameScope),
    answers: answers.filter(sameScope),
  };
}
