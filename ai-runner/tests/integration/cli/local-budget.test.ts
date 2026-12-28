import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { reconcileLocalAttempts } from "../../../src/domain/local-budget.js";
import {
  decodeLocalExec,
  runLocalCodex,
} from "../../../src/infrastructure/codex/local.js";
import { bundledRates } from "../../../src/infrastructure/config/api-pricing.js";
import { localCalls } from "../../../src/infrastructure/config/local-calls.js";
import { executeLocalExperiment } from "../../../src/infrastructure/config/local.js";
import {
  localConfiguration,
  localSettings,
} from "../../../src/infrastructure/config/local-settings.js";
import {
  budgetWorkspace,
  combinedLimits,
  roleOverride,
} from "../../fixtures/cli/local-budget.js";
import {
  cleanReview,
  flatImplementation,
  ledger,
  localPolicyPlan,
  localPolicyRepository,
  optionalFinding,
  policies,
  retryTest,
} from "../../fixtures/cli/local-policy.js";

test("previews default and explicit budgets with the real launcher in an empty checkout and home", (context) => {
  // given: a directory outside Git with no credentials, store or checker
  const fixture = budgetWorkspace();
  context.onTestFinished(fixture.dispose);
  const store = join(fixture.home, "never-created");
  fixture.configure({ analyst: roleOverride, limits: combinedLimits });

  // when: observing the default envelope and reading explicit limits
  const plain = fixture.cli("local", "--preview");
  const explicit = fixture.cli(
    "--home",
    store,
    "--json",
    "local",
    "--preview",
    "--settings",
    fixture.settings,
  );

  const execution = [
    "local",
    "--repo",
    ".",
    "--task",
    "Verify lookup.",
    "--settings",
    fixture.settings,
  ];
  const denied = fixture.cli(...execution);
  const unattended = fixture.cli(...execution, "--accept-credit-risk");

  // then: previews describe eligible work without effects or made-up costs
  expect([plain.code, explicit.code]).toEqual([0, 0]);
  expect([plain.stderr, explicit.stderr]).toEqual(["", ""]);
  expect(plain.stdout).toContain("Maximum calls 14");
  expect(plain.stdout).toContain("Elapsed unknown");
  expect(plain.stdout).toContain("Next eligible role analyst");
  expect(plain.stdout).toContain("API-equivalent USD unknown");
  expect(JSON.parse(explicit.stdout)).toMatchObject({
    kind: "local-preview",
    assumptions: { implementationTasks: 4 },
    team: { analyst: roleOverride },
    budget: {
      limits: combinedLimits,
      origins: {
        planRevisions: "settings",
        codeCorrections: "settings",
        maxCalls: "settings",
        maxElapsedSeconds: "settings",
      },
      starts: 0,
      planRevisions: 0,
      codeCorrections: 0,
      plannedTasks: null,
      elapsedSeconds: null,
      nextRole: "analyst",
      maximumCalls: 9,
      remainingCalls: 9,
      usage: { known: { inputTokens: null }, total: { outputTokens: null } },
      price: null,
    },
  });
  expect(denied).toMatchObject({
    code: 1,
    stdout: "",
    stderr: expect.stringContaining("--accept-credit-risk"),
  });
  expect(unattended).toMatchObject({
    code: 1,
    stdout: "",
    stderr: expect.stringContaining("interactive terminal"),
  });
  expect(readdirSync(fixture.home)).toEqual([]);
  expect(readdirSync(fixture.directory)).toEqual([]);
});

test("keeps six role choices and shows defaults for old settings", (context) => {
  // given: a role-only settings file
  const fixture = budgetWorkspace();
  context.onTestFinished(fixture.dispose);
  fixture.configure({ corrector: roleOverride });

  // when: loading the team and previewing the budget
  const team = localSettings(fixture.settings);
  const result = fixture.cli(
    "--json",
    "local",
    "--preview",
    "--settings",
    fixture.settings,
  );

  // then: preserve the old team shape and default per-field origins
  expect(Object.keys(team)).toHaveLength(6);
  expect(team.corrector).toEqual(roleOverride);
  expect(team.implementer).toEqual(localSettings().implementer);
  expect(JSON.parse(result.stdout)).toMatchObject({
    team,
    budget: {
      limits: {
        planRevisions: 1,
        codeCorrections: 2,
        maxCalls: null,
        maxElapsedSeconds: null,
      },
      origins: {
        planRevisions: "default",
        codeCorrections: "default",
        maxCalls: "derived",
        maxElapsedSeconds: "absent",
      },
    },
  });
});

test("refuses unknown, malformed and out-of-range settings before any operational effects", (context) => {
  // given: representative wrong types, malformed numeric values and every upper bound
  const fixture = budgetWorkspace();
  context.onTestFinished(fixture.dispose);
  const invalid = [
    null,
    [],
    "settings",
    { extra: {} },
    { limits: null },
    { limits: [] },
    { limits: { maxCall: 7 } },
    { analyst: { ...roleOverride, surplus: true } },
    ...[4, -1, 0.5, "1", false, null].map((planRevisions) => ({
      limits: { planRevisions },
    })),
    ...[5, -1].map((codeCorrections) => ({ limits: { codeCorrections } })),
    ...[23, -1].map((maxCalls) => ({ limits: { maxCalls } })),
    ...[-1, Number.MAX_SAFE_INTEGER + 1].map((maxElapsedSeconds) => ({
      limits: { maxElapsedSeconds },
    })),
  ];

  // when: resolving each input and sending a nonfinite JSON number to the public launcher
  for (const settings of invalid) {
    fixture.configure(settings);
    expect(() => localSettings(fixture.settings)).toThrow(
      "Invalid local model settings",
    );
  }
  writeFileSync(fixture.settings, '{"limits":{"maxElapsedSeconds":1e999}}');
  const rejected = fixture.cli(
    "--json",
    "local",
    "--preview",
    "--settings",
    fixture.settings,
  );

  // then: no command output, report, session or store results
  expect(rejected).toMatchObject({
    code: 2,
    stdout: "",
    stderr: expect.stringContaining("[usage]"),
  });
  writeFileSync(
    fixture.settings,
    '{"limits":{"maxCalls":1.00000000000000001}}',
  );
  expect(() => localSettings(fixture.settings)).toThrow(
    "Invalid local model settings",
  );
  expect(readdirSync(fixture.home)).toEqual([]);
  expect(readdirSync(fixture.directory)).toEqual([]);
});

test.each([
  [
    {
      planRevisions: 3,
      codeCorrections: 4,
      maxCalls: 22,
      maxElapsedSeconds: Number.MAX_SAFE_INTEGER,
    },
    22,
    [],
  ],
  [{ planRevisions: 0, codeCorrections: 0, maxCalls: 22 }, 8, []],
  [
    { planRevisions: 0, codeCorrections: 0, maxCalls: 0, maxElapsedSeconds: 0 },
    0,
    ["elapsed-limit", "call-limit"],
  ],
] as const)(
  "projects valid numeric edges in preview for %j",
  (limits, maximumCalls, reasons) => {
    // given: a settings file at a boundary
    const fixture = budgetWorkspace();
    try {
      fixture.configure({ limits });

      // when: reading through the real launcher
      const result = fixture.cli(
        "--json",
        "local",
        "--preview",
        "--settings",
        fixture.settings,
      );

      // then: the structural bound and both independent stop reasons remain visible
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout).budget).toMatchObject({
        maximumCalls,
        reasons,
        starts: 0,
      });
    } finally {
      fixture.dispose();
    }
  },
);

const measuredTurn = {
  kind: "observed",
  answer: { summary: "A flat Java checkout." },
  usage: {
    inputTokens: 31,
    cachedInputTokens: 7,
    cacheWriteInputTokens: null,
    outputTokens: 5,
    reasoningOutputTokens: null,
  },
  sessionId: "synthetic-analyst",
  exit: 0,
  signal: null,
} as const;

test("keeps branch roles and rejects inspection limits before allocating a task", (context) => {
  // given: an existing branch settings file with one role override
  const fixture = budgetWorkspace();
  context.onTestFinished(fixture.dispose);
  fixture.configure({ corrector: roleOverride });
  const branch = () => localConfiguration(fixture.settings, "branch");
  expect(branch().team.corrector).toEqual(roleOverride);
  // when: a zero cap would forbid starting a paid role
  fixture.configure({ limits: { maxCalls: 0 } });
  // then: never drop the operator's cap and continue with branch defaults
  expect(branch).toThrow("Omit limits");
  expect(readdirSync(fixture.directory)).toEqual([]);
});

test("keeps the branch answer contract and stops on a failed launch", async (context) => {
  // given: branch role observations are recorded separately from inspection budgets
  const fixture = budgetWorkspace();
  context.onTestFinished(fixture.dispose);
  const exec = vi.fn().mockReturnValueOnce(measuredTurn).mockReturnValueOnce({
    kind: "not-started",
    reason: "Fixture start refused.",
  });
  const roles = localCalls(
    fixture.directory,
    localSettings(),
    bundledRates,
    (choice, prompt, schema, admit) =>
      runLocalCodex(choice, prompt, schema, admit, () => exec),
  );
  const request = {
    role: "analyst",
    taskId: "repository",
    prompt: "Inspect the example.",
    schema: {},
  } as const;
  // when: the first answer is available and the next start fails
  expect(await roles.askBranch(request)).toEqual(measuredTurn.answer);
  await expect(
    roles.askBranch({ ...request, role: "planner" }),
  ).rejects.toThrow("Fixture start refused.");
  // then: the journal keeps both attempts distinct and shows no usage for cancellation
  expect(
    JSON.parse(readFileSync(join(fixture.directory, "calls.json"), "utf8")),
  ).toMatchObject([
    { attemptId: "branch.1", status: "completed", role: "analyst" },
    {
      attemptId: "branch.2",
      status: "not-started",
      role: "planner",
      usage: null,
    },
  ]);
  expect(exec).toHaveBeenCalledTimes(2);
});

for (const deadline of [1000, 1200])
  test(`cancels the provisional start when preparation reaches ${deadline} ms`, async (context) => {
    // given: a one-second limit and an offline launch preparer
    const fixture = localPolicyRepository(`sha256:${"0".repeat(64)}`, "flat");
    context.onTestFinished(fixture.dispose);
    const { directory, team } = fixture.context;
    let now = 100;
    const exec = vi.fn(() => measuredTurn);
    const prepare = vi.fn(() => {
      expect(
        JSON.parse(readFileSync(join(directory, "calls.json"), "utf8")),
      ).toMatchObject([
        { attemptId: "analyst.repository", status: "reserved", start: null },
      ]);
      now = deadline;
      return exec;
    });
    const calls = localCalls(
      directory,
      team,
      bundledRates,
      (choice, prompt, schema, admit) =>
        runLocalCodex(choice, prompt, schema, admit, prepare),
    );

    // when: the reservation is made before preparation and elapsed time reaches the deadline
    const result = await executeLocalExperiment(
      {
        ...fixture.context,
        task: "Verify the retry probe.",
        baseline: { passed: true, output: "fixture baseline" },
        started: 0,
        limits: { maxElapsedSeconds: 1 },
        nowMs: () => now,
      },
      fixture.workspace,
      { ask: vi.fn(), approve: vi.fn(), launchRole: calls.launchRole },
      calls.calls,
    );

    // then: no exec, no consumed start, no usage or worktree mutation
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(exec).not.toHaveBeenCalled();
    expect(result.exit).toBe(1);
    expect(result.data.outcome.budget).toMatchObject({
      starts: 0,
      reasons: ["elapsed-limit"],
      reservation: null,
    });
    expect(result.data.changed).toEqual([]);
    expect(result.data.outcome.attempts).toEqual([
      {
        attemptId: "analyst.repository",
        role: "analyst",
        status: "not-started",
        usageKnown: null,
      },
    ]);
    expect(result.data.calls).toMatchObject([
      {
        status: "not-started",
        start: null,
        usage: null,
        reason: "elapsed-limit",
      },
    ]);
    expect(result.data.totals).toMatchObject({
      inputTokens: null,
      knownUsd: null,
      totalUsd: null,
    });
  });

test("keeps a possible interrupted start and reconciles private attempt and pricing evidence", async (context) => {
  // given: one measured analyst turn and one interrupted planner turn
  const fixture = localPolicyRepository(`sha256:${"0".repeat(64)}`, "flat");
  context.onTestFinished(fixture.dispose);
  const { directory, team } = fixture.context;
  const expectedRate = {
    ...bundledRates[0]!,
    model: team.analyst.model,
    priceDate: new Date().toISOString().slice(0, 10),
    acquiredAt: new Date().toISOString(),
  };
  const exec = vi
    .fn()
    .mockReturnValueOnce(measuredTurn)
    .mockReturnValueOnce(
      decodeLocalExec({
        pid: 123,
        error: Object.assign(new Error("Fixture timeout."), {
          code: "ETIMEDOUT",
        }),
        status: null,
        signal: "SIGKILL",
        stdout: null,
      }),
    );
  const prepare = vi.fn(() => exec);
  const calls = localCalls(
    directory,
    team,
    [expectedRate],
    (choice, prompt, schema, admit) =>
      runLocalCodex(choice, prompt, schema, admit, prepare),
  );
  const approve = vi.fn();

  // when: the second admitted launch has uncertain execution and missing usage
  const result = await executeLocalExperiment(
    {
      ...fixture.context,
      task: "Verify the retry probe.",
      baseline: { passed: true, output: "fixture baseline" },
      started: 0,
      nowMs: () => 10,
    },
    fixture.workspace,
    { ask: vi.fn(), approve, launchRole: calls.launchRole },
    calls.calls,
  );

  // then: stop without another launch and preserve both starts and known subtotals
  expect(exec).toHaveBeenCalledTimes(2);
  expect(approve).not.toHaveBeenCalled();
  expect(result.exit).toBe(1);
  expect(result.data.outcome.budget).toMatchObject({
    starts: 2,
    reasons: ["technical-uncertainty", "missing-usage"],
    usage: {
      known: { inputTokens: 31, outputTokens: 5 },
      total: { inputTokens: null, outputTokens: null },
    },
  });
  expect(result.data.totals).toMatchObject({
    inputTokens: null,
    knownUsd: "0.0003948",
    totalUsd: null,
  });
  const report = JSON.parse(
    readFileSync(join(directory, "report.json"), "utf8"),
  );
  const journal = JSON.parse(
    readFileSync(join(directory, "calls.json"), "utf8"),
  );
  expect(report.calls).toEqual(journal);
  expect(journal).toMatchObject([
    { status: "completed", usageKnown: true },
    { status: "failed", usageKnown: false, signal: "SIGKILL" },
  ]);
  expect(
    report.outcome.attempts.map(
      ({ attemptId, status }: { attemptId: string; status: string }) => ({
        attemptId,
        status,
      }),
    ),
  ).toEqual(
    journal.map(
      ({ attemptId, status }: { attemptId: string; status: string }) => ({
        attemptId,
        status,
      }),
    ),
  );
  const observations = report.outcome.attempts.map((observation: object) => ({
    ...observation,
    runId: "one-private-invocation",
  }));
  expect(
    reconcileLocalAttempts([...observations, observations[0]]),
  ).toMatchObject({ kind: "accepted", starts: 2 });
  expect(
    reconcileLocalAttempts([
      ...observations,
      { ...observations[0], status: "failed" },
    ]),
  ).toEqual({ kind: "conflict" });
  for (const file of [
    "report.json",
    "calls.json",
    "changes.patch",
    "summary.txt",
  ])
    expect(statSync(join(directory, file)).mode & 0o077).toBe(0);
  expect(fixture.workspace.read()[ledger]).toContain(
    "return balance -= cents;",
  );
});

test("keeps verified inspection ready when an optional correction expires during preparation", async (context) => {
  // given: an independently reviewed candidate with one bounded advisory finding
  const fixture = localPolicyRepository(`sha256:${"0".repeat(64)}`, "flat");
  context.onTestFinished(fixture.dispose);
  const { directory, team } = fixture.context;
  const finding = {
    ...optionalFinding,
    priority: "should-fix",
    basis: "bounded-harm",
    milestone: "inspection",
    rule: "Name the rejected retry case for diagnosis.",
    issue: "The test name omits the duplicate retry.",
    kind: "credible-risk",
  };
  const outputs = [
    measuredTurn.answer,
    { ...localPolicyPlan("flat"), ...policies },
    cleanReview,
    flatImplementation(),
    { ...cleanReview, findings: [finding] },
  ];
  let now = 100;
  const exec = vi.fn(() => ({ ...measuredTurn, answer: outputs.shift() }));
  const prepare = vi.fn(() => {
    if (!outputs.length) now = 1000;
    return exec;
  });
  const calls = localCalls(
    directory,
    team,
    [],
    (choice, prompt, schema, admit) =>
      runLocalCodex(choice, prompt, schema, admit, prepare),
  );
  const check = vi.fn(() => ({
    passed: true,
    output: "Synthetic passing check.",
  }));

  // when: the simulated approval takes 300 ms and final admission denies the optional role
  const result = await executeLocalExperiment(
    {
      ...fixture.context,
      task: "Verify the retry probe.",
      baseline: { passed: true, output: "Fixture baseline." },
      started: 0,
      limits: { maxElapsedSeconds: 1 },
      nowMs: () => now,
    },
    { ...fixture.workspace, check },
    {
      launchRole: calls.launchRole,
      approve: async (_plan, presentation) => {
        now += 300;
        return {
          choice: "ordinary",
          planRef: presentation.planRef,
          baselineRef: presentation.baselineRef,
          exclusions: [],
          responses: [],
        };
      },
    },
    calls.calls,
  );

  // then: keep the exact checked tree, approval time and usage of the five launched roles
  expect(prepare).toHaveBeenCalledTimes(6);
  expect(exec).toHaveBeenCalledTimes(5);
  expect(check).toHaveBeenCalledTimes(1);
  expect(result.exit).toBe(0);
  expect(result.data).toMatchObject({
    ready: true,
    approved: true,
    approvalMs: 300,
    changed: [ledger, retryTest],
    outcome: {
      inspectionReady: true,
      budget: {
        starts: 5,
        maximumCalls: 9,
        approvalWaitSeconds: expect.closeTo(0.3),
        reasons: ["elapsed-limit"],
      },
      codeComments: [{ id: finding.id, status: "open" }],
    },
    totals: { inputTokens: 155, outputTokens: 25 },
  });
  expect(result.data.outcome.currentCandidateRef).toBe(
    result.data.outcome.lastVerifiedCandidateRef,
  );
  expect(result.data.calls.at(-1)).toMatchObject({
    role: "corrector",
    status: "not-started",
    usageKnown: null,
  });
});

test("cancels a reservation when exec returned a definite spawn refusal after admission", async (context) => {
  // given: an admitted role with a spawn refusal and no child process
  const fixture = localPolicyRepository(`sha256:${"0".repeat(64)}`, "flat");
  context.onTestFinished(fixture.dispose);
  const { directory, team } = fixture.context;
  const exec = vi.fn(() =>
    decodeLocalExec({
      pid: 0,
      error: Object.assign(new Error("Cannot spawn executable."), {
        code: "ENOENT",
      }),
      status: null,
      signal: null,
      stdout: null,
    }),
  );
  const calls = localCalls(
    directory,
    team,
    [],
    (choice, prompt, schema, admit) =>
      runLocalCodex(choice, prompt, schema, admit, () => exec),
  );

  // when: the prepared launch call is admitted, then the OS refuses to create a process
  const result = await executeLocalExperiment(
    {
      ...fixture.context,
      task: "Verify the retry probe.",
      baseline: { passed: true, output: "Fixture baseline." },
    },
    fixture.workspace,
    { launchRole: calls.launchRole, approve: vi.fn() },
    calls.calls,
  );

  // then: keep the explicit failure and spend no start
  expect(exec).toHaveBeenCalledTimes(1);
  expect(result.exit).toBe(1);
  expect(result.data.outcome.budget).toMatchObject({
    starts: 0,
    reasons: ["pre-launch-failure"],
    reservation: null,
  });
  expect(result.data.calls).toMatchObject([
    {
      attemptId: "analyst.repository",
      status: "not-started",
      start: null,
      usageKnown: null,
      reason: expect.stringContaining("ENOENT"),
    },
  ]);
});

test("charges one failed start for an errored exec with status zero and usable output", async (context) => {
  // given: an admitted analyst whose subprocess reports a buffer error with a complete turn
  const fixture = localPolicyRepository(`sha256:${"0".repeat(64)}`, "flat");
  context.onTestFinished(fixture.dispose);
  const { directory, team } = fixture.context;
  const stdout = [
    { type: "thread.started", thread_id: measuredTurn.sessionId },
    {
      type: "item.completed",
      item: {
        type: "agent_message",
        text: JSON.stringify(measuredTurn.answer),
      },
    },
    {
      type: "turn.completed",
      usage: { input_tokens: 31, cached_input_tokens: 7, output_tokens: 5 },
    },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n");
  const exec = vi.fn(() =>
    decodeLocalExec({
      pid: 123,
      error: Object.assign(new Error("Fixture buffer limit exceeded."), {
        code: "ENOBUFS",
      }),
      status: 0,
      signal: null,
      stdout,
    }),
  );
  const calls = localCalls(
    directory,
    team,
    [],
    (choice, prompt, schema, admit) =>
      runLocalCodex(choice, prompt, schema, admit, () => exec),
  );
  const approve = vi.fn();
  const apply = vi.fn();

  // when: settling the subprocess observation through the real workflow and journal
  const result = await executeLocalExperiment(
    {
      ...fixture.context,
      task: "Verify the retry probe.",
      baseline: { passed: true, output: "Fixture baseline." },
    },
    { ...fixture.workspace, apply },
    { launchRole: calls.launchRole, approve },
    calls.calls,
  );

  // then: preserve observed counters and stop before the planner or an edit
  expect(exec).toHaveBeenCalledTimes(1);
  expect(approve).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
  expect(result.exit).toBe(1);
  expect(result.data.changed).toEqual([]);
  const report = JSON.parse(
    readFileSync(join(directory, "report.json"), "utf8"),
  );
  const journal = JSON.parse(
    readFileSync(join(directory, "calls.json"), "utf8"),
  );
  expect(report.calls).toEqual(journal);
  const observation = {
    attemptId: "analyst.repository",
    role: "analyst",
    status: "failed",
    usageKnown: true,
    usage: measuredTurn.usage,
  };
  expect(journal).toMatchObject([
    { ...observation, exit: 0, sessionId: measuredTurn.sessionId },
  ]);
  expect(report.outcome.attempts).toEqual([observation]);
  expect(report.outcome.budget).toMatchObject({
    starts: 1,
    reasons: ["technical-uncertainty"],
  });
});
