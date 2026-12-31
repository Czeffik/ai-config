import { expect, it } from "vitest";
import { driveTask } from "../../src/domain/project-flow.js";
import { taskHarness } from "../fixtures/project-flow.js";
import { edit, plannedTask, review } from "../fixtures/project-task.js";

it.each([
  { kind: "unknown" },
  { kind: "ready", reason: "Conflicting outcome" },
  { kind: "refused", reason: "" },
  { kind: "refused", reason: "token=synthetic-secret" },
])("stops safely on malformed readiness evidence %j", async (response) => {
  // given: an approved writer and an invalid response from its checker
  const task = plannedTask({
    phase: "implementing",
    approval: "operator",
    tree: "base",
  });
  const h = taskHarness([edit, review]);
  const replies = [response];
  // when: readiness cannot be established
  const out = await driveTask(task, {
    ...h.ports,
    checkReadiness: async () => {
      if (!replies.length) throw Error("Unexpected automatic retry.");
      return JSON.parse(JSON.stringify(replies.pop()));
    },
  });
  // then: only a fixed diagnostic can reach the journal
  const reason = "Project check readiness could not be verified.";
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      pending: null,
      stop: reason,
      history: [{ event: "stopped", evidence: reason }],
    },
  });
  expect(h.roles).toEqual([]);
  expect(h.effects).toEqual([]);
});

it.each([
  {
    phase: "test-draft",
    role: "testDrafter",
    previousRoles: [],
    answers: [{ draft: "Exercise invalid input" }, edit, review],
    checks: [true, true],
  },
  {
    phase: "implementing",
    role: "implementer",
    previousRoles: [],
    answers: [edit, review],
    checks: [true, true],
  },
  {
    phase: "correcting",
    role: "corrector",
    previousRoles: ["implementer"],
    answers: [edit, edit, review],
    checks: [true, false, true],
  },
])(
  "stops before $role when checks are unavailable and resumes the same phase",
  async ({ phase, role, previousRoles, answers, checks }) => {
    // given: an approved task with completed setup by the time the target role is due
    const task = plannedTask({ phase: "approved", approval: "operator" });
    const project = {
      ...task.project,
      setup: [["prepare"]],
      timeoutSeconds: 37,
      testDraft: phase === "test-draft",
    };
    const h = taskHarness([...answers], [...checks]);
    const reason = "The approved local checker image is unavailable.";

    // when: readiness refuses the target role
    const first = await driveTask(
      { ...task, project },
      {
        ...h.ports,
        checkReadiness: async (request) => {
          const ready = await h.ports.checkReadiness(request);
          return h.states.at(-1)?.phase === phase
            ? { kind: "refused", reason }
            : ready;
        },
      },
    );

    // then: only a stop record is added and the approved checkpoint is intact
    const checkpoint = h.states.at(-2)!;
    expect(checkpoint).toMatchObject({ phase, setupDone: 1, pending: null });
    const stopped = h.states.at(-1)!;
    expect(first).toEqual({ kind: "changed", task: stopped });
    expect(stopped).toEqual({
      ...checkpoint,
      stop: reason,
      history: [
        ...checkpoint.history,
        { at: expect.any(Number), event: "stopped", evidence: reason },
      ],
    });
    expect(h.roles).toEqual(previousRoles);
    expect(h.readiness.at(-1)).toEqual({
      image: project.environment!.image,
      timeoutSeconds: 37,
    });

    // when: the owner explicitly resumes with Docker available again
    const savedCount = h.states.length;
    const readinessCount = h.readiness.length;
    const resumed = await driveTask(stopped, h.ports);

    // then: it starts at the same role without repeating setup or prior attempts
    expect(h.states[savedCount]).toMatchObject({
      phase,
      pending: role,
      tree: checkpoint.tree,
      calls: checkpoint.calls,
      checks: checkpoint.checks,
      correction: checkpoint.correction,
    });
    expect(h.readiness).toHaveLength(
      readinessCount + (phase === "test-draft" ? 2 : 1),
    );
    expect(h.roles[previousRoles.length]).toBe(role);
    expect(h.effects).toEqual([
      "branch",
      "check",
      ...(phase === "correcting" ? ["edit", "check"] : []),
      "edit",
      "check",
      "commit",
    ]);
    expect(resumed).toMatchObject({
      kind: "changed",
      task: { phase: "ready" },
    });
  },
);

it("does not reserve or send a corrector a tree that changes during readiness", async () => {
  // given: the initial verification fails before correction
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([edit, edit, review], [false, true]);
  let changed = false;

  // when: the tree changes while waiting for the corrector's readiness check
  await expect(
    driveTask(task, {
      ...h.ports,
      checkReadiness: async (request) => {
        const result = await h.ports.checkReadiness(request);
        changed = h.states.at(-1)?.phase === "correcting";
        return result;
      },
      inspect: (t) => {
        const candidate = h.ports.inspect(t);
        return changed
          ? { ...candidate, tree: "changed", diff: "changed" }
          : candidate;
      },
    }),
  ).rejects.toThrow("Candidate changed.");

  // then: the last durable checkpoint predates any correction reservation
  expect(h.states.at(-1)).toMatchObject({ phase: "correcting", pending: null });
  expect(h.roles).toEqual(["implementer"]);
  expect(h.effects).toEqual(["branch", "edit", "check"]);
});

it("requires approval before asking for checker readiness", async () => {
  // given: a writer phase without approval
  const h = taskHarness([]);
  const task = plannedTask({ phase: "implementing", approval: null });
  // when: work is requested
  const out = await driveTask(task, h.ports);
  // then: readiness and writer dispatch both remain forbidden
  expect(out).toMatchObject({
    kind: "rejected",
    reason: expect.stringMatching(/approval/),
  });
  expect(h.readiness).toEqual([]);
  expect(h.roles).toEqual([]);
  expect(h.states).toEqual([]);
});

it.each([
  {
    phase: "implementing",
    maxCalls: 1,
    expected: "implementing",
    reason: /budget/,
  },
  {
    phase: "correcting",
    maxCalls: 16,
    expected: "blocked",
    reason: /evidence/,
  },
] as const)(
  "checks $phase eligibility before asking for readiness",
  async ({ phase, maxCalls, expected, reason }) => {
    // given: insufficient review budget or a correction without verification evidence
    const task = plannedTask({ phase, approval: "operator", tree: "base" });
    const h = taskHarness([]);
    // when: the owner attempts to continue
    const out = await driveTask(
      { ...task, project: { ...task.project, maxCalls } },
      h.ports,
    );
    // then: the original stop takes precedence over Docker readiness
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: expected,
        pending: null,
        stop: expect.stringMatching(reason),
      },
    });
    expect(h.readiness).toEqual([]);
    expect(h.roles).toEqual([]);
    expect(h.states).toHaveLength(1);
  },
);
