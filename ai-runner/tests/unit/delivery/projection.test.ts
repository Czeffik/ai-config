import { describe, expect, it } from "vitest";
import { projectCard } from "../../../src/domain/delivery/projection.js";
const command = { runId: "run", planRef: "approved", cardId: "B" };
const cards = [
  { id: "A", outcome: "a", dependsOn: [] },
  { id: "B", outcome: "b", dependsOn: ["A"] },
  { id: "C", outcome: "private", dependsOn: [] },
];
const receipt = {
  runId: "run",
  planRef: "approved",
  cardId: "A",
  receiptId: "r1",
};
const report = {
  runId: "run",
  planRef: "approved",
  questionId: "refund",
  generation: 1,
  questionText: "Refund?",
  attemptId: "B1",
  output: "preserved",
  affectedIds: ["B"],
};
const answer = {
  runId: "run",
  planRef: "approved",
  questionId: "refund",
  generation: 1,
  kind: "clarification",
  answer: "yes",
};
const history = {
  runId: "run",
  planRef: "approved",
  cards,
  receipts: [receipt],
  reports: [report],
  answers: [answer],
};
describe("scoped assignment context", () => {
  it("joins both generations to the matching output, and only the direct predecessor", () => {
    // given: a reused question, another card and unrelated history
    const reports = [
      report,
      {
        ...report,
        generation: 2,
        questionText: "Again?",
        attemptId: "B2",
        output: "saved",
      },
      { ...report, runId: "other", output: "foreign" },
      { ...report, questionId: "c", affectedIds: ["C"], output: "private" },
    ];
    const answers = [
      answer,
      { ...answer, generation: 2, answer: "no" },
      { ...answer, runId: "other" },
      { ...answer, questionId: "c", answer: "secret" },
    ];
    // when: projecting the trusted history
    const result = projectCard(command, {
      context: () => ({
        ...history,
        reports,
        answers,
        receipts: [receipt, { ...receipt, cardId: "C", receiptId: "r2" }],
      }),
    });
    // then: resolved decisions remain scoped to B
    expect(result).toEqual({
      kind: "projected",
      card: cards[1],
      decisions: [
        {
          id: "refund",
          generation: 1,
          question: "Refund?",
          attempt: "B1",
          output: "preserved",
          answer: "yes",
        },
        {
          id: "refund",
          generation: 2,
          question: "Again?",
          attempt: "B2",
          output: "saved",
          answer: "no",
        },
      ],
      receipts: [receipt],
    });
  });
  it("rejects stale predecessors, open questions, changed requirements and ambiguous answers", () => {
    // given: absent or stale facts cannot resolve work
    for (const change of [
      { runId: "other" },
      { planRef: "old" },
      { receipts: [] },
      { receipts: [{ ...receipt, runId: "other" }] },
      { receipts: [{ ...receipt, planRef: "old" }] },
      { answers: [] },
      { answers: [answer, answer] },
      { answers: [{ ...answer, generation: 2 }] },
      { answers: [{ ...answer, kind: "requirement-change" }] },
      { reports: [report, report] },
    ]) {
      // when: composing the next assignment
      expect(
        projectCard(command, { context: () => ({ ...history, ...change }) })
          .kind,
      ).toBe("rejected");
    }
    // then: caller-supplied preflattened decisions cannot bypass the trusted inventory
    expect(
      projectCard(
        { ...command, decisions: ["untrusted"] },
        { context: () => history },
      ).kind,
    ).toBe("rejected");
  });
});
