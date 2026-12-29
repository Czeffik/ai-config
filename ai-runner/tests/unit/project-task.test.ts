import { expect, it } from "vitest";
import {
  validateProject,
  validateDraft,
  nextBatch,
  decideTask,
} from "../../src/domain/project-task.js";
import { draft, plannedTask, step } from "../fixtures/project-task.js";

it("allows planning without check setup and prevents approval without mandatory checks", () => {
  // given: a reviewed draft in a repository without a recipe
  const task = plannedTask({ project: validateProject({})! });
  // when: the operator attempts approval
  const outcome = decideTask(task, {
    action: "approve",
    ref: task.ref,
    actor: "operator",
  });
  // then: no execution authority exists
  expect(outcome).toMatchObject({ kind: "rejected" });
  expect(task.phase).toBe("reviewed");
});

it("binds delegation to the current reviewed revision and invalidates it on revision", () => {
  // given: a reviewed task
  const task = plannedTask();
  // when: approval refers to an old revision
  const stale = decideTask(task, {
    action: "approve",
    ref: "stale",
    actor: "operator",
  });
  // then: no approval
  expect(stale.kind).toBe("rejected");
  // when: explicit delegation names this revision
  const approved = decideTask(task, {
    action: "approve",
    ref: task.ref,
    actor: "delegated",
  });
  // then: the choice stays distinguishable from an operator decision
  expect(approved).toMatchObject({
    kind: "changed",
    task: { phase: "approved", approval: "delegated" },
  });
  if (approved.kind !== "changed") throw Error();
  // when: the owner changes a requirement
  const revised = decideTask(approved.task, {
    action: "revise",
    ref: task.ref,
    text: "Handle invalid UTF-8 too",
    project: task.project,
    team: task.team,
  });
  // then: the prior review and approval no longer authorize implementation
  expect(revised).toMatchObject({
    kind: "changed",
    task: { phase: "planning", approval: null, revision: 2 },
  });
  expect(Object.isFrozen(approved.task)).toBe(true);
});

it.each([
  { checks: [[]] },
  { checks: [[""]] },
  { maxCalls: 0 },
  { parallel: 20 },
  { models: { planner: { model: "x", effort: "unbounded" } } },
  { bogus: true },
])("refuses malformed settings %j", (value) => {
  // when: the project supplies invalid configuration
  const result = validateProject(value);
  // then: the configuration has no authority
  expect(result).toBeNull();
});

it.each([
  "../foreign",
  "/etc/passwd",
  "nested/.git/config",
  "a/*",
  "./file",
  ".ai-runner.json",
])("refuses plan path %s", (path) => {
  // when: the planner requests an unsafe or protected file
  const result = validateDraft({
    ...draft,
    steps: [{ ...step, files: [path] }],
  });
  // then: no executable plan is available
  expect(result).toBeNull();
});

it("only dispatches disjoint independent work before the next dependency", () => {
  // given: two independent steps followed by an integration step
  const steps = [
    step,
    { ...step, id: "B", files: ["other.ts"] },
    { ...step, id: "C", dependsOn: ["A", "B"] },
  ];
  // when: scheduling starts
  const batch = nextBatch(steps, 0, 3);
  // then: dependency order and file ownership limit the concurrent group
  expect(batch.map((s) => s.id)).toEqual(["A", "B"]);
  expect(nextBatch([step, { ...step, id: "B" }], 0, 2)).toEqual([step]);
  expect(validateDraft({ ...draft, steps: [steps[2], step] })).toBeNull();
  expect(validateDraft({ ...draft, steps: [step, step] })).toBeNull();
});
