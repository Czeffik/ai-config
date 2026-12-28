import type {
  Check,
  Edit,
  Files,
  Plan,
  Request,
} from "../../src/domain/local.js";

export const source = "src/Orders.java";
export const contract = "src/OrderNumber.java";
export const existingTest = "test/OrdersTest.java";
export const newTest = "test/OrdersLookupTest.java";
export const requirement = "Find an order by number.";
export const initialFiles: Files = {
  [source]: "class Orders {}",
  [contract]: "record OrderNumber(int value) {}",
  [existingTest]: "class OrdersTest {}",
  "README.md": "Run the Java test mains.",
};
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
export const passing: Check = {
  passed: true,
  output: "Observed both test mains pass.",
};
export const failing: Check = {
  passed: false,
  output: "OrdersTest assertion failed.",
};
export const analysis = { summary: "Java application using test mains." };

export function localFixture(
  steps: readonly unknown[],
  options: { approve?: boolean; checks?: readonly Check[]; files?: Files } = {},
) {
  const baseline = options.files ?? initialFiles;
  let files = { ...baseline };
  const requests: Request[] = [];
  const effects: string[] = [];
  const plans: Plan[] = [];
  const batches: (readonly Edit[])[] = [];
  let checkIndex = 0;
  const ports = {
    read: () => ({ ...files }),
    ask: async (request: Request) => {
      effects.push(request.role);
      requests.push(request);
      if (requests.length > steps.length) throw new Error("Unexpected request");
      return steps[requests.length - 1];
    },
    approve: async (candidate: Plan) => {
      effects.push("approve");
      plans.push(candidate);
      return options.approve ?? true;
    },
    apply: (edits: readonly Edit[]) => {
      effects.push("apply");
      batches.push(edits);
      files = {
        ...files,
        ...Object.fromEntries(
          edits.map(({ path, content }) => [path, content]),
        ),
      };
    },
    check: () => {
      effects.push("check");
      return options.checks?.[checkIndex++] ?? passing;
    },
    diff: () =>
      Object.entries(files)
        .filter(([path, content]) => baseline[path] !== content)
        .map(([path, content]) => `diff --git a/${path} b/${path}\n+${content}`)
        .join("\n"),
  };
  return { ports, requests, effects, plans, batches };
}
