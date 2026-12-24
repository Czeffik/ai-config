import { describe, expect, it } from "vitest";
import { selectAction } from "../../../src/domain/delivery/action.js";
import {
  askExecutionQuestion,
  answerExecutionQuestion,
} from "../../../src/domain/delivery/questions.js";

describe("independent work during an execution question", () => {
  it("keeps A blocked when an answer lacks a verified plan", async () => {
    // given: A is blocked by a persisted question, B depends on A, C is independent
    let open = false;
    const apply = async () => {
      if (open) return { kind: "conflict" as const };
      open = true;
      return { kind: "recorded" as const };
    };
    const identity = {
      runId: "run",
      planRef: "plan",
      owner: "owner",
      actor: "owner",
      proof: "proof",
      expectedVersion: 1,
      questionId: "q",
      generation: 1,
    };
    expect(
      (
        await askExecutionQuestion(
          {
            ...identity,
            priorGeneration: 0,
            affectedIds: ["A"],
            consequence: "blocked",
            recommendation: "clarify",
            existingOpen: false,
          },
          { apply },
        )
      ).kind,
    ).toBe("rejected");
    open = true;
    const cards = [
      {
        id: "A",
        dependsOn: [],
        blocked: true,
        recorded: false,
        definesContract: false,
      },
      {
        id: "B",
        dependsOn: ["A"],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
      {
        id: "C",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
    ];
    const base = {
      runId: "run",
      planRef: "plan",
      reviewedPlanRef: "plan",
      approvedPlanRef: "plan",
      owner: "owner",
      observedOwner: "owner",
      expectedHead: "head",
      observedHead: "head",
      uncertain: false,
      phase: "implementing",
    };
    expect(selectAction({ ...base, cards })).toEqual({
      kind: "claim",
      cardId: "C",
    });
    cards[2]!.recorded = true;
    expect(selectAction({ ...base, cards }).kind).toBe("waiting");
    expect(selectAction({ ...base, cards }).kind).toBe("waiting");
    // when: the owner answers the same generation
    const answer = await answerExecutionQuestion(
      {
        ...identity,
        storedGeneration: 1,
        answer: "clarify",
        answerKind: "clarification",
        open,
      },
      {
        recordedAnswer: () => null,
        apply: async () => {
          open = false;
          return { kind: "recorded" };
        },
      },
    );
    expect(answer.kind).toBe("rejected");
    expect(open).toBe(true);
    expect(selectAction({ ...base, cards }).kind).toBe("waiting");
  });
});
