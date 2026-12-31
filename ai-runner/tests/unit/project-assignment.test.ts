import { expect, it } from "vitest";
import { driveTask } from "../../src/domain/project-flow.js";
import { decideTask, validateProject } from "../../src/domain/project-task.js";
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
  it.each([true, false])(
    `does not replan over ${other} sibling (conflict first %s)`,
    async (first) => {
      // given: a conflict and a sibling that cannot be accepted
      const h = taskHarness([
        plan,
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
                : detail,
        conflict,
      ]);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // when: the two sessions settle in either order
      const out = await driveTask(start(), {
        ...h.ports,
        ask: async (...args) => {
          const reply = await h.ports.ask(...args);
          if (!args[1].step) return reply;
          const reporting = args[1].step.id === "integration";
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
