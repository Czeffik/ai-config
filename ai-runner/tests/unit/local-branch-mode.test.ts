import { expect, test } from "vitest";
import { deliverLocal } from "../../src/domain/local.js";
import {
  analysis,
  cleanReview,
  implementation,
  localFixture,
  newTest,
  plan,
  requirement,
  source,
  tests,
} from "./local-fixture.js";

test("the approved branch workflow exposes the reviewed plan and checks a combined change", async () => {
  // given: a coherent task with its dependent test
  const reviewed = {
    ...plan,
    tasks: [{ ...plan.tasks[0]!, files: [source, newTest] }],
  };
  const f = localFixture([
    analysis,
    reviewed,
    cleanReview,
    { ...implementation, edits: [...implementation.edits, ...tests.edits] },
    cleanReview,
  ]);
  // when: the owner approves the reviewed scope
  const result = await deliverLocal(requirement, {
    ...f.ports,
    branch: {
      rationale: () => "Verify lookup",
      reviewed: (review) => expect(review).toEqual(cleanReview),
    },
    approve: async (plan, review) => {
      expect(review).toEqual(cleanReview);
      return f.ports.approve(plan);
    },
  });
  // then: prompts describe actual custody and deliver one reviewed change
  expect(result.kind).toBe("ready");
  expect(result.checks).toHaveLength(1);
  expect(
    f.requests
      .filter((r) => r.role !== "analyst")
      .every((r) => r.prompt.includes("Only the runner records")),
  ).toBe(true);
});
