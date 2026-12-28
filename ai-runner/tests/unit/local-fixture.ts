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
export const criteria = [
  {
    id: "later-value",
    priority: "nice-to-have",
    duplicateKey: null,
    decision: "deferred",
    location: null,
    evidence: "Keep the agreed lookup scope.",
    evidencePaths: [],
    risk: "Optional value remains unrealized.",
    trigger: "Revisit when search requirements change.",
  },
  {
    id: "later-style",
    priority: "nitpick",
    duplicateKey: null,
    decision: "deferred",
    location: null,
    evidence: "Preserve the existing API names.",
    evidencePaths: [],
    risk: "Cosmetic inconsistency remains.",
    trigger: "Revisit when this API changes.",
  },
];
export const author = { criteria, responses: [] };
export const draft = (
  plan: unknown,
  fields: { criteria?: unknown; responses?: unknown } = {},
) => ({ ...(plan as object), ...author, ...fields });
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
  objective: {
    user: "Orders clerk",
    hypothesis: "An indexed lookup finds the stored order.",
    observableSuccess: "An order can be retrieved by its number.",
    failureCost: "The clerk cannot process the selected order.",
    minimumEvidence: "A test main exercises successful and missing orders.",
    mandatoryConstraints: ["Preserve existing assertions."],
    authorizedMilestone: "Inspection of the agreed lookup change.",
  },
  releaseOnly: [],
  demonstration: null,
};
export const cleanReview = {
  findings: [],
  risks: [],
  rechecks: [],
  confirmations: [],
};
export const blockingReview = {
  ...cleanReview,
  findings: [
    {
      id: "missing-order",
      duplicateKey: "missing-order-case",
      priority: "must-fix",
      kind: "observed-failure",
      severity: "major",
      basis: "requirement",
      support: null,
      rule: "The lookup must preserve missing order behavior.",
      trigger: "A clerk looks up an unknown order number.",
      consequence: "The wrong order may be returned.",
      evidence: "The candidate only specifies successful lookup.",
      verification: "Check the missing-order case explicitly.",
      milestone: "inspection",
      milestoneReason: "The clerk must be able to distinguish a missing order.",
      location: source,
      issue: "Missing an absent-order case.",
      fix: "Cover an unknown order number.",
    },
  ],
  risks: ["No integration test exercises persistence."],
};
export const implementation = {
  ...author,
  summary: "Added lookup",
  edits: [
    { path: source, content: "class Orders { int lookup() { return 1; } }" },
  ],
};
export const tests = {
  ...author,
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
export const fixedMissingOrder = {
  id: "missing-order",
  decision: "fixed",
  evidence: "Handle an absent lookup.",
  verification: "The missing-order case is covered.",
};
export const resolvedMissingOrder = {
  ...cleanReview,
  rechecks: [
    {
      id: "missing-order",
      decision: "resolved",
      evidence: "Observed the missing-order path.",
      verification: "Checked the supplied candidate and evidence.",
    },
  ],
};
export const analysis = { summary: "Java application using test mains." };

export function localFixture<P = Plan>(
  steps: readonly unknown[],
  options: { approve?: boolean; checks?: readonly Check[]; files?: Files } = {},
) {
  const baseline = options.files ?? initialFiles;
  let files = { ...baseline };
  const requests: Request[] = [];
  const effects: string[] = [];
  const plans: P[] = [];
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
    approve: async (candidate: P) => {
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
