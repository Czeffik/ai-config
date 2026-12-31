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

it("fits an end-to-end single-planner plan and preserves review and owner approval", async () => {
  // given: six calls cover two writers and two code reviews after planning
  const twoSteps = { ...plan, steps: plan.steps.slice(0, 2) };
  const h = taskHarness([twoSteps, review, edit, review, edit, review]);
  // when: the single planner drafts the two complete assignments
  const out = await driveTask(
    planning({ planningMode: "single", maxCalls: 6 }),
    h.ports,
  );
  // then: review sees the complete draft and there are no detail receipts or effects
  if (out.kind !== "changed") throw Error(out.reason);
  expect(out.task).toMatchObject({
    phase: "reviewed",
    approval: null,
    plan: twoSteps,
  });
  expect(out.task.detailSessions).toStrictEqual({});
  expect(h.roles).toEqual(["planner", "planReviewer"]);
  expect(h.effects).toEqual([]);
  expect(await driveTask(out.task, h.ports)).toMatchObject({
    kind: "rejected",
  });
  // when: the owner approves the exact reviewed plan
  const approval = decideTask(out.task, {
    action: "approve",
    actor: "operator",
    ref: out.task.ref,
  });
  if (approval.kind !== "changed") throw Error(approval.reason);
  const result = await driveTask(approval.task, h.ports);
  // then: the approved plan uses the preserved reserve
  expect(result).toMatchObject({
    kind: "changed",
    task: { phase: "ready", cursor: 2, detailSessions: {} },
  });
  expect(h.roles).toEqual([
    "planner",
    "planReviewer",
    "implementer",
    "codeReviewer",
    "implementer",
    "finalReviewer",
  ]);
});

it("will not dispatch a detail planner from an unexpected single-mode checkpoint", async () => {
  // given: a single-mode snapshot in a phase reserved for detailed planning
  const task = plannedTask({ phase: "detailing", plan, review: null });
  const h = taskHarness([]);
  // when: the operator resumes that snapshot
  const result = await driveTask(
    { ...task, project: { ...task.project, planningMode: "single" } },
    h.ports,
  );
  // then: the runner refuses automatic work before any launch or mutation
  expect(result).toMatchObject({ kind: "rejected", reason: /planning mode/ });
  expect(h.roles).toEqual([]);
  expect(h.states).toEqual([]);
});

it("blocks single planning before independent review if execution would exceed the budget", async () => {
  // given: two assignments with only four calls left after the planner
  const h = taskHarness([{ ...plan, steps: plan.steps.slice(0, 2) }]);
  // when: four calls must remain after the review
  const result = await driveTask(
    planning({ planningMode: "single", maxCalls: 5 }),
    h.ports,
  );
  // then: review and execution have not started
  expect(result).toMatchObject({
    kind: "changed",
    task: { phase: "blocked", stop: expect.stringMatching(/budget.*6.*5/) },
  });
  expect(h.roles).toEqual(["planner"]);
  expect(h.effects).toEqual([]);
});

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
  {
    maxCalls: 13,
    commitSubject: "draft",
    reserve: 9,
    planningMode: "detailed",
  },
] as const)(
  "blocks before the first detail batch when $maxCalls calls cannot cover the plan",
  async ({ maxCalls, commitSubject, reserve, planningMode }) => {
    // given: the first two details would fit but the full plan would not
    const h = taskHarness([plan]);
    // when: the planner returns three steps
    const out = await driveTask(
      planning({
        maxCalls,
        commitSubject,
        ...(planningMode ? { planningMode } : {}),
      }),
      h.ports,
    );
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

const complete = "Check valid and invalid input.".padStart(4000, "x");
const incomplete = {
  ...detail,
  approach: " then verify the".padStart(3999, "x"),
};

it("repairs only the unfinished field and keeps a complete 4000-character sibling", async () => {
  // given: A ends with a complete sentence and B ends mid-instruction
  const h = taskHarness([
    plan,
    { ...detail, tests: complete },
    incomplete,
    detail,
    {
      ...detail,
      approach: "Verify the response.",
      tests: "Unrelated replacement".padStart(4000, "x"),
    },
    review,
  ]);
  // when: the complete plan and one repair fit exactly
  const out = await driveTask(planning({ maxCalls: 12, parallel: 3 }), h.ports);
  // then: only B needs another session and the independent review sees all results
  if (out.kind !== "changed") throw Error();
  expect(out.task.calls.map((c) => c.step ?? c.role)).toEqual([
    "planner",
    "A",
    "B",
    "C",
    "B",
    "planReviewer",
  ]);
  expect(out.task.calls[2]!.error).toMatch(/incomplete.*B.*approach/i);
  expect(out.task).toMatchObject({
    phase: "reviewed",
    detailSessions: { A: "2", B: "5", C: "4" },
    plan: {
      steps: [
        { tests: complete },
        { approach: "Verify the response.", tests: detail.tests },
        detailedSteps[2],
      ],
    },
  });
  expect(h.states.find((s) => s.pending === "planReviewer")?.plan).toEqual(
    out.task.plan,
  );
  expect(h.effects).toEqual([]);
});

it("repairs a self-reported incomplete generation separately from missing instructions", async () => {
  // given: the model marked its remaining tests blocked by its own cutoff
  const cut = {
    ...incomplete,
    tests: "Blocked: approach field incomplete.",
    guidanceIssue: "The generated approach is incomplete.",
  };
  const h = taskHarness([plan, cut, detail, detail, detail, review]);
  // when: the other assignments remain usable
  const out = await driveTask(planning({ parallel: 3 }), h.ports);
  // then: the response is replaced in full without an owner question
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "reviewed", plan: { steps: detailedSteps } },
  });
  expect(h.roles).toHaveLength(6);
});

it.each([
  { maxCalls: 11, tries: 1 },
  { maxCalls: 14, tries: 2 },
])(
  "blocks an incomplete detail after $tries attempts without touching the execution reserve",
  async ({ maxCalls, tries }) => {
    // given: A keeps returning an unfinished test instruction
    const cut = { ...detail, tests: " and assert that,".padStart(4000, "x") };
    const h = taskHarness([plan, cut, detail, detail, cut]);
    // when: either the next call would exceed the reserve or the repair fails
    const out = await driveTask(planning({ maxCalls, parallel: 3 }), h.ports);
    // then: keep the successful siblings but never send an incomplete plan for review
    if (out.kind !== "changed") throw Error();
    expect(out.task).toMatchObject({
      phase: "blocked",
      pending: null,
      review: null,
      stop: expect.stringMatching(/incomplete.*A.*tests/i),
      detailSessions: { B: "3", C: "4" },
    });
    expect(h.roles).toHaveLength(3 + tries);
    expect(out.task.history.at(-1)).toMatchObject({
      event: "stopped",
      evidence: out.task.stop,
    });
    expect(h.roles).not.toContain("planReviewer");
    expect((await driveTask(out.task, h.ports)).kind).toBe("rejected");
  },
);

it("does not override a guidance stop or a partial effect with an automatic repair", async () => {
  // given: an incomplete response accompanies a real instruction conflict
  const conflict = {
    ...incomplete,
    guidanceIssue: "The project guide is incomplete.",
  };
  for (const partial of [false, true]) {
    const h = taskHarness([plan, conflict, incomplete, detail]);
    // when: a sibling finishes last
    const out = await driveTask(planning({ parallel: 3 }), {
      ...h.ports,
      ask: async (...args) => {
        const turn = await h.ports.ask(...args);
        return partial && args[1].step?.id === "A"
          ? { ...turn, partial: "Uncertain effect." }
          : turn;
      },
    });
    // then: no automatic retry
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: "detailing",
        pending: partial ? "detailPlanner" : null,
        stop: partial
          ? "Uncertain effect."
          : expect.stringMatching(/guidance/i),
      },
    });
    expect(h.roles).toHaveLength(4);
  }
});

it.each([{}, { ...detail, tests: "INCOMPLETE" }])(
  "never resubmits a settled failed repair on resume",
  async (failed) => {
    // given: an explicit incomplete marker and one unusable follow-up
    const h = taskHarness([
      plan,
      { ...detail, tests: "INCOMPLETE" },
      detail,
      detail,
      failed,
    ]);
    // when: the first repair settles
    const out = await driveTask(planning({ parallel: 3 }), h.ports);
    // then: only a revision can start more work
    if (out.kind !== "changed") throw Error();
    expect(out.task).toMatchObject({
      phase: "blocked",
      pending: null,
      stop: expect.stringMatching(/repair failed/i),
    });
    expect((await driveTask(out.task, h.ports)).kind).toBe("rejected");
    expect(h.roles).toEqual([
      "planner",
      "detailPlanner",
      "detailPlanner",
      "detailPlanner",
      "detailPlanner",
    ]);
  },
);

const launcher = "src/test/java/SubmissionTests.java";
const publicChecks = "src/test/java/PublicChecks.java";
const withLauncher = {
  ...step,
  files: [launcher],
  scope: [{ files: [launcher], subjects: ["code" as const] }],
};
const deferred = {
  ...plan,
  steps: [step, plan.steps[1]!, { ...withLauncher, id: "C" }],
};
const feasible = { ...plan, steps: [withLauncher, ...plan.steps.slice(1)] };

function walletPlan() {
  const environment = plannedTask().project.environment!;
  const suite = environment.suites[0]!;
  return planning({
    maxCalls: 14,
    scope: withLauncher.scope,
    checks: [
      ["check.sh", "public"],
      ["check.sh", "submitted"],
    ],
    environment: {
      ...environment,
      suites: [
        { ...suite, id: "public", requiredFiles: [publicChecks] },
        { ...suite, id: "submitted", requiredFiles: [launcher] },
      ],
    },
  });
}

it("returns a missing submitted check input to the planner before any detail or review", async () => {
  // given: the pinned starter provides only the public probe input
  const h = taskHarness([deferred, feasible, detail, detail, detail, review]);
  const ports = {
    ...h.ports,
    guidance: () => ({
      kind: "verified" as const,
      digest: "instructions",
      hasBaseFile: (path: string) => path === publicChecks,
    }),
  };
  // when: only the revised plan assigns the mandatory launcher from step one
  const out = await driveTask(walletPlan(), ports);
  // then: only the feasible plan was detailed and reviewed
  expect(h.roles).toEqual([
    "planner",
    "planner",
    "detailPlanner",
    "detailPlanner",
    "detailPlanner",
    "planReviewer",
  ]);
  expect(h.states.filter((t) => t.pending === "planner")[1]?.feedback).toEqual([
    expect.stringMatching(/step A.*submitted.*SubmissionTests.java/i),
  ]);
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "reviewed",
      planRound: 1,
      plan: { steps: [{ files: [launcher] }, { id: "B" }, { id: "C" }] },
    },
  });
  expect(h.effects).toEqual([]);
});

it("blocks a repeated infeasible plan even when the recipe hints include the file", async () => {
  // given: neither draft grants edit authority soon enough
  const h = taskHarness([deferred, deferred]);
  // when: automatic revisions are exhausted
  const out = await driveTask(walletPlan(), {
    ...h.ports,
    guidance: () => ({
      kind: "verified",
      digest: "instructions",
      hasBaseFile: (path: string) => path === publicChecks,
    }),
  });
  // then: no fabricated review, automatic approval or worktree
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      review: null,
      approval: null,
      stop: expect.stringMatching(/step A.*submitted.*SubmissionTests.java/i),
    },
  });
  expect(h.roles).toEqual(["planner", "planner"]);
  expect(h.effects).toEqual([]);
});

it("revises after restored guidance exposes a missing input on resume", async () => {
  // given: guidance preflight stopped the original draft before dispatch
  const task = walletPlan();
  const h = taskHarness([feasible, detail, detail, detail, review]);
  // when: the pinned guidance is available on resume
  const out = await driveTask(
    {
      ...task,
      plan: deferred,
      phase: "detailing",
      guidanceDigest: null,
      stop: "Missing guidance.",
    },
    {
      ...h.ports,
      guidance: () => ({
        kind: "verified",
        digest: "instructions",
        hasBaseFile: (path: string) => path === publicChecks,
      }),
    },
  );
  // then: the previous stop no longer prevents revision or review
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "reviewed", stop: null },
  });
  expect(h.roles[0]).toBe("planner");
});

it("accepts literal check inputs and rejects unsafe or ambiguous paths", () => {
  // given: a suite names exact candidate paths
  const { environment, checks } = walletPlan().project;
  // when: the recipe is loaded
  expect(validateProject({ environment, checks })?.environment).toEqual(
    environment,
  );
  // then: unsafe and ambiguous paths cannot enter the reference
  for (const requiredFiles of [
    ["../launcher"],
    ["/abs"],
    ["*.java"],
    [".git/index"],
    ["src./launcher"],
    ["src/launcher."],
    [launcher, launcher],
  ]) {
    const suite = { ...environment!.suites[0], requiredFiles };
    expect(
      validateProject({
        checks: [["test"]],
        environment: { ...environment, suites: [suite] },
      }),
    ).toBeNull();
  }
});
