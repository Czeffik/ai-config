import { expect, it } from "vitest";
import { driveTask } from "../../src/domain/project-flow.js";
import {
  decideTask,
  validateProject,
  type Project,
} from "../../src/domain/project-task.js";
import { taskHarness } from "../fixtures/project-flow.js";
import {
  draft,
  edit,
  plannedTask,
  review,
  step,
} from "../fixtures/project-task.js";

const plan = {
  ...draft,
  steps: [step, { ...step, id: "B" }, { ...step, id: "C" }],
};
const detail = {
  approach: "Validate the input.",
  tests: "Exercise the boundary.",
  guidanceIssue: null,
};
const blocked = { ...review, blocking: ["Exercise empty input."] };
const detailedSteps = plan.steps.map((s) => ({
  ...s,
  approach: detail.approach,
  tests: detail.tests,
}));
function planning(settings: Partial<Project>) {
  const task = plannedTask({ phase: "planning", plan: null, review: null });
  return { ...task, project: { ...task.project, ...settings } };
}

it("reuses unchanged details and fits a middle-step revision plus six execution roles in fourteen calls", async () => {
  // given: only the second assignment needs a new test plan
  const revised = {
    ...plan,
    steps: detailedSteps.map((s) =>
      s.id === "B" ? { ...s, tests: "Cover empty input." } : s,
    ),
  };
  const replacement = { ...detail, tests: "Reject empty input." };
  const h = taskHarness([
    plan,
    detail,
    detail,
    detail,
    blocked,
    revised,
    replacement,
    review,
    edit,
    review,
    edit,
    review,
    edit,
    review,
  ]);
  // when: the independent reviewer clears the revised plan
  const out = await driveTask(planning({ maxCalls: 14 }), h.ports);
  // then: only B is detailed again and all three steps are reviewed together
  if (out.kind !== "changed") throw Error();
  expect(out.task).toMatchObject({
    phase: "reviewed",
    review,
    approval: null,
    detailSessions: { A: "2", B: "7", C: "4" },
    plan: {
      steps: [
        detailedSteps[0],
        { ...detailedSteps[1], tests: replacement.tests },
        detailedSteps[2],
      ],
    },
  });
  expect(out.task.calls.map((c) => c.step ?? c.role)).toEqual([
    "planner",
    "A",
    "B",
    "C",
    "planReviewer",
    "planner",
    "B",
    "planReviewer",
  ]);
  const approval = decideTask(out.task, {
    action: "approve",
    actor: "operator",
    ref: out.task.ref,
  });
  expect(h.effects).toEqual([]);
  // when: the owner approves, all three commits finish at the limit
  if (approval.kind !== "changed") throw Error();
  const result = await driveTask(approval.task, h.ports);
  expect(result).toMatchObject({
    kind: "changed",
    task: { phase: "ready", cursor: 3 },
  });
  expect(h.roles).toHaveLength(14);
});

it("reviews a summary-only revision without spending another detail call", async () => {
  // given: all accepted steps remain identical
  const revised = {
    ...plan,
    summary: "Explain the input constraints.",
    steps: detailedSteps,
  };
  const h = taskHarness([
    plan,
    detail,
    detail,
    detail,
    blocked,
    revised,
    review,
  ]);
  // when: the planner revises only the summary
  const out = await driveTask(planning({ maxCalls: 13 }), h.ports);
  // then: the independent review is still mandatory
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "reviewed",
      plan: revised,
      detailSessions: { A: "2", B: "3", C: "4" },
    },
  });
  expect(h.roles.slice(4)).toEqual(["planReviewer", "planner", "planReviewer"]);
});

it.each([
  { maxCalls: 10, commitSubject: "title", reserve: 6 },
  { maxCalls: 13, commitSubject: "draft", reserve: 9 },
] as const)(
  "blocks before the first detail batch when $maxCalls calls cannot cover the plan",
  async ({ maxCalls, commitSubject, reserve }) => {
    // given: the first two details would fit but the full plan would not
    const h = taskHarness([plan]);
    // when: the planner returns three steps
    const out = await driveTask(planning({ maxCalls, commitSubject }), h.ports);
    // then: a revision is needed, with no paid detail or review attempted
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: "blocked",
        stop: expect.stringContaining(`${reserve} for execution`),
      },
    });
    expect(h.roles).toEqual(["planner"]);
    expect(h.effects).toEqual([]);
  },
);

it("keeps all six execution calls when a full revision would cost sixteen starts", async () => {
  // given: Wallet has fourteen starts and all three steps change
  const revised = {
    ...plan,
    steps: plan.steps.map((s) => ({ ...s, tests: "Also test empty input." })),
  };
  const h = taskHarness([plan, detail, detail, detail, blocked, revised]);
  // when: the revision needs another three detail planners and a review
  const out = await driveTask(planning({ maxCalls: 14 }), h.ports);
  // then: stop before spending on any part of the unaffordable batch
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "blocked", stop: expect.stringMatching(/budget.*16.*14/) },
  });
  expect(h.roles).toEqual([
    "planner",
    "detailPlanner",
    "detailPlanner",
    "detailPlanner",
    "planReviewer",
    "planner",
  ]);
  expect(h.effects).toEqual([]);
});

it("allows planning without an execution recipe", async () => {
  // given: the owner has only configured enough calls to plan and review
  const task = planning({});
  const h = taskHarness([draft, review]);
  // when: there is no image or check to approve yet
  const out = await driveTask(
    { ...task, project: validateProject({ maxCalls: 2 })! },
    h.ports,
  );
  // then: review can still finish
  expect(out).toMatchObject({ kind: "changed", task: { phase: "reviewed" } });
  expect(h.roles).toEqual(["planner", "planReviewer"]);
});

it("declines an automatic revision that would spend the mandatory reserve", async () => {
  // given: a first pass fits exactly, excluding optional drafts
  const h = taskHarness([plan, detail, detail, detail, blocked]);
  // when: the review requires a new plan and fresh independent review
  const out = await driveTask(
    planning({
      maxCalls: 11,
      commitSubject: "draft-or-title",
      testDraft: true,
    }),
    h.ports,
  );
  // then: even the next planner would consume the reserve
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      review: blocked,
      stop: expect.stringContaining("budget"),
    },
  });
  expect(h.roles).toHaveLength(5);
});

it("reserves the required subject and allows an exactly affordable approval", async () => {
  // given: no optional work fits
  const h = taskHarness([draft, review]);
  // when: the complete plan fits five calls
  const out = await driveTask(
    planning({ maxCalls: 5, commitSubject: "draft" }),
    h.ports,
  );
  // then: approval uses the same lower bound
  if (out.kind !== "changed") throw Error();
  expect(
    decideTask(out.task, {
      action: "approve",
      actor: "operator",
      ref: out.task.ref,
    }),
  ).toMatchObject({ kind: "changed", task: { phase: "approved" } });
  expect(h.roles).toEqual(["planner", "planReviewer"]);
});
