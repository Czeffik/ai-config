import { guidanceRequests } from "../../src/domain/project-scope.js";
import { decideTask } from "../../src/domain/project-task.js";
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
    steps: [
      step,
      {
        ...step,
        id: "B",
        files: ["second.ts"],
        scope: [{ files: ["second.ts"], subjects: ["code"] }],
      },
    ],
  };
  const detail = {
    guidanceIssue: null,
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

it.each([
  {
    usage: {
      inputTokens: 90,
      cachedInputTokens: 80,
      outputTokens: 10,
      reasoningOutputTokens: 5,
    },
    reason: "token limit",
  },
  { usage: null, reason: "missing usage" },
])(
  "stops before approval or another paid launch at $reason",
  async ({ usage, reason }) => {
    // given: a prior call has consumed exactly the allowed total or lacks measurements
    const h = taskHarness([review]);
    const task = plannedTask();
    const prior = {
      role: "planner" as const,
      step: null,
      requested: task.team.planner,
      sessionId: "prior",
      usage,
      started: 1,
      durationMs: 3,
      error: null,
    };
    const saved = {
      ...task,
      project: { ...task.project, maxTokens: 100 },
      calls: [prior],
    };
    // when: review requires another session
    const out = await driveTask({ ...saved, phase: "plan-review" }, h.ports);
    // then: cached and reasoning tokens are never counted twice and unknown usage cannot open a capped launch
    expect(out).toMatchObject({
      kind: "changed",
      task: { stop: expect.stringContaining(reason) },
    });
    expect(h.roles).toEqual([]);
    expect(h.effects).toEqual([]);
    expect(
      decideTask(saved, {
        action: "approve",
        ref: saved.ref,
        actor: "operator",
      }).kind,
    ).toBe("rejected");
  },
);
it("permits the next launch below the measured limit and lets an in-flight turn finish", async () => {
  // given: input already includes cached tokens
  const h = taskHarness([review]);
  const task = plannedTask();
  const prior = {
    role: "planner" as const,
    step: null,
    requested: task.team.planner,
    sessionId: "prior",
    usage: {
      inputTokens: 90,
      cachedInputTokens: 80,
      outputTokens: 9,
      reasoningOutputTokens: 2,
    },
    started: 1,
    durationMs: 3,
    error: null,
  };
  // when: the independent review begins with one token remaining
  const out = await driveTask(
    {
      ...task,
      project: { ...task.project, maxTokens: 100 },
      calls: [prior],
      phase: "plan-review",
    },
    h.ports,
  );
  // then: it can complete without another call
  expect(out).toMatchObject({ kind: "changed", task: { phase: "reviewed" } });
  expect(h.roles).toEqual(["planReviewer"]);
});

it("resumes a confirmed failed reviewer without repeating the edit or check", async () => {
  // given: the review produced no structured response
  const h = taskHarness([edit, {}, review]);
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const first = await driveTask(task, h.ports);
  expect(first.kind).toBe("changed");
  if (first.kind !== "changed") throw Error();
  expect(first.task).toMatchObject({
    phase: "code-review",
    pending: null,
    stop: expect.any(String),
  });
  // when: a fresh foreground invocation owns the next call
  const resumed = await driveTask(first.task, h.ports);
  // then: it reviews the saved tree again without reapplying the edits
  expect(resumed).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.roles).toEqual(["implementer", "codeReviewer", "codeReviewer"]);
  expect(h.effects).toEqual(["branch", "edit", "check", "commit"]);
});

it("retains a reservation and refuses replay when a role exit is uncertain", async () => {
  // given: an interrupted launch
  const h = taskHarness([]);
  const task = plannedTask({ phase: "planning", plan: null });
  // when: the adapter loses the ability to confirm the stop
  await expect(
    driveTask(task, {
      ...h.ports,
      ask: async () => {
        throw Error("uncertain");
      },
    }),
  ).rejects.toThrow("uncertain");
  // then: the last durable state cannot dispatch or publish a result
  const saved = h.states.at(-1)!;
  expect(saved.pending).toBe("planner");
  expect((await driveTask(saved, h.ports)).kind).toBe("rejected");
  expect(h.roles).toEqual([]);
});

it("stops corrections at the configured ceiling and never commits a failing tree", async () => {
  // given: no correction starts remain
  const h = taskHarness([edit], [false]);
  const task = plannedTask({ phase: "approved", approval: "operator" });
  // when: verification fails
  const out = await driveTask(
    { ...task, project: { ...task.project, corrections: 0 } },
    h.ports,
  );
  // then: a failure does not become an approval
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "correcting", stop: expect.stringMatching(/limit/) },
  });
  expect(h.effects).toEqual(["branch", "edit", "check"]);
  expect(h.roles).toEqual(["implementer"]);
});

it("stops a detail planner's unresolved guidance issue before review", async () => {
  // given: guidance conflicts within a single assignment
  const h = taskHarness([
    {
      approach: "Blocked",
      tests: "Blocked",
      guidanceIssue: "Two equally specific requirements conflict.",
    },
  ]);
  // when: the planner requests resolution
  const out = await driveTask(plannedTask({ phase: "detailing" }), h.ports);
  // then: no dependent role or effect starts
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "detailing", stop: expect.stringMatching(/guidance/i) },
  });
  expect(h.roles).toEqual(["planner"]);
  expect(h.effects).toEqual([]);
});

it("keeps an unresolved author conflict private and applies no edit", async () => {
  // given: an author identifies a conflict even while including edits
  const guidanceIssue = "Two conflicting obligations in the same scope";
  const h = taskHarness([{ ...edit, guidanceIssue }]);
  // when: the author responds
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "delegated" }),
    h.ports,
  );
  // then: only the private evidence includes the explanation
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "implementing",
      stop: "Unresolved guidance. Inspect the private report before continuing.",
    },
  });
  expect(h.states.at(-1)?.history.at(-1)?.evidence).toMatchObject([
    { guidanceIssue },
  ]);
  expect(h.effects).toEqual(["branch"]);
});

it("stops a draft before dependent calls when any planned role lacks guidance", async () => {
  // given: an unreadable author guide for a proposed step
  const h = taskHarness([draft, review]);
  const ports: typeof h.ports = {
    ...h.ports,
    guidance: (t) =>
      t.phase === "planning"
        ? h.ports.guidance(t)
        : {
            kind: "rejected" as const,
            reason: "Role guidance file-limit at src/AGENTS.md",
          },
  };
  // when: the initial planner discovers scope
  const result = await driveTask(
    plannedTask({ phase: "planning", plan: null, guidanceDigest: null }),
    ports,
  );
  // then: review and approval never start
  expect(result).toMatchObject({
    kind: "changed",
    task: {
      phase: "plan-review",
      stop: expect.stringContaining("file-limit"),
      guidanceDigest: null,
    },
  });
  expect(h.roles).toEqual(["planner"]);
  expect(h.effects).toEqual([]);
});

it("refuses a different delivered instruction set before approved work", async () => {
  // given: the recorded plan was approved under different guidance
  const h = taskHarness([edit, review]);
  const task = plannedTask({
    phase: "approved",
    approval: "delegated",
    guidanceDigest: "old",
  });
  // when: a later invocation cannot reproduce that delivery
  const result = await driveTask(task, h.ports);
  // then: it neither allocates a branch nor calls an author
  expect(result).toMatchObject({
    kind: "rejected",
    reason: expect.stringContaining("guidance"),
  });
  expect(h.effects).toEqual([]);
  expect(h.roles).toEqual([]);
});

it("does not require a disabled corrector or an unused detail planner", () => {
  // given: no corrections allowed and exactly one step
  const task = plannedTask();
  // when: the reachable assignments are pinned
  const requests = guidanceRequests({
    ...task,
    project: { ...task.project, corrections: 0 },
  });
  // then: missing instructions for unreachable phases cannot block the plan
  expect(requests.map((r) => r.phase)).toEqual([
    "planning",
    "plan-review",
    "implementing",
    "code-review",
    "committing",
  ]);
});

it.each(["outside path", "missing checks", "changed diff", "missing review"])(
  "denies runner commit preparation with %s",
  async (problem) => {
    // given: a legitimate checked and reviewed checkpoint
    const h = taskHarness([edit, review]);
    await driveTask(
      plannedTask({ phase: "approved", approval: "delegated" }),
      h.ports,
    );
    const saved = h.states.find((t) => t.phase === "committing" && !t.pending)!;
    h.effects.length = 0;
    const replay = {
      ...saved,
      ...(problem === "missing checks" ? { checks: [] } : {}),
      ...(problem === "missing review" ? { reviewedChange: null } : {}),
    };
    const inspect = () => ({
      tree: saved.tree!,
      diff: problem === "changed diff" ? "different" : "diff",
      paths: problem === "outside path" ? ["another.ts"] : step.files,
    });
    // when: resumption no longer has the exact evidence
    const result = await driveTask(replay, {
      ...h.ports,
      digest: (value) => (value === "different" ? "other" : "ref"),
      inspect,
    });
    // then: no Git or additional client effect is reserved
    expect(result).toMatchObject({
      kind: "changed",
      task: {
        phase: "committing",
        pending: null,
        stop: expect.stringMatching(/commit/i),
      },
    });
    expect(h.effects).toEqual([]);
    expect(h.roles).toEqual(["implementer", "codeReviewer"]);
  },
);
