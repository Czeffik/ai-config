import { describe, expect, it } from "vitest";
import {
  answerExecutionQuestion,
  askExecutionQuestion,
  type AnswerPort,
} from "../../../src/domain/delivery/questions.js";
import type { ExecutionAnswerIntent } from "../../../src/domain/delivery/answers.js";
import { clarification, fixture } from "./fixtures.js";

describe("execution question", () => {
  it("rejects stale answers and non-owners before consulting the answer history", async () => {
    // given: an approved plan and a question in its second generation
    const command = clarification(fixture(), "card-1", 2);
    const reads: Parameters<AnswerPort["recordedAnswer"]>[] = [];
    const writes: ExecutionAnswerIntent[] = [];
    const port: AnswerPort = {
      recordedAnswer(...args) {
        reads.push(args);
        return null;
      },
      async apply(intent) {
        writes.push(intent);
        return { kind: "recorded" };
      },
    };
    // when: only the generation or authenticated actor changes
    const stale = await answerExecutionQuestion(
      { ...command, generation: 1 },
      port,
    );
    const foreign = await answerExecutionQuestion(
      {
        ...command,
        authority: { ...command.authority, actor: "other" },
      },
      port,
    );
    // then: both fail authorization without touching the store
    expect(stale).toEqual({ kind: "rejected", reason: "invalid-state" });
    expect(foreign).toEqual({ kind: "rejected", reason: "invalid-state" });
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);

    // when: the current owner answers the same question
    const accepted = await answerExecutionQuestion(command, port);
    // then: the decision and the event bind to generation two
    expect(accepted).toMatchObject({
      kind: "answered",
      questionId: "q",
      generation: 2,
      eventId: "answer-event",
    });
    expect(reads).toEqual([
      ["run", command.planRef, "q", 2, command.authority],
    ]);
    expect(writes).toMatchObject([
      {
        question: { id: "q", generation: 2, answer: { text: "clarify" } },
        event: { id: "answer-event", generation: 2 },
      },
    ]);
  });

  it("replays the recorded decision and refuses to replace a closed answer", async () => {
    // given: the owner has already answered this exact generation
    const command = clarification(fixture(), "card-1", 2);
    const port: AnswerPort = {
      recordedAnswer: () => ({
        runId: "run",
        planRef: command.planRef,
        operator: command.operator,
        eventId: "original",
        question: {
          ...command.question,
          answer: { text: "clarify", kind: "clarification", at: command.at },
        },
      }),
      async apply() {
        throw Error("closed decision was written again");
      },
    };
    // when: a retry repeats or contradicts the recorded clarification
    const replay = await answerExecutionQuestion(command, port);
    const conflict = await answerExecutionQuestion(
      { ...command, answer: "replace" },
      port,
    );
    // then: only the identical answer reuses the original event
    expect(replay).toMatchObject({
      kind: "answered",
      eventId: "original",
      generation: 2,
    });
    expect(conflict).toEqual({
      kind: "rejected",
      reason: "conflicting-decision",
    });
  });

  it.each([
    { answerKind: "requirement-change", open: true },
    { answerKind: "clarification", open: false },
  ])(
    "rejects a bare $answerKind without the approved plan and chain",
    async ({ answerKind, open }) => {
      // given: a flat answer claims a generation without the approved question
      const bare = {
        runId: "run",
        planRef: "plan",
        owner: "owner",
        actor: "owner",
        proof: "proof",
        expectedVersion: 1,
        questionId: "q",
        generation: 2,
        storedGeneration: 2,
        answer: "clarify",
        answerKind,
        open,
      };
      const port: AnswerPort = {
        recordedAnswer() {
          throw Error("bare answer reached lookup");
        },
        async apply() {
          throw Error("bare answer reached storage");
        },
      };
      // when: the caller submits that answer
      const result = await answerExecutionQuestion(bare, port);
      // then: decoding rejects it before any effect
      expect(result).toEqual({ kind: "rejected", reason: "invalid-command" });
    },
  );
});

it("rejects a question without a trusted plan before notification", async () => {
  // given: a question with no approved state or claim
  const bare = {
    runId: "run",
    planRef: "plan",
    owner: "owner",
    actor: "owner",
    proof: "proof",
    expectedVersion: 1,
    questionId: "q",
    generation: 2,
    priorGeneration: 1,
    affectedIds: ["A"],
    consequence: "blocked",
    recommendation: "clarify",
    existingOpen: false,
  };
  // when: the caller requests a persisted question
  const result = await askExecutionQuestion(bare, {
    async apply() {
      throw Error("bare question reached storage");
    },
  });
  // then: no notification can be authorized
  expect(result).toEqual({ kind: "rejected", reason: "invalid-command" });
});
