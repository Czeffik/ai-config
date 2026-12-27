import { expect, it } from "vitest";
import { selectAction } from "../../../src/domain/delivery/action.js";
import {
  answerExecutionQuestion,
  type AnswerPort,
} from "../../../src/domain/delivery/questions.js";
import type { ExecutionAnswerIntent } from "../../../src/domain/delivery/answers.js";
import {
  clarification,
  h0,
  integrationLookup,
  workflowFixture,
} from "./fixtures.js";

it("keeps A blocked until the owner answers against the verified plan", async () => {
  // given: A is blocked by a stored question, B depends on A and C is independent
  const { input, c, hc } = workflowFixture();
  const command = clarification(
    { ...input, observedHead: hc, links: [c] },
    "A",
    1,
  );
  const writes: ExecutionAnswerIntent[] = [];
  const port: AnswerPort = {
    ...integrationLookup(c),
    recordedAnswer: () => null,
    async apply(intent) {
      writes.push(intent);
      return { kind: "recorded" };
    },
  };
  function nextAction(completed: typeof input.links) {
    const question = writes.at(-1)?.question ?? command.question;
    const head = completed.at(-1)?.commit ?? h0;
    return selectAction({
      runId: input.state.runId,
      planRef: input.planRef,
      reviewedPlanRef: input.planRef,
      approvedPlanRef: input.planRef,
      owner: input.operator,
      observedOwner: input.authority.actor,
      expectedHead: head,
      observedHead: head,
      uncertain: false,
      phase: "implementing",
      cards: input.state.history[0]!.plan.cards.map((card) => ({
        id: card.id,
        dependsOn: card.dependsOn,
        blocked:
          question.answer === null && question.affectedCards.includes(card.id),
        recorded: completed.some((link) => link.cardId === card.id),
        definesContract: card.definesContract ?? false,
      })),
    });
  }
  expect(nextAction([])).toEqual({ kind: "claim", cardId: "C" });
  expect(nextAction([c])).toEqual({ kind: "waiting" });

  // when: the answer names an unverified plan after C completes
  const invalid = await answerExecutionQuestion(
    { ...command, planRef: "other" },
    port,
  );
  // then: the question stays open and neither A nor B can start
  expect(invalid).toEqual({ kind: "rejected", reason: "invalid-state" });
  expect(writes).toEqual([]);
  expect(nextAction([c])).toEqual({ kind: "waiting" });

  // when: the owner answers against the approved plan and the current chain
  const accepted = await answerExecutionQuestion(command, port);
  // then: the persisted answer releases A before its dependent B
  expect(accepted).toMatchObject({
    kind: "answered",
    questionId: "q",
    generation: 1,
  });
  expect(writes).toMatchObject([
    { question: { id: "q", generation: 1, answer: { kind: "clarification" } } },
  ]);
  expect(nextAction([c])).toEqual({ kind: "claim", cardId: "A" });
});
