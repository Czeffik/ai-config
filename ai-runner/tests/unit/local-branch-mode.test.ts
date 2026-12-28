import { expect, test } from "vitest";
import {
  deliverLocalFeature,
  type Plan,
  type Review,
} from "../../src/domain/local-feature-delivery.js";
import {
  analysis,
  cleanReview,
  failing,
  implementation,
  initialFiles,
  localFixture,
  newTest,
  passing,
  plan,
  requirement,
  source,
  tests,
} from "./local-branch-fixture.js";

const nextSource = "src/LookupResult.java";
const nextTest = "test/LookupResultTest.java";
const reviewedPlan = {
  ...plan,
  tasks: [
    { ...plan.tasks[0]!, files: [source, newTest] },
    {
      id: "result",
      summary: "Describe the lookup result and test it",
      files: [nextSource, nextTest],
      contextFiles: [],
      dependsOn: ["lookup"],
    },
  ],
};
const firstChange = {
  ...implementation,
  edits: [...implementation.edits, ...tests.edits],
};
const secondChange = {
  summary: "Described lookup results and tested them",
  edits: [
    { path: nextSource, content: "class LookupResult {}" },
    { path: nextTest, content: "class LookupResultTest {}" },
  ],
};
const finding = {
  priority: "must-fix",
  location: `${source}:1`,
  issue: "The result must be initialized.",
  fix: "Initialize the result in the lookup.",
} as const;
const blocked = { findings: [finding], risks: [] };
const fix = {
  summary: "Initialized the lookup result",
  edits: [
    { path: source, content: "class Orders { int lookup() { return 2; } }" },
  ],
};

function branchFixture(
  steps: readonly unknown[],
  checks = [passing],
  approval = true,
  approvedPlan: Plan = reviewedPlan,
) {
  const f = localFixture([analysis, approvedPlan, cleanReview, ...steps], {
    approve: approval,
    checks,
  });
  const beginnings: [string, string | null][] = [];
  const cumulativeReviews: Review[] = [];
  return {
    ...f,
    beginnings,
    cumulativeReviews,
    ports: {
      ...f.ports,
      branch: {
        begin(taskId: string, fixOf: string | null) {
          beginnings.push([taskId, fixOf]);
          f.effects.push(`begin ${taskId}`);
        },
        rationale: () => "Verify lookup",
        reviewed: () => f.effects.push("reviewed"),
        cumulative: () => {
          f.effects.push("cumulative");
          return {
            diff: `Committed changes\n${f.ports.diff()}`,
            check: passing,
          };
        },
        reopen: () => f.effects.push("reopen"),
        final: (review: Review) => {
          f.effects.push("final");
          cumulativeReviews.push(review);
        },
      },
      approve: async (
        plan: Parameters<typeof f.ports.approve>[0],
        review: Review,
      ) => {
        expect(review).toEqual(cleanReview);
        return f.ports.approve(plan);
      },
    },
  };
}

test("branch tasks are checked and independently reviewed before dependants start", async () => {
  // given: two coherent tasks with dependent tests and ordered dependencies
  const f = branchFixture([
    firstChange,
    cleanReview,
    secondChange,
    cleanReview,
    cleanReview,
  ]);

  // when: the owner approves the reviewed scope
  const result = await deliverLocalFeature(requirement, f.ports);

  // then: each task is accepted before the next and a separate review covers the committed changes
  expect(result.kind).toBe("ready");
  expect(result.checks).toHaveLength(2);
  expect(f.beginnings).toEqual([
    ["lookup", null],
    ["result", null],
  ]);
  expect(f.effects.slice(4)).toEqual([
    "begin lookup",
    "implementer",
    "apply",
    "check",
    "codeReviewer",
    "reviewed",
    "begin result",
    "implementer",
    "apply",
    "check",
    "codeReviewer",
    "reviewed",
    "cumulative",
    "codeReviewer",
    "final",
  ]);
  const second = f.requests.find((request) => request.taskId === "result")!;
  expect(second.prompt).toContain(firstChange.edits[0]!.content);
  expect(second.prompt).toContain(firstChange.edits[1]!.content);
  expect(f.requests.at(-1)?.prompt).toContain("Committed changes");
  expect(
    f.requests
      .filter((r) => r.role !== "analyst")
      .every((r) => r.prompt.includes("Only the runner records")),
  ).toBe(true);
});

test("a declined plan leaves branch assignments and checks untouched", async () => {
  // given: a reviewed plan the owner declines
  const f = branchFixture([], [passing], false);

  // when: the branch workflow requests approval
  const result = await deliverLocalFeature(requirement, f.ports);

  // then: no task starts
  expect(result).toMatchObject({
    kind: "stopped",
    summary: "The reviewed plan was declined.",
  });
  expect(f.effects).toEqual(["analyst", "planner", "planReviewer", "approve"]);
});

test("a failed check can only be corrected inside the active assignment", async () => {
  // given: a failed first test and a correction that attempts to edit a later task
  const f = branchFixture([firstChange, cleanReview, secondChange], [failing]);

  // when: the runner requests correction
  const result = await deliverLocalFeature(requirement, f.ports);

  // then: the later edit batch is rejected and no dependant is released
  expect(result).toMatchObject({ kind: "stopped", corrections: [] });
  expect(f.beginnings).toEqual([["lookup", null]]);
  expect(f.batches).toEqual([firstChange.edits]);
  expect(f.cumulativeReviews).toEqual([]);
});

test("one cumulative finding in an approved task gets a bounded child fix and a fresh cumulative review", async () => {
  // given: passing increments with a material finding in the cumulative review
  const f = branchFixture([
    firstChange,
    cleanReview,
    secondChange,
    cleanReview,
    blocked,
    fix,
    cleanReview,
    cleanReview,
  ]);

  // when: the workflow corrects the accepted lookup task
  const result = await deliverLocalFeature(requirement, f.ports);

  // then: the fix is independently checked and reviewed before reviewing the new cumulative diff
  expect(result).toMatchObject({
    kind: "ready",
    corrections: [{ files: [source] }],
  });
  expect(result.checks).toHaveLength(3);
  expect(f.beginnings).toEqual([
    ["lookup", null],
    ["result", null],
    ["lookup", "lookup"],
  ]);
  expect(f.cumulativeReviews).toEqual([blocked, cleanReview]);
  expect(f.effects.slice(-10)).toEqual([
    "final",
    "begin lookup",
    "corrector",
    "apply",
    "check",
    "codeReviewer",
    "reviewed",
    "cumulative",
    "codeReviewer",
    "final",
  ]);
});

test.each([
  { findings: [finding, { ...finding, location: nextTest }], risks: [] },
  { findings: [{ ...finding, location: "Unknown requirement" }], risks: [] },
])(
  "cumulative findings outside one mapped task stop before a child fix",
  async (review) => {
    // given: an unresolved finding with crossed or unknown path scope
    const f = branchFixture([
      firstChange,
      cleanReview,
      secondChange,
      cleanReview,
      review,
    ]);

    // when: the cumulative reviewer reports the finding
    const result = await deliverLocalFeature(requirement, f.ports);

    // then: the blocked result is retained and no fix starts
    expect(result).toMatchObject({ kind: "stopped", corrections: [] });
    expect(result.summary).toContain("Replan");
    expect(f.beginnings).toEqual([
      ["lookup", null],
      ["result", null],
    ]);
    expect(f.cumulativeReviews).toEqual([review]);
    expect(f.effects.at(-1)).toBe("reopen");
  },
);

test("pre-commit corrections and child fixes use the same remaining allowance", async () => {
  // given: the first increment consumes one correction and the cumulative review keeps blocking
  const f = branchFixture([
    firstChange,
    blocked,
    fix,
    cleanReview,
    secondChange,
    cleanReview,
    blocked,
    implementation,
    cleanReview,
    blocked,
  ]);

  // when: one further correction is attempted against the recorded tree
  const result = await deliverLocalFeature(requirement, f.ports);

  // then: a second child fix is disallowed and the latest blocked review is recorded
  expect(result.kind).toBe("stopped");
  expect(result.corrections).toHaveLength(2);
  expect(result.checks).toHaveLength(4);
  expect(f.beginnings).toEqual([
    ["lookup", null],
    ["result", null],
    ["lookup", "lookup"],
  ]);
  expect(f.cumulativeReviews).toEqual([blocked, blocked]);
});

test("an incomplete scoped edit batch stops before testing or releasing a dependant", async () => {
  // given: an approved test path omitted by the first assignment
  const f = branchFixture([implementation]);

  // when: the first candidate is checked for completeness
  const result = await deliverLocalFeature(requirement, f.ports);

  // then: missing dependent tests cannot advance the assignment
  expect(result).toMatchObject({ kind: "stopped", checks: [] });
  expect(result.summary).toContain("missing changes");
  expect(f.beginnings).toEqual([["lookup", null]]);
  expect(f.effects).not.toContain("check");
});

test("a cumulative correction cannot revert the last production change since the baseline", async () => {
  // given: a verified one-task branch and a proposed fix restoring the original production bytes
  const f = branchFixture(
    [
      firstChange,
      cleanReview,
      blocked,
      { ...fix, edits: [{ path: source, content: initialFiles[source] }] },
    ],
    [passing],
    true,
    { ...reviewedPlan, tasks: [reviewedPlan.tasks[0]!] },
  );

  // when: the runner compares the child candidate with the original baseline
  const result = await deliverLocalFeature(requirement, f.ports);

  // then: the child is not checked or recorded and the blocking review stays visible
  expect(result).toMatchObject({
    kind: "stopped",
    summary:
      "The candidate has no Java production source changes from the original baseline.",
  });
  expect(result.checks).toHaveLength(1);
  expect(f.effects.filter((effect) => effect === "reviewed")).toHaveLength(1);
  expect(f.cumulativeReviews).toEqual([blocked]);
});
