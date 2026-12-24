import { describe, expect, it, vi } from "vitest";
import {
  answerExecutionQuestion,
  type AnswerPort,
} from "../../../src/domain/delivery/questions.js";
const input = () => ({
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
  answerKind: "clarification",
  open: true,
});
describe("execution question", () => {
  it("rejects stale answers and non-owners without effect", async () => {
    const apply = vi.fn(async () => ({ kind: "recorded" as const }));
    for (const change of [
      { generation: 1 },
      { actor: "other" },
      { open: false },
    ])
      expect(
        (
          await answerExecutionQuestion(
            { ...input(), ...change },
            { recordedAnswer: () => null, apply },
          )
        ).kind,
      ).toBe("rejected");
    expect(apply).not.toHaveBeenCalled();
  });
  it("rejects a bare answer without the approved plan and chain", async () => {
    const apply = vi.fn<AnswerPort["apply"]>(async () => ({
      kind: "recorded" as const,
    }));
    expect(
      (
        await answerExecutionQuestion(
          { ...input(), answerKind: "requirement-change" },
          { recordedAnswer: () => null, apply },
        )
      ).kind,
    ).toBe("rejected");
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("recording an execution question", () => {
  it("rejects a question without a trusted plan before notification", async () => {
    const apply = vi.fn<
      import("../../../src/domain/delivery/questions.js").AskPort["apply"]
    >(async () => ({ kind: "recorded" }));
    const { askExecutionQuestion } =
      await import("../../../src/domain/delivery/questions.js");
    const result = await askExecutionQuestion(
      {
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
      },
      { apply },
    );
    expect(result.kind).toBe("rejected");
    expect(apply).not.toHaveBeenCalled();
  });
});
