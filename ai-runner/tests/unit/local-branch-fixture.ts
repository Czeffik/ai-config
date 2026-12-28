import type { Plan } from "../../src/domain/local-types.js";
import {
  localFixture as fixture,
  requirement,
  source,
  contract,
  newTest,
  existingTest,
} from "./local-fixture.js";
export {
  analysis,
  failing,
  initialFiles,
  newTest,
  passing,
  requirement,
  source,
} from "./local-fixture.js";
export const localFixture = fixture<Plan>;
export const plan = {
  goal: requirement,
  acceptanceCriteria: ["Return the order associated with the number."],
  solution: "Add a lookup method and cover it in a test main.",
  tasks: [
    {
      id: "lookup",
      summary: "Implement lookup",
      files: [source],
      contextFiles: [contract, "README.md"],
      dependsOn: [],
    },
    {
      id: "test",
      summary: "Cover lookup",
      files: [newTest, existingTest],
      contextFiles: [],
      dependsOn: ["lookup"],
    },
  ],
  tests: ["Run the existing OrdersTest and the new OrdersLookupTest."],
};
export const cleanReview = { findings: [], risks: [] };
export const blockingReview = {
  findings: [
    {
      priority: "should-fix",
      location: source,
      issue: "Missing an absent-order case.",
      fix: "Cover an unknown order number.",
    },
  ],
  risks: ["No integration test exercises persistence."],
};
export const implementation = {
  summary: "Added lookup",
  edits: [
    { path: source, content: "class Orders { int lookup() { return 1; } }" },
  ],
};
export const tests = {
  summary: "Covered lookup",
  edits: [{ path: newTest, content: "class OrdersLookupTest {}" }],
};
