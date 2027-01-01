import { expect, it } from "vitest";
import { driveTask } from "../../src/domain/project-flow.js";
import {
  decideTask,
  validateProject,
  type ProjectTask,
} from "../../src/domain/project-task.js";
import { taskHarness } from "../fixtures/project-flow.js";
import { draft, plannedTask, review, step } from "../fixtures/project-task.js";

const service = "src/main/java/desk/domain/WalletService.java";
const cli = "src/main/java/desk/interfaces/Cli.java";
const tests = "src/test/java/SubmissionTests.java";
const immutable = "src/test/java/PublicChecks.java";
const policy = {
  files: ["README.md"],
  trees: ["src/main/java", "src/test/java"].map((root) => ({
    root,
    extension: ".java",
  })),
  readOnly: ["TASK.md", immutable],
};
const assignment = (id: string, files: string[], dependsOn: string[] = []) => ({
  ...step,
  id,
  files,
  dependsOn,
  scope: [{ files, subjects: ["code" as const] }],
});
const domain = assignment("domain", [service, cli, tests]);
const integration = assignment(
  "integration",
  [cli, tests, "README.md"],
  ["domain"],
);
const plan = { ...draft, steps: [domain, integration] };
const detail = {
  approach: "Use a recording port.",
  tests: "Verify isolated decisions.",
  guidanceIssue: null,
};
const conflict = {
  approach: "Blocked.",
  tests: "Blocked.",
  guidanceIssue: {
    kind: "assignment",
    obligation: "Observe the exact CLI command and count.",
    evidence:
      "The final service cannot be controlled through a recording port.",
    predecessor: "domain",
    path: service,
  },
};
const activationConflict = {
  ...conflict,
  guidanceIssue: {
    kind: "assignment",
    obligation: "Defer CLI activation until integration owns the command.",
    evidence:
      "This step must leave the CLI inactive until the test gate exists.",
    predecessor: null,
    path: cli,
  },
};
const corrected = {
  ...detail,
  approach: "Allow a recording service in the first step.",
  tests: "Check the command and its call count.",
};
const revision = {
  ...plan,
  steps: [{ ...domain, approach: corrected.approach }, integration],
};

function start(parallel = 2) {
  const t = plannedTask({
    phase: "planning",
    plan: null,
    review: null,
    guidanceDigest: null,
  });
  return {
    ...t,
    project: { ...t.project, maxCalls: 14, parallel, editPolicy: policy },
  };
}

it.each([1, 2])(
  "recovers a Wallet assignment conflict at parallelism %i without granting authority",
  async (parallel) => {
    // given: the serial detail also mistakes the README for the only editable file
    const issue = {
      ...conflict,
      guidanceIssue: {
        ...conflict.guidanceIssue,
        evidence:
          conflict.guidanceIssue.evidence +
          (parallel === 1 ? " Only README seems editable." : ""),
      },
    };
    const h = taskHarness([
      plan,
      detail,
      issue,
      revision,
      corrected,
      corrected,
      review,
    ]);
    // when: the first two details expose a missing predecessor contract
    const out = await driveTask(start(parallel), h.ports);
    // then: only the root planner changes the assignment and the new plan goes through review
    expect(h.roles).toEqual([
      "planner",
      "detailPlanner",
      "detailPlanner",
      "planner",
      "detailPlanner",
      "detailPlanner",
      "planReviewer",
    ]);
    expect(h.peak()).toBe(parallel);
    const retry = h.states.filter((t) => t.pending === "planner")[1]!;
    expect(retry.feedback.join(" ")).toContain(issue.guidanceIssue.evidence);
    for (const fact of [
      "integration",
      "domain",
      service,
      issue.guidanceIssue.obligation,
    ])
      expect(retry.feedback.join(" ")).toContain(fact);
    expect(retry.detailSessions).toEqual({});
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: "reviewed",
        approval: null,
        planRound: 1,
        pending: null,
        stop: null,
        detailSessions: { domain: "5", integration: "6" },
      },
    });
    expect(h.effects).toEqual([]);
  },
);

it.each([1, 2])(
  "collects both technical findings before one root revision at parallelism %i",
  async (parallel) => {
    const h = taskHarness([
      plan,
      activationConflict,
      conflict,
      revision,
      corrected,
      corrected,
      review,
    ]);

    const out = await driveTask(start(parallel), h.ports);

    expect(h.roles).toEqual([
      "planner",
      "detailPlanner",
      "detailPlanner",
      "planner",
      "detailPlanner",
      "detailPlanner",
      "planReviewer",
    ]);
    expect(h.peak()).toBe(parallel);
    const retry = h.states.filter((t) => t.pending === "planner")[1]!;
    for (const issue of [
      activationConflict.guidanceIssue,
      conflict.guidanceIssue,
    ])
      expect(retry.feedback.join(" ")).toContain(issue.evidence);
    expect(retry.detailSessions).toEqual({});
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: "reviewed",
        approval: null,
        planRound: 1,
        detailSessions: { domain: "5", integration: "6" },
      },
    });
    expect(h.effects).toEqual([]);
  },
);

it.each([1, 2])(
  "keeps new findings when a later step repeats its conflict at parallelism %i",
  async (parallel) => {
    // given: the second draft exposes a new conflict before the old one repeats
    const t = start(parallel);
    const h = taskHarness([
      plan,
      detail,
      conflict,
      revision,
      activationConflict,
      conflict,
      plan,
      corrected,
      corrected,
      review,
    ]);

    const out = await driveTask(
      { ...t, project: { ...t.project, planRevisions: 2, maxCalls: 20 } },
      h.ports,
    );

    // then: a repeat cannot erase progress already made in this draft
    expect(out).toMatchObject({
      kind: "changed",
      task: { phase: "reviewed", planRound: 2, approval: null },
    });
    const retry = h.states.filter((s) => s.pending === "planner")[2]!;
    expect(retry.feedback).toEqual([
      expect.stringContaining(conflict.guidanceIssue.evidence),
      expect.stringContaining(activationConflict.guidanceIssue.evidence),
    ]);
  },
);

it("resumes collection after the first batch settles without replaying either step", async () => {
  const docs = assignment("docs", ["README.md"]);
  const revised = {
    ...revision,
    steps: [
      { ...docs, approach: detail.approach, tests: detail.tests },
      ...revision.steps,
    ],
  };
  const h = taskHarness([
    { ...plan, steps: [docs, ...plan.steps] },
    detail,
    activationConflict,
    conflict,
    revised,
    corrected,
    corrected,
    review,
  ]);
  const digest = new Map<string, string>();
  const ports = {
    ...h.ports,
    digest: (value: string) => {
      if (!digest.has(value)) digest.set(value, `digest-${digest.size}`);
      return digest.get(value)!;
    },
  };

  await expect(
    driveTask(start(), {
      ...ports,
      save: (task) => {
        ports.save(task);
        if (task.history.at(-1)?.event === "detailPlanner")
          throw Error("Interrupted after saving the batch.");
      },
    }),
  ).rejects.toThrow("Interrupted after saving the batch.");
  const checkpoint: ProjectTask = JSON.parse(JSON.stringify(h.states.at(-1)));
  const booking = checkpoint.history.at(-2)!.evidence as {
    resource: string;
    head: string;
    ref: string;
  };
  expect(checkpoint).toMatchObject({
    phase: "detailing",
    pending: null,
    planRound: 0,
    detailSessions: { docs: "2" },
    detailConflicts: [
      {
        resource: booking.resource,
        head: booking.head,
        ref: booking.ref,
        step: "domain",
        sessionId: "3",
        issue: activationConflict.guidanceIssue,
      },
    ],
  });
  expect(checkpoint.ref).not.toBe(booking.ref);
  expect(h.roles).toEqual(["planner", "detailPlanner", "detailPlanner"]);

  const out = await driveTask(checkpoint, ports);

  const retry = h.states.filter((t) => t.pending === "planner")[1]!;
  expect(
    retry.calls.slice(1).map(({ step, sessionId }) => [step, sessionId]),
  ).toEqual([
    ["docs", "2"],
    ["domain", "3"],
    ["integration", "4"],
  ]);
  expect(retry.feedback).toHaveLength(2);
  expect(retry.detailConflicts).toEqual([]);
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "reviewed",
      planRound: 1,
      detailSessions: { docs: "2", domain: "6", integration: "7" },
    },
  });
  expect(h.roles.at(-1)).toBe("planReviewer");
  expect(h.effects).toEqual([]);
});

it("waits for a third detail and invalidates accepted details affected by the earlier conflict", async () => {
  const flow = assignment("flow", ["README.md"], ["integration"]);
  const steps = [domain, integration, flow];
  // Even if the new draft repeats accepted text, evidence tied to the old
  // prerequisite cannot be reused for it or for its transitive dependents.
  const next = [
    { ...domain, approach: detail.approach, tests: detail.tests },
    integration,
    { ...flow, approach: detail.approach, tests: detail.tests },
  ];
  const h = taskHarness([
    { ...plan, steps },
    detail,
    conflict,
    detail,
    { ...revision, steps: next },
    corrected,
    corrected,
    corrected,
    review,
  ]);

  const t = start();
  const out = await driveTask(
    { ...t, project: { ...t.project, maxCalls: 15 } },
    h.ports,
  );

  const retry = h.states.filter((t) => t.pending === "planner")[1]!;
  expect(retry.calls.slice(1).map(({ step, error }) => [step, error])).toEqual([
    ["domain", null],
    ["integration", "Assignment conflict for step integration."],
    ["flow", null],
  ]);
  expect(retry.detailSessions).toEqual({});
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "reviewed",
      planRound: 1,
      detailSessions: { domain: "6", integration: "7", flow: "8" },
    },
  });
  expect(h.effects).toEqual([]);
});

it.each([0, 3])(
  "stops on the exact failed batch without collecting another detail when %i revisions are allowed",
  async (planRevisions) => {
    const h = taskHarness([
      plan,
      activationConflict,
      conflict,
      revision,
      activationConflict,
    ]);
    const t = start(1);

    const out = await driveTask(
      { ...t, project: { ...t.project, planRevisions } },
      h.ports,
    );

    if (out.kind !== "changed") throw Error(out.reason);
    const task = out.task;
    const sessionId = planRevisions ? "5" : "2";
    const [reserved, settled, stopped] = task.history.slice(-3);
    const booking = reserved!.evidence as { resource: string; ref: string };
    expect(task).toMatchObject({
      phase: "blocked",
      planRound: Number(planRevisions > 0),
      pending: null,
      review: null,
      approval: null,
      stop: expect.stringMatching(/^Assignment conflict for step domain\./u),
    });
    expect(h.roles).toHaveLength(Number(sessionId));
    expect(task.calls.at(-1)).toMatchObject({
      role: "detailPlanner",
      step: "domain",
      sessionId,
      error: "Assignment conflict for step domain.",
    });
    expect(reserved).toMatchObject({
      event: "reserved",
      evidence: {
        pending: "detailPlanner",
        head: task.base,
        roles: [{ step: "domain" }],
      },
    });
    expect(settled).toMatchObject({
      event: "detailPlanner",
      evidence: [activationConflict],
    });
    expect(stopped).toMatchObject({
      event: "stopped",
      evidence: {
        reason: task.stop,
        resource: booking.resource,
        ref: booking.ref,
        head: task.head,
        sessions: [{ step: "domain", sessionId }],
      },
    });
    expect((await driveTask(task, h.ports)).kind).toBe("rejected");
    expect(h.effects).toEqual([]);
  },
);

it("stops collection when the budget cannot cover the remaining detail and revision", async () => {
  const h = taskHarness([plan, activationConflict]);
  const t = start(1);

  const out = await driveTask(
    { ...t, project: { ...t.project, maxCalls: 8 } },
    h.ports,
  );

  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      planRound: 0,
      detailSessions: {},
      pending: null,
      stop: expect.stringMatching(
        /Need at least 9 starts including 4 for execution/u,
      ),
    },
  });
  expect(h.roles).toEqual(["planner", "detailPlanner"]);
  expect(h.effects).toEqual([]);
});

it("does not recycle transitive details when the earlier contract changes", async () => {
  // given: two direct and indirect dependents, and one independent assignment
  const steps = [
    domain,
    integration,
    assignment("flow", [tests], ["integration"]),
    assignment("docs", ["README.md"]),
  ];
  const next = steps.map((s) => ({
    ...s,
    approach: detail.approach,
    tests: detail.tests,
  }));
  next[0] = { ...next[0]!, approach: corrected.approach };
  const h = taskHarness([
    { ...draft, steps },
    detail,
    detail,
    detail,
    detail,
    { ...review, blocking: ["Change the contract."] },
    { ...draft, steps: next },
    corrected,
    corrected,
    corrected,
    review,
  ]);
  const t = start();
  // when: only the first step changes
  const out = await driveTask(
    { ...t, project: { ...t.project, maxCalls: 20 } },
    h.ports,
  );
  // then: only the independent assignment can keep its receipt
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "reviewed",
      detailSessions: { domain: "8", integration: "9", flow: "10", docs: "5" },
    },
  });
});

it.each([0, 1, 3])(
  "stops a repeated technical failure within %i revisions",
  async (planRevisions) => {
    // given: a revision fails to address the same conflict
    const h = taskHarness([
      plan,
      detail,
      conflict,
      revision,
      corrected,
      conflict,
    ]);
    const t = start();
    // when: there is no revision allowance or no progress
    const out = await driveTask(
      { ...t, project: { ...t.project, planRevisions } },
      h.ports,
    );
    // then: a verified stop identifies the failing step and cannot be blindly resumed
    if (out.kind !== "changed") throw Error();
    expect(out.task).toMatchObject({
      phase: "blocked",
      pending: null,
      review: null,
      approval: null,
      stop: expect.stringMatching(/assignment.*integration/i),
    });
    expect(out.task.history.at(-1)).toMatchObject({
      event: "stopped",
      evidence: {
        reason: out.task.stop,
        sessions: [
          { step: "domain", sessionId: planRevisions ? "5" : "2" },
          { step: "integration", sessionId: planRevisions ? "6" : "3" },
        ],
      },
    });
    expect(h.roles).toHaveLength(planRevisions ? 6 : 3);
    expect((await driveTask(out.task, h.ports)).kind).toBe("rejected");
    expect(h.effects).toEqual([]);
  },
);

it("reserves review and execution before attempting another planner", async () => {
  // given: 8 starts can cover only the original two-step plan
  const h = taskHarness([plan, detail, conflict]);
  const t = start();
  // when: three calls leave only the minimum reviewer and execution budget
  const out = await driveTask(
    { ...t, project: { ...t.project, maxCalls: 8 } },
    h.ports,
  );
  // then: the extra planner never starts
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "blocked", stop: expect.stringMatching(/budget/i) },
  });
  expect(h.roles).toHaveLength(3);
});

for (const other of [
  "invalid",
  "guidance",
  "owner",
  "partial",
  "incomplete",
] as const) {
  it.each([
    [2, true],
    [2, false],
    [1, true],
  ] as const)(
    `does not replan over ${other} at parallelism %i (conflict settles first %s)`,
    async (parallel, first) => {
      // given: a conflict and another detail that cannot be accepted
      const otherAnswer =
        other === "invalid"
          ? {}
          : other === "guidance"
            ? { ...detail, guidanceIssue: "Two mandatory rules conflict." }
            : other === "owner"
              ? {
                  ...detail,
                  guidanceIssue: {
                    kind: "owner",
                    question: "Which behavior should take precedence?",
                  },
                }
              : other === "incomplete"
                ? { ...detail, tests: "INCOMPLETE" }
                : detail;
      const h = taskHarness([
        plan,
        ...(parallel === 1
          ? [activationConflict, otherAnswer]
          : [otherAnswer, conflict]),
      ]);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // when: the two sessions settle in either order
      const out = await driveTask(start(parallel), {
        ...h.ports,
        ask: async (...args) => {
          const reply = await h.ports.ask(...args);
          if (!args[1].step) return reply;
          const reporting =
            args[1].step.id === (parallel === 1 ? "domain" : "integration");
          if (reporting === first) release();
          else await gate;
          return !reporting && other === "partial"
            ? { ...reply, partial: "Uncertain effect." }
            : reply;
        },
      });
      // then: higher priority stops survive and neither review nor an edit starts
      expect(h.roles).toHaveLength(3);
      expect(out).toMatchObject({
        kind: "changed",
        task: {
          pending: other === "partial" ? "detailPlanner" : null,
          stop: expect.stringMatching(
            {
              partial: /uncertain/i,
              invalid: /invalid/i,
              guidance: /guidance/i,
              owner: /owner decision/i,
              incomplete: /incomplete/i,
            }[other],
          ),
        },
      });
      expect(h.effects).toEqual([]);
    },
  );
}

it.each(["owner", "guidance"])(
  "preserves %s alongside a malformed sibling and refuses resume",
  async (kind) => {
    // given: two independent stops in the same reservation
    const guidanceIssue =
      kind === "owner"
        ? { kind, question: "Which behavior wins?" }
        : "Missing required guidance.";
    const h = taskHarness([plan, {}, { ...detail, guidanceIssue }]);
    // when: one answer is invalid and the other needs human intervention
    const out = await driveTask(start(), h.ports);
    // then: a client failure cannot authorize reopening the blocked decision
    if (out.kind !== "changed") throw Error();
    expect(out.task.phase).toBe("blocked");
    expect(out.task.stop).toMatch(/invalid/i);
    expect(out.task.stop?.toLowerCase()).toContain(kind);
    expect((await driveTask(out.task, h.ports)).kind).toBe("rejected");
    expect(h.roles).toHaveLength(3);
  },
);

it.each([
  {},
  { predecessor: "other" },
  { path: "../unsafe" },
  { predecessor: null, path: null },
])("rejects malformed technical evidence %j", async (override) => {
  // given: unknown, unsafe or incomplete targets
  const h = taskHarness([
    plan,
    detail,
    {
      ...conflict,
      guidanceIssue: Object.keys(override).length
        ? { ...conflict.guidanceIssue, ...override }
        : {},
    },
  ]);
  // when: an invalid issue is submitted
  const out = await driveTask(start(), h.ports);
  // then: there is no automatic revision
  expect(out).toMatchObject({
    kind: "changed",
    task: { stop: expect.stringMatching(/invalid/i) },
  });
  expect(h.roles).toHaveLength(3);
});

it("returns all forbidden edits and missing check inputs before spending on details", async () => {
  // given: the proposed first assignment treats an immutable observation as an edit
  const t = start();
  const h = taskHarness([
    {
      ...plan,
      steps: [
        assignment("domain", [service, immutable, "outside.txt"]),
        integration,
      ],
    },
    revision,
    corrected,
    corrected,
    review,
  ]);
  const environment = t.project.environment!;
  const suite = {
    ...environment.suites[0]!,
    requiredFiles: [immutable, tests],
  };
  // when: a trusted rule allows README and Java except read-only paths
  const out = await driveTask(
    {
      ...t,
      project: {
        ...t.project,
        environment: { ...environment, suites: [suite] },
      },
    },
    {
      ...h.ports,
      baseFiles: () => (path) => path === immutable,
    },
  );
  // then: no detail session was spent on the protected file
  const feedback = h.states
    .filter((s) => s.pending === "planner")[1]!
    .feedback.join(" ");
  for (const file of [immutable, "outside.txt", tests])
    expect(feedback).toContain(file);
  expect(h.roles).toEqual([
    "planner",
    "planner",
    "detailPlanner",
    "detailPlanner",
    "planReviewer",
  ]);
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "reviewed", approval: null },
  });
});

it.each([
  immutable,
  immutable.toLowerCase(),
  "src/main/java/.internal/A.java",
  "src/main/java2/F.java",
  "src/test/java/A.txt",
  "TASK.md",
])("blocks forbidden edit %s before review and approval", async (file) => {
  // given: a matching project recipe but no edit authority for the proposed path
  const denied = { ...plan, steps: [assignment("domain", [file])] };
  const t = start();
  const h = taskHarness([denied, denied]);
  // when: even the replacement assignment asks for the forbidden edit
  const out = await driveTask(t, h.ports);
  // then: neither fresh calls nor a stale reviewed plan can grant access
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "blocked", stop: expect.stringContaining(file) },
  });
  expect(h.roles).toEqual(["planner", "planner"]);
  const prior = plannedTask({ project: t.project, plan: denied });
  expect(
    decideTask(prior, { action: "approve", actor: "operator", ref: prior.ref })
      .kind,
  ).toBe("rejected");
  expect(h.effects).toEqual([]);
});

it("accepts only explicit path policies with safe exact paths and literal suffixes", () => {
  expect(validateProject({ editPolicy: policy })).toMatchObject({
    editPolicy: policy,
  });
  for (const editPolicy of [
    { ...policy, files: ["../invalid"] },
    { ...policy, trees: [{ root: "src", extension: "*" }] },
    { ...policy, readOnly: [".git/config"] },
    { ...policy, files: ["README.md", "README.md"] },
  ]) {
    expect(validateProject({ editPolicy })).toBeNull();
  }
});
