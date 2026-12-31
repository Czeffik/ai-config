import { expect, it } from "vitest";
import { driveTask } from "../../src/domain/project-flow.js";
import {
  decideTask,
  validateProject,
  type Project,
} from "../../src/domain/project-task.js";
import { taskHarness } from "../fixtures/project-flow.js";
import { draft, plannedTask, review, step } from "../fixtures/project-task.js";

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
function planning(settings: Partial<Project>) {
  const task = plannedTask({ phase: "planning", plan: null, review: null });
  return { ...task, project: { ...task.project, ...settings } };
}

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
