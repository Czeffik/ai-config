import { it, expect } from "vitest";
import { driveTask } from "../../src/domain/project-flow.js";
import {
  draft,
  edit,
  plannedTask,
  review,
  step,
} from "../fixtures/project-task.js";
import { taskHarness } from "../fixtures/project-flow.js";

it("returns a question without a review or any worktree effects", async () => {
  // given: an incomplete idea
  const h = taskHarness([
    { ...draft, questions: ["How should invalid input behave?"], steps: [] },
  ]);
  // when: the planner requests a decision
  const out = await driveTask(
    plannedTask({ phase: "planning", plan: null }),
    h.ports,
  );
  // then: it stops at the decision
  expect(out).toMatchObject({ kind: "changed", task: { phase: "questions" } });
  expect(h.roles).toEqual(["planner"]);
  expect(h.effects).toEqual([]);
});

it("details multiple steps separately and re-reviews a corrected plan", async () => {
  // given: the initial independent reviewer finds an omission
  const plan = {
    ...draft,
    steps: [step, { ...step, id: "B", files: ["second.ts"] }],
  };
  const detail = {
    approach: "Check the inputs",
    tests: "Include boundary cases",
  };
  const h = taskHarness([
    plan,
    detail,
    detail,
    { ...review, blocking: ["Missing boundary"] },
    plan,
    detail,
    detail,
    review,
  ]);
  // when: the bounded planning process completes
  const out = await driveTask(
    plannedTask({ phase: "planning", plan: null }),
    h.ports,
  );
  // then: no approval is inferred
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "reviewed", approval: null, planRound: 1 },
  });
  expect(h.roles).toEqual([
    "planner",
    "planner",
    "planner",
    "planReviewer",
    "planner",
    "planner",
    "planner",
    "planReviewer",
  ]);
  expect(h.peak()).toBe(2);
  expect(h.effects).toEqual([]);
});
it("checks each correction and reviews the latest candidate before committing", async () => {
  // given: a test fails and a reviewer then requests another fix
  const h = taskHarness(
    [edit, edit, { ...review, blocking: ["Omission"] }, edit, review],
    [false, true, true],
  );
  // when: the operator executes
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "delegated" }),
    h.ports,
  );
  // then: the full loop reaches inspection only after fresh evidence
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "ready", head: "verified" },
  });
  expect(h.roles).toEqual([
    "implementer",
    "corrector",
    "codeReviewer",
    "corrector",
    "codeReviewer",
  ]);
  expect(h.effects).toEqual([
    "branch",
    "edit",
    "check",
    "edit",
    "check",
    "edit",
    "check",
    "commit",
  ]);
});
it("refuses a second use of a reviewer thread and preserves missing evidence", async () => {
  // given: the reviewer claims the implementation session
  const h = taskHarness([edit, review], [], true);
  // when: executing an approved task
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "operator" }),
    h.ports,
  );
  // then: no commit follows
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "code-review", stop: expect.any(String) },
  });
  expect(h.effects).not.toContain("commit");
});
it("never repeats unresolved effects", async () => {
  // given: a journal opened after a crash
  const h = taskHarness([]);
  // when: a caller requests execution
  const out = await driveTask(
    plannedTask({ phase: "checking", pending: "check" }),
    h.ports,
  );
  // then: the reservation blocks all actions
  expect(out.kind).toBe("rejected");
  expect(h.effects).toEqual([]);
  expect(h.roles).toEqual([]);
});
