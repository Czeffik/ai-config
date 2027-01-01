import * as codex from "../../../src/infrastructure/codex/project-task.js";
import * as workflow from "../../../src/domain/project-flow.js";
import { decode } from "../../../src/interfaces/cli/cli.js";
import { vi } from "vitest";
import { projectCommand } from "../../../src/infrastructure/config/project.js";
import { observeOperatorIdentity } from "../../../src/infrastructure/config/project-operator-binding.js";
import { it, expect } from "vitest";
import {
  projectCheckpoints,
  replaceTaskSnapshot,
} from "../../fixtures/project-checkpoint.js";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  renameSync,
  cpSync,
  symlinkSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { projectCli } from "../../fixtures/project-cli.js";
import { plannedTask, review, edit } from "../../fixtures/project-task.js";
import { gateRequest, observeGate } from "../../../src/domain/project-gates.js";
import {
  validateProject,
  type ProjectTask,
} from "../../../src/domain/project-task.js";
import { projectLauncher } from "../../fixtures/project-launcher.js";
import {
  loadTask,
  taskWriter,
} from "../../../src/infrastructure/config/project-state.js";

function roleCheckpoint(
  f: ReturnType<typeof projectCli>,
  overrides: Partial<ProjectTask>,
) {
  const base = f.git("rev-parse", "HEAD");
  return plannedTask({
    repo: f.repo,
    base,
    head: base,
    tree: f.git("rev-parse", "HEAD^{tree}"),
    plan: f.plan,
    project: validateProject(f.recipe)!,
    ...overrides,
  });
}

function roleObservation(
  task: ProjectTask,
  event: string,
  evidence: unknown,
  reservation: Record<string, unknown> = {},
) {
  return [
    {
      at: 1,
      event: "reserved",
      evidence: {
        pending: event,
        ref: task.ref,
        head: task.head,
        step: task.cursor,
        tree: task.tree,
        attempt: task.attempt,
        ...reservation,
      },
    },
    { at: 2, event, evidence },
  ];
}

it.for(["codeReviewer", "finalReviewer"] as const)(
  "provides %s inline observations for the corrected tree and earlier versions",
  { timeout: 10_000 },
  (role, { onTestFinished }) => {
    // given: the Wallet correction was checked and the prior finding and response were recorded
    const f = projectCli();
    onTestFinished(f.dispose);
    const planned = roleCheckpoint(f, { phase: "code-review", attempt: 2 });
    const priorTree = planned.tree!;
    const updated = "wallet with failed update regression";
    writeFileSync(join(f.repo, "src/input.ts"), updated);
    f.git("add", "src/input.ts");
    const task = { ...planned, tree: f.git("write-tree") };
    const gate = gateRequest(task, task.project.environment!, task.attempt);
    const earlier = { ...gate, tree: priorTree, attempt: 1 };
    const observation = {
      exit: 0,
      digest: gate.suite!.expectedDigest,
      commandDigest: gate.suite!.commandDigest,
    };
    const current = {
      request: gate,
      argv: gate.argv,
      passed: true,
      exit: 0,
      observation,
      durationMs: 42,
      output: "CHECKS 2 2\nSubmissionTests passed\nSubmissionTests passed",
      logStatus: "available" as const,
    };
    const previous = {
      ...current,
      request: earlier,
      output: "Previous candidate passed",
    };
    const finding = "Cover a failed write to an existing wallet.";
    const correction = "Preserved the wallet when its update fails.";
    const prior = { tree: priorTree, attempt: 1 };
    const history = [
      ...roleObservation(task, "checking", previous, {
        ...prior,
        gate: earlier,
      }),
      ...roleObservation(
        task,
        role,
        [{ ...review, blocking: [finding] }],
        prior,
      ),
      ...roleObservation(
        task,
        "corrector",
        [{ ...edit, summary: correction }],
        prior,
      ),
      ...roleObservation(task, "checking", current, { gate }),
      ...roleObservation(
        task,
        role,
        [{ ...review, blocking: ["Unrelated approved step finding"] }],
        { step: 7 },
      ),
    ];
    f.script([review]);

    // when: the built role adapter submits the current candidate to the synthetic Codex process
    const diff = "+" + updated;
    expect(
      f.turn(
        { ...task, checks: [current], history },
        { role, step: f.plan.steps[0]!, diff },
      ),
    ).toMatchObject({ sessionId: "offline-0" });

    // then: evidence is in the consumed JSON and the reviewer has no workspace content or shell
    const { argv, cwd, entries, prompt } = f.submission(0);
    expect(entries).toEqual([]);
    expect(argv).not.toContain("--sandbox");
    expect(argv.find((arg) => arg.startsWith("permissions="))).toContain(
      JSON.stringify(cwd) + '="read"',
    );
    expect(argv[argv.indexOf("shell_tool") - 1]).toBe("--disable");
    expect(JSON.parse(prompt.split("\n").at(-1)!)).toMatchObject({
      role,
      tree: task.tree,
      candidateDiff: diff,
      currentFiles: { "src/input.ts": updated },
      plan: { criteria: f.plan.criteria },
      assignment: { files: f.plan.steps[0]!.files },
      results: [
        {
          ...current,
          tree: task.tree,
          exitCode: 0,
          attempt: 2,
          verifiedSuites: [gate.suite!.id],
          logStatus: "available",
        },
      ],
      historicalResults: [
        { tree: priorTree, attempt: 1, output: previous.output },
      ],
      discussion: [
        { role, tree: priorTree, response: { blocking: [finding] } },
        {
          role: "corrector",
          tree: priorTree,
          response: { summary: correction },
        },
      ],
    });
    expect(prompt).not.toContain("Unrelated approved step finding");
  },
);

it("keeps corrector proof inline, caps logs and screens unsafe evidence", ({
  onTestFinished,
}) => {
  // given: the latest correction needs an earlier finding, a long check transcript and mixed feedback
  const f = projectCli();
  onTestFinished(f.dispose);
  const task = roleCheckpoint(f, { phase: "correcting", attempt: 1 });
  const check = observeGate(
    gateRequest(task, task.project.environment!, task.attempt),
    {
      exit: 1,
      durationMs: 1,
      output: "",
      logStatus: "available",
      observation: null,
    },
  );
  const secret = "password=private-fixture-value";
  const first = "An earlier finding still requires correction";
  const blocking = [
    first,
    ...Array.from({ length: 10 }, () => "missing case ".repeat(280)),
  ];
  const checks = [
    {
      ...check,
      output: `unsafe log ${"text ".repeat(8000)} ${secret} ${"text ".repeat(8000)}`,
    },
    { ...check, output: `log start\n${"é".repeat(40000)}\nlog end\u202e` },
    { ...check, output: "" },
  ];
  const history = roleObservation(task, "finalReviewer", [
    { ...review, blocking, unknown: { password: "private-fixture-value" } },
  ]);
  const earlierSafeFinding = roleObservation(task, "finalReviewer", [
    { ...review, blocking },
  ]);
  f.script([edit]);

  // when: the built corrector receives the checked candidate and its discussion
  expect(
    f.turn(
      {
        ...task,
        checks,
        feedback: [...blocking, "safe\u202e", secret],
        history: [...earlierSafeFinding, ...history],
      },
      { role: "corrector", step: f.plan.steps[0]! },
    ),
  ).toMatchObject({ sessionId: "offline-0" });

  // then: the full necessary discussion is readable and withheld output never reaches the role
  const { entries, prompt } = f.submission(0);
  expect(entries).toEqual(["AGENTS.md", "src"]);
  expect(prompt).not.toContain("private-fixture-value");
  expect(prompt).not.toContain("\u202e");
  const context = JSON.parse(prompt.split("\n").at(-1)!);
  expect(context.feedback).toEqual([
    ...blocking,
    "safe",
    "[withheld unsafe evidence]",
  ]);
  expect(context.discussion).toMatchObject([
    { response: { blocking } },
    { response: "[withheld unsafe evidence]" },
  ]);
  expect(context.results).toMatchObject([
    { logStatus: "withheld", output: "" },
    { logStatus: "truncated", logExcerptTruncated: true },
    { logStatus: "unavailable", output: "" },
  ]);
  expect(context.results[1].output).toContain("log start");
  expect(context.results[1].output).toContain("log end");
  expect(Buffer.byteLength(context.results[1].output)).toBeLessThanOrEqual(
    6 * 1024,
  );
}, 10_000);

it("keeps recent correction findings when older reviews exceed the prompt budget", ({
  onTestFinished,
}) => {
  // given: earlier verdicts contain long optional risk discussions
  const f = projectCli();
  onTestFinished(f.dispose);
  const finding = "Fix the remaining source defect.";
  const task = roleCheckpoint(f, {
    phase: "correcting",
    attempt: 4,
    feedback: [finding],
  });
  const older = Array.from({ length: 3 }, (_, i) =>
    roleObservation(
      task,
      "finalReviewer",
      [
        {
          ...review,
          risks: Array.from({ length: 20 }, () => "語".repeat(3900)),
        },
      ],
      { attempt: i + 1 },
    ),
  ).flat();
  const recent = roleObservation(task, "finalReviewer", [
    { ...review, blocking: [finding] },
  ]);
  f.script([edit]);
  // when: the role has sufficient space for current obligations
  expect(
    f.turn(
      { ...task, history: [...older, ...recent] },
      { role: "corrector", step: f.plan.steps[0]! },
    ),
  ).toMatchObject({ sessionId: "offline-0" });
  const prompt = f.prompt(0);
  // then: superseded discussion cannot prevent correction
  expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(512 * 1024);
  expect(JSON.parse(prompt.split("\n").at(-1)!)).toMatchObject({
    feedback: [finding],
    discussion: [{ response: { blocking: [finding] } }],
    evidenceOmitted: { discussion: 3 },
  });
}, 10000);

it.for(["title", "draft", "draft-or-title"] as const)(
  "shows the plan reviewer which subjects are known under %s",
  (mode, { onTestFinished }) => {
    // given: two titled steps and the selected recipe policy
    const f = projectCli();
    onTestFinished(f.dispose);
    const first = f.plan.steps[0]!;
    const second = { ...first, id: "B", title: "Handle empty input" };
    const task = roleCheckpoint(f, {
      phase: "plan-review",
      plan: { ...f.plan, steps: [first, second] },
      project: validateProject({
        commitSubject: mode,
        planningMode: "single",
      })!,
    });
    f.script([review]);

    // when: the independent reviewer receives the combined plan
    const turn = f.turn(task, { role: "planReviewer" });
    expect(turn.error).toBeUndefined();
    const prompt = f.prompt(0);
    const context = JSON.parse(prompt.split("\n").at(-1)!);

    // then: a later draft stays unresolved and only an approved fallback is named
    expect(context.commitSubjectMode).toBe(mode);
    expect(context).not.toHaveProperty("rootPlan");
    expect(context.plannedCommits).toEqual(
      [first, second].map(({ id, title }) => ({
        step: id,
        subject: mode === "title" ? title : null,
        ...(mode === "draft-or-title" ? { fallback: title } : {}),
      })),
    );
    expect(prompt).toContain("## distribution:rules/commits.md#atomic-commits");
  },
);

it("omits check transcripts from the subject drafter", ({ onTestFinished }) => {
  // given: slicing a private diagnostic before screening would reveal the value
  const f = projectCli();
  onTestFinished(f.dispose);
  const candidate = roleCheckpoint(f, { phase: "subject-draft", attempt: 1 });
  const check = observeGate(
    gateRequest(candidate, candidate.project.environment!, candidate.attempt),
    {
      exit: 1,
      durationMs: 3,
      output: "password=private-fragment" + "x".repeat(5984),
      observation: null,
    },
  );
  const task = { ...candidate, checks: [check] };
  f.script([
    { subject: "Describe the change", tree: task.tree, parent: task.head },
  ]);
  // when: the read-only drafter receives the checked subject input
  expect(
    f.turn(task, {
      role: "subjectDrafter",
      step: f.plan.steps[0]!,
      diff: "+new",
    }),
  ).toMatchObject({ sessionId: "offline-0" });
  // then: the draft uses the diff without raw check evidence
  const prompt = f.prompt(0);
  expect(prompt).not.toContain("private-fragment");
  expect(JSON.parse(prompt.split("\n").at(-1)!)).toMatchObject({
    candidateDiff: "+new",
    results: [],
  });
}, 10000);

it("keeps the approved verdict and required evidence ahead of optional context", ({
  onTestFinished,
}) => {
  // given: a passing review with lengthy advice and a large read-only dependency
  const f = projectCli();
  onTestFinished(f.dispose);
  const files = ["src/contract.txt"];
  writeFileSync(join(f.repo, files[0]!), "x".repeat(120 * 1024));
  f.git("add", ...files);
  f.git("commit", "-qm", "Include the read-only contract");
  const advice = Array.from({ length: 20 }, () => "界".repeat(4000));
  const task = roleCheckpoint(f, {
    phase: "code-review",
    approval: "delegated",
    review: { ...review, advice, risks: advice },
    project: validateProject({
      ...f.recipe,
      scope: [{ files, subjects: ["code"] }],
    })!,
  });
  f.script([review]);

  // when: the complete diff fits only without the extra source
  const diff = "+" + "a".repeat(390 * 1024);
  const turn = f.turn(task, {
    role: "codeReviewer",
    step: f.plan.steps[0]!,
    diff,
  });

  // then: the independent reviewer still sees the assigned file and the whole change
  expect(turn.error).toBeUndefined();
  const input = JSON.parse(f.prompt(0).split("\n").at(-1)!);
  expect(input.planApproval).toMatchObject({
    ref: task.ref,
    reviewPassed: true,
  });
  expect(input.currentFiles).toEqual({ "src/input.ts": "old" });
  expect(input).not.toHaveProperty("dependencyFiles");
  expect(input.candidateDiff).toBe(diff);
}, 10_000);

it("refuses to dispatch when required correction findings do not fit", ({
  onTestFinished,
}) => {
  // given: a saved correction has more necessary findings than the prompt can carry
  const f = projectCli();
  onTestFinished(f.dispose);
  const task = roleCheckpoint(f, {
    phase: "correcting",
    feedback: Array.from({ length: 140 }, () => "é".repeat(2000)),
  });

  // when: the role adapter would have to omit mandatory findings
  const turn = f.turn(task, { role: "corrector", step: f.plan.steps[0]! });

  // then: it stops before the offline role receives anything
  expect(turn).toMatchObject({
    sessionId: null,
    error: expect.stringMatching(/excessive task context/u),
  });
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
}, 10_000);

it("stops before dispatch when a revision cannot include all open plan feedback", ({
  onTestFinished,
}) => {
  // given: the required feedback exceeds the entire prompt budget
  const f = projectCli();
  onTestFinished(f.dispose);
  const task = roleCheckpoint(f, {
    phase: "planning",
    feedback: Array.from({ length: 60 }, (_, i) => i + "…".repeat(3900)),
  });
  // when: a revision would lose evidence
  const turn = f.turn(task, { role: "planner" });
  // then: the full checkpoint is left for inspection without a partial submission
  expect(turn).toMatchObject({
    sessionId: null,
    error: expect.stringMatching(/plan feedback.*512 KiB/u),
  });
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
}, 10_000);

it("initializes a planning-only recipe without dispatching a role", ({
  onTestFinished,
}) => {
  // given: a Git repository without a recipe
  const f = projectCli();
  onTestFinished(f.dispose);
  // when: the operator uses the launcher to create the recipe
  const { path } = f.ok("init");
  // then: the empty recipe grants planning only
  expect(f.ok("doctor")).toMatchObject({
    planning: true,
    checksConfigured: false,
  });
  expect(path).toBe(join(f.repo, ".ai-runner.json"));
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
}, 10_000);

it("lists no tasks before the first plan", ({ onTestFinished }) => {
  const f = projectCli();
  onTestFinished(f.dispose);
  expect(f.ok("list")).toEqual([]);
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
});

const packagedModels = {
  efforts: {
    openai: { codex: { low: "low", medium: "medium", high: "high" } },
  },
  defaults: { coordinator: "frontier" },
  providers: {
    openai: {
      frontier: "fixture-planner",
      advanced: "fixture-reviewer",
      standard: "fixture-implementer",
    },
  },
  skills: {
    "deliver-task": {
      roles: {
        coordinator: "coordinator",
        planner: { tier: "frontier", effort: "low" },
        reviewer: { tier: "advanced", effort: "medium" },
        implementer: { tier: "standard", effort: "high" },
      },
    },
  },
};

function pinModels(f: ReturnType<typeof projectLauncher>, models: unknown) {
  writeFileSync(join(f.launcher, "config/models.json"), JSON.stringify(models));
  f.gitLauncher("commit", "-qam", "Pin model choices");
}

it("maps distinguishable deliver-task choices before applying isolated recipe overrides", ({
  onTestFinished,
}) => {
  // given: distinct model and effort settings in a private copy of the distribution
  const f = projectLauncher(onTestFinished);
  pinModels(f, packagedModels);
  writeFileSync(join(f.launcher, "config/models.json"), "{}");
  const planner = { model: "fixture-planner", effort: "low" };
  const reviewer = { model: "fixture-reviewer", effort: "medium" };
  const implementer = { model: "fixture-implementer", effort: "high" };
  const defaults = {
    planner,
    planReviewer: reviewer,
    implementer,
    corrector: implementer,
    codeReviewer: reviewer,
    detailPlanner: planner,
    finalReviewer: reviewer,
    testDrafter: implementer,
    subjectDrafter: implementer,
  };
  // when: diagnosing defaults and planning with a partial recipe override
  expect(f.ok("doctor").team).toEqual(defaults);
  const planReviewer = { model: "recipe-reviewer", effort: "high" };
  const corrector = { model: "recipe-corrector", effort: "low" };
  f.configure({ ...f.recipe, models: { corrector, planReviewer } });
  const plan = f.ok("plan", "Change old to new", "--live");
  // then: only those roles change and the saved plan retains the reference field order
  expect(plan.team).toEqual({ ...defaults, corrector, planReviewer });
  expect(Object.keys(plan.team)).toEqual(Object.keys(defaults));
  expect(Object.keys(plan.team.planner)).toEqual(["model", "effort"]);
  const known = {
    inputTokens: 62,
    cachedInputTokens: 14,
    cacheWriteInputTokens: null,
    outputTokens: 10,
    reasoningOutputTokens: null,
  };
  expect(plan.totals).toMatchObject({ ...known, known });
  // when: the launcher settings move on before the saved task is inspected
  pinModels(f, {
    ...packagedModels,
    providers: {
      openai: { ...packagedModels.providers.openai, frontier: "new-planner" },
    },
  });
  expect(f.gitLauncher("rev-parse", "HEAD")).not.toBe(plan.launcher.revision);
  const report = f.ok("report", plan.id);
  // then: the task retains its original launcher, reference and requested models
  expect(report).toMatchObject({
    launcher: plan.launcher,
    ref: plan.ref,
    generation: plan.generation,
  });
  expect(
    report.calls.map((call: { requested: unknown }) => call.requested),
  ).toEqual([planner, planReviewer]);

  // when: the operator approves this reviewed plan
  const approval = f.ok("approve", plan.id, "--ref", plan.ref);
  // then: the decision still uses the original launcher pin and exact reference
  expect(approval).toMatchObject({
    phase: "approved",
    launcher: plan.launcher,
    ref: plan.ref,
  });
}, 10_000);

it("rejects missing effort for a review role left at its pinned default", ({
  onTestFinished,
}) => {
  // given: a valid diagnostic selection that cannot supply a strict task choice
  const f = projectLauncher(onTestFinished);
  pinModels(f, {
    ...packagedModels,
    skills: {
      ...packagedModels.skills,
      "deliver-task": {
        roles: {
          ...packagedModels.skills["deliver-task"].roles,
          reviewer: { tier: "advanced", effort: "default" },
        },
      },
    },
  });
  const reviewer = { model: "recipe-reviewer", effort: "low" };
  f.configure({ models: { planReviewer: reviewer } });
  // when: asking for a plan with a replacement for plan review only
  const result = f.cli("plan", "Change old to new", "--live");
  // then: packaged default validation fails before any role launch
  expect(result.status).toBe(1);
  expect(result.error).toContain("Cannot resolve pinned launcher settings");
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
  expect(f.ok("list")).toEqual([]);
}, 10_000);

it("preserves an existing recipe and diagnoses its configured checks", ({
  onTestFinished,
}) => {
  // given: a configured project
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const path = join(f.repo, ".ai-runner.json");
  const content = readFileSync(path, "utf8");
  // when: the operator repeats initialization
  expect(f.cli("init").status).not.toBe(0);
  // then: doctor still sees the configured checks
  expect(readFileSync(path, "utf8")).toBe(content);
  expect(f.ok("doctor").checksConfigured).toBe(true);
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
}, 10_000);

it("reports unsupported Git checkout permissions and keeps the branch reservation", ({
  onTestFinished,
}) => {
  // given: the execution process inherits a stricter mask than the planner
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const { task } = projectCheckpoints(f).seed("approved");
  f.env.NODE_OPTIONS += " --import=data:text/javascript,process.umask(0o077)";

  // when: Git creates the branch but its checkout fails verification
  const result = f.cli("execute", task, "--live", "--trust-project");

  // then: the CLI and the private journal identify the permission failure
  const reason = "Owned worktree has unsupported file permissions";
  expect(result.status).toBe(1);
  expect(result.error).toContain("[recovery-required]");
  expect(result.error).toContain(reason);
  const report = f.ok("report", task);
  expect(report.pending).toBe("approved");
  expect(report.history.at(-1)).toMatchObject({
    event: "unsettled",
    evidence: { reason },
  });
  expect(f.git("rev-parse", report.branch)).toBe(report.base);

  // and: a new process cannot replay the reservation or start a writer
  expect(f.cli("resume", task, "--live", "--trust-project").error).toContain(
    "Unsettled task effect",
  );
  expect(f.ok("report", task)).toEqual(report);
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
}, 10_000);

it("keeps status available while a concurrent writer owns the task", ({
  onTestFinished,
}) => {
  // given: an existing task with its writer held across a model operation
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const {
    directory,
    task,
    expect: plan,
  } = projectCheckpoints(f).seed("reviewed");
  using _owner = taskWriter(directory, false);
  // when: another process attempts to approve
  expect(f.cli("approve", task, "--ref", plan.ref).status).not.toBe(0);
  // then: it can only inspect the last checkpoint
  expect(f.ok("status", task).phase).toEqual("reviewed");
  expect(loadTask(directory).ref).toBe(plan.ref);
}, 10_000);

it("reports the exact dated comparison for a task without inventing a charge", ({
  onTestFinished,
}) => {
  // given: a settled turn with cached input on a day covered by the bundled rates
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure({
    ...f.recipe,
    models: { planner: { model: "gpt-6.2-sol", effort: "medium" } },
  });
  const { directory, task: id } = projectCheckpoints(f).seed("reviewed");
  {
    using writer = taskWriter(directory, false);
    const saved = loadTask(directory);
    writer.save({
      ...saved,
      calls: [
        {
          role: "planner",
          requested: saved.team.planner,
          step: null,
          sessionId: "offline",
          started: Date.parse("2026-12-27T23:59:59Z"),
          durationMs: 1,
          error: null,
          usage: {
            inputTokens: 1000,
            cachedInputTokens: 400,
            outputTokens: 200,
            reasoningOutputTokens: 20,
          },
        },
      ],
    });
  }
  // when: a new process reads the persisted checkpoint
  const report = f.ok("report", id);
  // then: 600 uncached inputs, 400 cached inputs and 200 outputs at the recorded rates
  expect(report).toMatchObject({
    calls: [
      {
        actualModel: null,
        apiEquivalent: {
          kind: "estimated",
          amountUsd: "0.00324",
          modelBasis: "requested",
          rateSnapshot: {
            priceDate: "2026-12-27",
            model: "gpt-6.2-sol",
            tier: "standard-short-context",
            acquiredAt: "2026-12-27T15:41:04.000Z",
            evidenceDigest:
              "6afeb283f6b6c552a91a5157be8b1c81dc9090d0f189e1f7ad8988fbf4917030",
          },
        },
      },
    ],
    totals: {
      inputTokens: 1000,
      cachedInputTokens: 400,
      outputTokens: 200,
      knownUsd: "0.00324",
      totalUsd: "0.00324",
    },
    stageUsage: {
      planning: {
        callCount: 1,
        inputTokens: 1000,
        cachedInputTokens: 400,
        cacheWriteInputTokens: null,
        outputTokens: 200,
        knownUsd: "0.00324",
        totalUsd: "0.00324",
      },
    },
    chargedUsd: null,
  });
});

it(
  "refuses replay and reports unknown usage after a writer exits with a reservation",
  { timeout: 10_000 },
  ({ onTestFinished }) => {
    // given: a durable checkpoint with an outstanding role
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    const { directory, task: id } = projectCheckpoints(f).seed("reviewed");
    {
      using owner = taskWriter(directory, false);
      const saved = loadTask(directory);
      const calls = (["planner", "planReviewer"] as const).map((role, i) => ({
        role,
        requested: saved.team[role],
        step: null,
        sessionId: "settled-" + i,
        started: i + 1,
        durationMs: 1,
        error: null,
        usage: {
          inputTokens: 31,
          cachedInputTokens: 7,
          outputTokens: 5,
          reasoningOutputTokens: 2,
        },
      }));
      owner.save({
        ...saved,
        calls,
        phase: "plan-review",
        pending: "planReviewer",
      });
    }
    // when: the writer has exited without settling
    const retry = f.cli("resume", id, "--live");
    // then: no automatic replay and no invented total
    expect(retry.status).not.toBe(0);
    expect(f.ok("report", id)).toMatchObject({
      pending: "planReviewer",
      callCount: 2,
      calls: [
        { role: "planner", usage: { inputTokens: 31 } },
        { role: "planReviewer", usage: { inputTokens: 31 } },
      ],
      totals: {
        inputTokens: null,
        cachedInputTokens: null,
        cacheWriteInputTokens: null,
        outputTokens: null,
        reasoningOutputTokens: null,
        known: {
          inputTokens: 62,
          cachedInputTokens: 14,
          cacheWriteInputTokens: null,
          outputTokens: 10,
          reasoningOutputTokens: 4,
        },
        totalUsd: null,
      },
      stageUsage: {
        planning: {
          callCount: 1,
          inputTokens: 31,
          cachedInputTokens: 7,
          pending: false,
        },
        "plan-review": {
          callCount: 1,
          inputTokens: null,
          cachedInputTokens: null,
          known: { inputTokens: 31, cachedInputTokens: 7 },
          pending: true,
          totalUsd: null,
        },
      },
    });
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

it("denies missing mandatory pinned guidance without invoking Codex", ({
  onTestFinished,
}) => {
  // given: a repository whose root guidance refers to a missing rule
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(
    join(f.repo, "AGENTS.md"),
    "Read [mandatory](rules/missing.md).",
  );
  f.git("commit", "-qam", "Require a rule");
  // when: planning is requested
  const outcome = f.cli("plan", "Update the reader", "--live");
  // then: the failing source remains visible in the report
  expect(outcome.status).toBe(1);
  expect(outcome.data.stop).toContain("missing-source");
  expect(outcome.data.stop).toContain("rules/missing.md");
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
});

it(
  "permits another revision after the planner returned invalid output",
  { timeout: 10_000 },
  ({ onTestFinished }) => {
    // given: an approved base and a failed revision
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    const review = { summary: "Reviewed", blocking: [], risks: [] };
    f.script([{}, f.plan, review]);
    const { task: id, expect: initial } =
      projectCheckpoints(f).seed("reviewed");
    // when: the new request is saved but the planner cannot deliver it
    const failed = f.cli(
      "revise",
      id,
      "Include edge cases",
      "--ref",
      initial.ref,
      "--live",
    );
    // then: a unique reference still allows a fresh revision
    expect(failed.status).not.toBe(0);
    expect(failed.data.ref).toMatch(/^[a-f0-9]{64}$/);
    expect(failed.data.ref).not.toBe(initial.ref);
    expect(
      f.ok("revise", id, "Keep it small", "--ref", failed.data.ref, "--live")
        .phase,
    ).toBe("reviewed");
  },
);

it("asks the owner only for a decision and carries required review work into the replacement", ({
  onTestFinished,
}) => {
  // given: an independent review with a decision, a defect, missing evidence and advice
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const decision = "Which legacy file format must remain readable?";
  const defect = "Validate inconsistent stored history.";
  const proof = "Explain how failed updates preserve the file.";
  const advice = "Consider a separate test helper.";
  const answer = "Only the current format is supported.";
  f.script([
    f.plan,
    {
      ...review,
      questions: [decision],
      blocking: [defect],
      missingEvidence: [proof],
      advice: [advice],
    },
    f.plan,
    { ...review, advice: [advice] },
  ]);
  // when: review stops for owner input
  const paused = f.ok("plan", "Validate saved history", "--live");
  // then: only a clarification is requested, and status distinguishes the categories
  expect(paused).toMatchObject({
    phase: "questions",
    callCount: 2,
    review: { questions: [decision] },
  });
  expect(paused.next).toContain("revise");
  const status = execFileSync(
    resolve("../bin/ai-runner"),
    ["task", "status", paused.id],
    {
      cwd: f.repo,
      env: f.env,
      encoding: "utf8",
      timeout: 5000,
    },
  );
  expect(status).toContain("? " + decision);
  expect(status).toContain("Blocking: " + defect);
  expect(status).toContain("Missing evidence: " + proof);
  expect(status).toContain("Advice: " + advice);
  expect(f.cli("approve", paused.id, "--ref", paused.ref).status).not.toBe(0);

  // when: the owner settles the decision
  const revised = f.ok(
    "revise",
    paused.id,
    answer,
    "--ref",
    paused.ref,
    "--live",
  );
  // then: the replacement needs independent review and carries no advisory blocker
  expect(revised).toMatchObject({
    phase: "reviewed",
    callCount: 4,
    approval: null,
    review: { advice: [advice] },
  });
  for (const index of [2, 3]) {
    const input = JSON.parse(f.prompt(index).split("\n").at(-1)!);
    expect(input.ownerInput).toEqual([answer]);
    expect(input.feedback).toEqual([
      defect,
      expect.stringContaining(proof),
      expect.stringContaining(decision),
    ]);
  }
  expect(f.ok("approve", paused.id, "--ref", revised.ref).phase).toBe(
    "approved",
  );
}, 10_000);

it("supplies bounded committed Markdown to a planner with no known scope", ({
  onTestFinished,
}) => {
  // given: an ordinary README, scoped guides, and private or oversized files
  const f = projectCli();
  onTestFinished(f.dispose);
  const readme = "# Reader\n\nKeep input empty lines intact.\n";
  writeFileSync(join(f.repo, "README.md"), readme);
  writeFileSync(
    join(f.repo, "AGENTS.md"),
    "Read [policy](root-policy.md#policy).",
  );
  writeFileSync(
    join(f.repo, "root-policy.md"),
    "## Policy\nKeep the review independent.",
  );
  writeFileSync(join(f.repo, "src/AGENTS.md"), "Read [guide](guide.md).");
  writeFileSync(
    join(f.repo, "src/guide.md"),
    "Read [lookup](../policy.md#lookup).",
  );
  writeFileSync(
    join(f.repo, "policy.md"),
    "## Lookup\nUse an isolated store.\n\n## Unrelated\nDo not include this section.",
  );
  writeFileSync(join(f.repo, "private.md"), "password=synthetic-fixture");
  writeFileSync(join(f.repo, "large.md"), "x".repeat(128 * 1024 + 1));
  f.git("add", ".");
  f.git("commit", "-qm", "Pin planning evidence and local rules");
  writeFileSync(join(f.repo, "README.md"), "Unapproved README text.");
  f.configure({ maxCalls: 2 });

  // when: the built CLI dispatches its initial planner with shell disabled
  expect(f.ok("plan", "Update the reader", "--live").phase).toBe("reviewed");
  const { prompt, argv } = f.submission(0);
  expect(argv[argv.indexOf("shell_tool") - 1]).toBe("--disable");
  const { currentFiles, inventory, remainingCalls, executionCallsPerStep } =
    JSON.parse(prompt.split("\n").at(-1)!);

  // then: only the bounded README and ordinary code arrive as evidence
  expect(inventory).toContain("src/input.ts");
  expect(currentFiles).toEqual({ "README.md": readme, "src/input.ts": "old" });
  expect(prompt).not.toContain("Unapproved README text.");
  expect(prompt).not.toContain("synthetic-fixture");
  expect(prompt).not.toContain("Do not include this section.");
  expect(prompt.match(/Keep the review independent\./g)).toHaveLength(1);
  expect(prompt).not.toContain("#dispatch-ready-assignments");
  expect(prompt).toContain("A writer cannot run them mid-step");
  expect(prompt).toContain("cite existing verification");
  expect(prompt).toContain("a runnable predecessor");
  // and: the remaining call covers plan review without reserving execution
  expect(remainingCalls).toBe(1);
  expect(executionCallsPerStep).toBe(0);
  expect(f.prompt(1).match(/Use an isolated store\./g)).toHaveLength(1);
  expect(f.prompt(1)).not.toContain("Do not include this section.");
}, 10_000);

it("keeps recipe dependencies readable when a plan leaves production wiring untouched", ({
  onTestFinished,
}) => {
  // given: an entry point with a concrete dependency and a separate composition root
  const f = projectCli();
  onTestFinished(f.dispose);
  const sources = {
    "src/Cli.java": "record Cli(Service service) {}",
    "src/Service.java":
      "final class Service { Event handle(Command c) { return null; } }",
    "src/Main.java": "class Main { Cli cli = new Cli(new Service()); }",
    "TASK.md": "Preserve the public handler signature.",
  };
  for (const [path, content] of Object.entries(sources))
    writeFileSync(join(f.repo, path), content);
  writeFileSync(join(f.repo, "private.txt"), "password=synthetic-fixture");
  f.git("add", "src", "TASK.md", "private.txt");
  f.git("commit", "-qm", "Pin service and entry point contracts");
  writeFileSync(join(f.repo, "src/Service.java"), "Local replacement");
  f.configure({
    scope: [
      {
        files: [...Object.keys(sources), "private.txt"],
        subjects: ["entry-point"],
      },
    ],
  });
  const steps = ["src/Service.java", "src/CliTest.java"].map((file, i) => ({
    ...f.plan.steps[0]!,
    id: "step" + i,
    files: [file],
    scope: [{ files: [file], subjects: [i ? "entry-point" : "domain"] }],
  }));
  const detail = {
    approach:
      "Allow a recording service subclass while preserving the handler signature.",
    tests:
      "Exercise the CLI with the recording service and check the response.",
    guidanceIssue: null,
  };
  f.script([{ ...f.plan, steps }, detail, detail, review]);

  // when: both detail planners and the reviewer inspect the proposal
  const result = f.ok("plan", "Test the CLI mapping", "--live");
  const report = f.ok("report", result.id);

  // then: pinned evidence extends beyond edit paths without changing role authority
  expect(result.phase).toBe("reviewed");
  for (const index of [0, 1, 2, 3]) {
    const { argv, prompt, entries } = f.submission(index);
    const context = JSON.parse(prompt.split("\n").at(-1)!);
    expect(context.currentFiles).toEqual(sources);
    expect(entries).toEqual([]);
    expect(argv.join(" ")).not.toContain('="write"');
    expect(prompt).not.toContain("synthetic-fixture");
    const prerequisite =
      "skills/implement-change/SKILL.md#dispatch-ready-assignments";
    if (context.assignment) {
      const { id, files, scope } = context.assignment;
      const step = steps.find((s) => s.id === id)!;
      expect({ files, scope }).toEqual({
        files: step.files,
        scope: step.scope,
      });
      if (id === "step0") expect(prompt).not.toContain(prerequisite);
      else expect(prompt).toContain(prerequisite);
    } else {
      expect(prompt).toContain(prerequisite);
    }
    expect(prompt).toContain("Keep each step buildable");
    expect(prompt).toContain("read-only context");
  }
  expect(report.calls[3].guidance.scope).toEqual(steps.flatMap((s) => s.scope));
  expect(f.prompt(3)).toContain(
    "rules/testing-adapters.md#interfaces-integration-tests",
  );
}, 10_000);

it.for([1, 2])(
  "corrects both Wallet CLI assignment conflicts with %i concurrent detail roles",
  { timeout: 10_000 },
  (parallel, { onTestFinished }) => {
    // given: the public input already exists and the first draft lacks a controllable service
    const f = projectCli();
    onTestFinished(f.dispose);
    const fixed = "src/PublicChecks.java";
    const service = "src/WalletService.java";
    const tests = "src/SubmissionTests.java";
    const cli = "src/Cli.java";
    writeFileSync(join(f.repo, fixed), "class PublicChecks {}");
    writeFileSync(join(f.repo, service), "final class WalletService {}");
    f.git("add", "src");
    f.git("commit", "-qm", "Pin read-only checks and concrete service");
    const editPolicy = {
      files: ["README.md"],
      trees: [{ root: "src", extension: ".java" }],
      readOnly: [fixed],
    };
    const suite = {
      ...f.recipe.environment.suites[0],
      requiredFiles: [fixed, tests],
    };
    f.configure({
      ...f.recipe,
      parallel,
      editPolicy,
      maxCalls: 14,
      scope: [
        { files: [fixed, service, cli], subjects: ["code", "entry-point"] },
      ],
      environment: { ...f.recipe.environment, suites: [suite] },
    });
    const steps = [
      [service, cli, tests],
      [cli, tests, "README.md"],
    ].map((files, i) => ({
      ...f.plan.steps[0]!,
      id: i ? "integration" : "domain",
      dependsOn: i ? ["domain"] : [],
      files,
      scope: [{ files, subjects: ["code", "entry-point"] }],
    }));
    const detail = {
      approach: "Verify the domain using an in-memory port.",
      tests: "Count calls to storage.",
      guidanceIssue: null,
    };
    const issue = {
      kind: "assignment",
      obligation: "Observe the actual command.",
      path: service,
      predecessor: "domain",
      evidence:
        "The final service cannot be controlled through a storage port.",
    };
    const activation = {
      kind: "assignment",
      obligation: "Wait until integration can prove the CLI behavior.",
      path: cli,
      predecessor: null,
      evidence:
        "The draft activates the CLI before the integration checks exist.",
    };
    const batch = {
      byStep: {
        domain: { ...detail, guidanceIssue: activation },
        integration: { ...detail, guidanceIssue: issue },
      },
    };
    const corrected = {
      ...detail,
      approach: "Supply a recording service and verify the CLI mapping.",
    };
    const plan = { ...f.plan, steps };
    f.script([
      plan,
      batch,
      batch,
      {
        ...plan,
        steps: [{ ...steps[0], approach: corrected.approach }, steps[1]],
      },
      corrected,
      corrected,
      review,
    ]);
    // when: both launches settle before a fresh root planner receives the findings
    const result = f.ok("plan", "Verify the wallet CLI mapping", "--live");
    const report = f.ok("report", result.id);
    // then: distinguish protected inputs from missing ones in the actual sealed prompt
    const input = (i: number) => JSON.parse(f.prompt(i).split("\n").at(-1)!);
    expect(input(0)).toMatchObject({
      editPolicy,
      requiredInputs: { existing: [fixed], missing: [tests] },
    });
    expect(f.prompt(1)).toContain("assignment conflict");
    expect(JSON.stringify(f.submission(1).schema)).toContain("predecessor");
    expect(input(3)).toMatchObject({
      role: "planner",
      detailedSteps: [],
      feedback: [
        expect.stringContaining(activation.evidence),
        expect.stringContaining(issue.evidence),
      ],
    });
    expect(input(6)).toMatchObject({ role: "planReviewer", plan: report.plan });
    expect(report).toMatchObject({
      phase: "reviewed",
      callCount: 7,
      reservedCalls: 7,
      approval: null,
      pending: null,
      committedSteps: 0,
    });
    expect(report.calls.slice(1, 3)).toMatchObject([
      { step: "domain", error: "Assignment conflict for step domain." },
      {
        step: "integration",
        error: "Assignment conflict for step integration.",
      },
    ]);
    const old = report.history.find(
      (row: { event: string; evidence: { pending: string } }) =>
        row.event === "reserved" && row.evidence.pending === "detailPlanner",
    ).evidence.ref;
    expect(old).not.toBe(report.ref);
    expect(
      f.cli("approve", report.id, "--ref", old, "--delegated").status,
    ).not.toBe(0);
    expect(
      f.ok("approve", report.id, "--ref", report.ref, "--delegated").phase,
    ).toBe("approved");
  },
);

it("shows both the root proposal and the refined scenarios at each plan review", ({
  onTestFinished,
}) => {
  // given: refinement replaced a concrete test with a general one
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure({ ...f.recipe, parallel: 1, maxCalls: 14 });
  const first = f.plan.steps[0]!;
  const scenario =
    "Reject a refund above the original credit without rewriting the file.";
  const second = { ...first, id: "B", tests: scenario };
  const plan = { ...f.plan, steps: [first, second] };
  const detail = {
    approach: first.approach,
    tests: first.tests,
    guidanceIssue: null,
  };
  const general = "Reject corrupt data.";
  const replacement = {
    ...second,
    tests: scenario + " Verify the exit status.",
  };
  const revision = { ...plan, steps: [first, replacement] };
  f.script([
    plan,
    detail,
    { ...detail, tests: general },
    { ...review, blocking: ["Preserve the impossible refund case."] },
    revision,
    { ...detail, tests: replacement.tests + " Expect exit 2." },
    review,
    edit,
  ]);
  // when: a reviewer requests a revision and a fresh reviewer assesses it
  const result = f.ok("plan", "Validate wallet history", "--live");
  const input = (index: number) =>
    JSON.parse(f.prompt(index).split("\n").at(-1)!);
  // then: reviewers can compare the proposals belonging to their own round
  expect(result.phase).toBe("reviewed");
  expect(input(3).plan.steps[1].tests).toBe(general);
  expect(input(3)).toMatchObject({ role: "planReviewer", rootPlan: plan });
  expect(f.prompt(3)).toContain("Compare rootPlan with plan");
  expect(input(4).feedback).toContain("Preserve the impossible refund case.");
  expect(input(6)).toMatchObject({
    role: "planReviewer",
    rootPlan: revision,
    plan: result.plan,
  });
  // and: execution receives only the reviewed version, including the refined check
  const task = roleCheckpoint(f, {
    phase: "implementing",
    approval: "delegated",
    plan: result.plan,
  });
  expect(
    f.turn(task, { role: "implementer", step: result.plan.steps[0] }).sessionId,
  ).toBe("offline-7");
  expect(input(7)).not.toHaveProperty("rootPlan");
  expect(input(7).plan).toEqual(result.plan);
  expect(input(7).plan.steps[1].tests).toContain("Expect exit 2.");
}, 10_000);

it("refuses plan review without the matching root planner receipt", ({
  onTestFinished,
}) => {
  // given: an older valid draft and an unrelated or missing latest answer
  const f = projectCli();
  onTestFinished(f.dispose);
  const first = f.plan.steps[0]!;
  const plan = { ...f.plan, steps: [first, { ...first, id: "B" }] };
  const task = roleCheckpoint(f, { phase: "plan-review", plan });
  const receipt = {
    at: 1,
    event: "planner",
    evidence: [plan],
    sessionId: "before",
  };
  const call = {
    role: "planner" as const,
    step: null,
    requested: task.team.planner,
    usage: null,
    started: 0,
    durationMs: 1,
    sessionId: "before",
    error: null,
  };
  // when: the latest session, answer or approved scope cannot be reconciled
  for (const history of [
    [receipt],
    [receipt, { ...receipt, sessionId: "other" }],
    [
      receipt,
      { ...receipt, sessionId: "now", evidence: [{ ...plan, steps: [first] }] },
    ],
  ]) {
    const turn = f.turn(
      { ...task, history, calls: [call, { ...call, sessionId: "now" }] },
      { role: "planReviewer" },
    );
    // then: no earlier draft is substituted and no reviewer starts
    expect(turn.error).toContain("root plan");
    expect(turn.sessionId).toBeNull();
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  }
}, 10_000);

it("reports the exact detail sessions that survived automatic revision", ({
  onTestFinished,
}) => {
  // given: the reviewer only asks for a change to the second step
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure({
    ...f.recipe,
    parallel: 1,
    maxCalls: 14,
    commitSubject: "draft",
  });
  const first = f.plan.steps[0]!;
  const second = { ...first, id: "B" };
  const plan = { ...f.plan, steps: [first, second] };
  const detail = {
    approach: first.approach,
    tests: first.tests,
    guidanceIssue: null,
  };
  const changed = { ...second, tests: "Reject empty input." };
  f.script([
    plan,
    detail,
    detail,
    { ...review, blocking: ["Check empty input."] },
    { ...plan, steps: [first, changed] },
    { ...detail, tests: changed.tests },
    review,
  ]);
  // when: a fresh process inspects the final review
  const result = f.ok("plan", "Change old to new", "--live");
  const report = f.ok("report", result.id);
  // then: each planner sees the budget left after its own start, including the required subject draft
  for (const [index, remainingCalls] of [
    [0, 13],
    [4, 9],
  ] as const) {
    expect(JSON.parse(f.prompt(index).split("\n").at(-1)!)).toMatchObject({
      remainingCalls,
      executionCallsPerStep: 3,
      detailedSteps: index === 0 ? [] : ["A", "B"],
    });
  }
  // and: only the changed step has a new detail receipt
  expect(report).toMatchObject({
    phase: "reviewed",
    callCount: 7,
    detailSessions: { A: "offline-1", B: "offline-5" },
    failedDetailSteps: [],
    approvalBudget: {
      used: 7,
      limit: 14,
      mandatory: 6,
      spare: 1,
      correctionReviewPairs: 0,
    },
  });
  expect(JSON.parse(f.prompt(6).split("\n").at(-1)!)).toMatchObject({
    role: "planReviewer",
    plan: report.plan,
  });
}, 10_000);

it.for([1, 2])(
  "shows reserved and failed detail steps at schedule width %i",
  { timeout: 10_000 },
  (parallel, { onTestFinished }) => {
    // given: A can be detailed, B reports an unresolved guidance conflict
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure({ ...f.recipe, parallel, maxCalls: 12 });
    const a = f.plan.steps[0]!;
    const b = { ...a, id: "B" };
    const plan = { ...f.plan, steps: [a, b] };
    const details = {
      A: { approach: a.approach, tests: a.tests, guidanceIssue: null },
      B: {
        approach: b.approach,
        tests: b.tests,
        guidanceIssue: "Private detail on two conflicting instructions.",
      },
    };
    f.script([plan, { byStep: details }, { byStep: details }]);

    // when: the foreground command settles the detail stop
    const result = f.cli("plan", "Change old to new", "--live");

    // then: stderr lists the reserved step IDs in plan order
    expect(result.status).toBe(1);
    expect(result.error.match(/detailPlanner · .* calls completed/g)).toEqual(
      parallel === 1
        ? [
            "detailPlanner · A · 1/12 calls completed",
            "detailPlanner · B · 2/12 calls completed",
          ]
        : ["detailPlanner · A, B · 1/12 calls completed"],
    );
    // and: the stopped task shows only B and requires inspection before revision
    const id = result.data.id;
    expect(result.data).toMatchObject({
      pending: null,
      failedDetailSteps: ["B"],
      next: expect.stringMatching(/^Inspect [\s\S]*task revise /),
      stageUsage: {
        planning: { callCount: 1, cachedInputTokens: 7 },
        detailing: { callCount: 2, cachedInputTokens: 14 },
        "plan-review": { callCount: 0, cachedInputTokens: null },
      },
    });
    expect(result.data.next).toContain("--ref " + result.data.ref);
    expect(JSON.stringify(result.data)).not.toContain(details.B.guidanceIssue);
    const status = execFileSync(
      resolve("../bin/ai-runner"),
      ["task", "status", id],
      { cwd: f.repo, env: f.env, encoding: "utf8", timeout: 5000 },
    );
    expect(status).toContain("Failed detail steps: B");
    expect(status).toContain("14 cache read");
    expect(status).not.toContain(details.B.guidanceIssue);
    const report = f.ok("report", id);
    expect(report.failedDetailSteps).toEqual(["B"]);
    expect(JSON.stringify(report.history)).toContain(details.B.guidanceIssue);
    expect(existsSync(join(f.home, "call-3"))).toBe(false);
  },
);

it("supplies the pinned sibling guide and scoped source in the first review", ({
  onTestFinished,
}) => {
  // given: the nested instructions reference an available sibling
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(
    join(f.repo, "src/AGENTS.md"),
    "Follow the [project guide](guide.md). Read [policy](policy.md).",
  );
  // when: the required guide is committed
  writeFileSync(
    join(f.repo, "src/guide.md"),
    "Read this when changing input. Follow [policy](policy.md).",
  );
  writeFileSync(join(f.repo, "src/policy.md"), "Keep prior inputs valid.");
  f.git("add", "src/guide.md", "src/policy.md", "src/AGENTS.md");
  f.git("commit", "-qm", "Provide guide");
  writeFileSync(join(f.repo, "src/policy.md"), "Unapproved replacement.");
  const plan = f.ok("plan", "Change old to new", "--live");
  // then: the reviewer can read the pinned source
  expect(plan.phase).toBe("reviewed");
  expect(f.prompt(1)).toContain("guide.md");
  expect(f.prompt(1).match(/Read this when changing input/g)).toHaveLength(1);
  expect(f.prompt(1).match(/Keep prior inputs valid/g)).toHaveLength(1);
  expect(f.prompt(1)).not.toContain("Unapproved replacement.");
  // and: the reviewer receives the small scoped source in its first request
  expect(JSON.parse(f.prompt(1).split("\n").at(-1)!).currentFiles).toEqual({
    "src/input.ts": "old",
  });
});

it("withholds a linked guide containing a credential from the reviewer", ({
  onTestFinished,
}) => {
  // given: an approved base with a sensitive required guide
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(join(f.repo, "src/AGENTS.md"), "Read [guidance](guide.md).");
  writeFileSync(join(f.repo, "src/guide.md"), "password=synthetic-fixture");
  f.git("add", "src");
  f.git("commit", "-qm", "Pin private guidance");
  // when: the reviewed scope makes that guide mandatory
  const denied = f.cli("plan", "Change old to new", "--live");
  // then: planning skips the sensitive text and the reviewer never starts
  expect(f.prompt(0)).not.toContain("synthetic-fixture");
  expect(denied.status).toBe(1);
  expect(denied.data.stop).toContain("unsafe-source");
  expect(existsSync(join(f.home, "call-1"))).toBe(false);
});

it("plans around unrelated tracked symlinks without exposing their targets", ({
  onTestFinished,
}) => {
  // given: a link to private data outside the repository
  const f = projectCli();
  onTestFinished(f.dispose);
  symlinkSync(join(f.home, "answers.json"), join(f.repo, "unrelated-link"));
  f.git("add", "unrelated-link");
  f.git("commit", "-qm", "Record link");
  // when: planning and reviewing the regular target
  const plan = f.ok("plan", "Change old to new", "--live");
  // then: the view describes the omission and the role saw no link
  expect(plan.phase).toBe("reviewed");
  expect(f.prompt(1)).toContain("unrelated-link");
  expect(f.prompt(1)).not.toContain(f.home);
});

it(
  "refuses an archived v1 snapshot across the task CLI without opening a writer",
  { timeout: 10_000 },
  ({ onTestFinished }) => {
    // given: an archived snapshot with a valid digest and no writer file
    const f = projectCli();
    onTestFinished(f.dispose);
    const {
      directory,
      task: id,
      expect: checkpoint,
    } = projectCheckpoints(f).seed("ready");
    replaceTaskSnapshot(directory, {
      ...loadTask(directory),
      version: 1,
      queue: [{ summary: "Archived" }],
    });
    unlinkSync(join(directory, "writer.sqlite"));
    const database = join(directory, "task.sqlite");
    const bytes = readFileSync(database);
    const files = readdirSync(directory);
    const store = readdirSync(join(directory, ".."));
    const refs = f.git("show-ref");

    // when: the operator selects the archived ID for inspection or mutation
    for (const args of [
      ["status", id],
      ["report", id],
      ["revise", id, "Clarify the scope", "--ref", checkpoint.ref, "--live"],
      ["approve", id, "--ref", checkpoint.ref],
      ["execute", id, "--live", "--trust-project"],
      ["resume", id, "--live", "--trust-project"],
      ["accept", id, "--ref", checkpoint.head],
    ]) {
      // then: every operation refuses the snapshot without using its contents
      expect(f.cli(...args)).toMatchObject({
        status: 1,
        data: null,
        error: expect.stringContaining("Unsupported task snapshot format"),
      });
    }
    // and: listing identifies an unreadable task without decoding its details
    expect(f.ok("list")).toEqual([{ id, phase: "unavailable", created: 0 }]);
    // and: no snapshot, file, Git ref or role call changes
    expect(readFileSync(database)).toEqual(bytes);
    expect(readdirSync(directory)).toEqual(files);
    expect(readdirSync(join(directory, ".."))).toEqual(store);
    expect(f.git("show-ref")).toBe(refs);
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

// This probe changes the worker's cwd while the command is in flight.
it(
  "rechecks the selected store after async runtime verification under the writer lock",
  { concurrent: false, timeout: 10_000 },
  async ({ onTestFinished }) => {
    // given: an owner binding which was valid when the writer acquired its lock
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    const home = join(f.home, ".ai-runner-projects");
    const checkpoint = projectCheckpoints(f, home).seed("approved");
    const database = join(checkpoint.directory, "task.sqlite");
    const bytes = readFileSync(database);
    const effect = {
      version: 1,
      operation: "execute",
      project: f.repo,
      home,
      task: checkpoint.task,
      expect: checkpoint.expect,
    } as const;
    const identity = observeOperatorIdentity(effect, home);
    const saved = join(f.root, "original store");
    const originalCwd = process.cwd();
    const login = vi
      .spyOn(codex, "taskLogin")
      .mockImplementationOnce(async () => {
        renameSync(home, saved);
        cpSync(saved, home, { recursive: true });
        chmodSync(home, 0o700);
        return true;
      });
    const drive = vi
      .spyOn(workflow, "driveTask")
      .mockRejectedValueOnce(Error("Unexpected dispatch"));
    try {
      process.chdir(f.repo);
      // when: the private store is replaced during asynchronous runtime verification
      const request = decode([
        "--json",
        "--home",
        home,
        "task",
        "execute",
        checkpoint.task,
        "--live",
        "--trust-project",
      ]);
      // then: no reservation or dispatch follows
      await expect(
        projectCommand(request, {
          project: f.repo,
          home,
          effect,
          identity,
        }),
      ).rejects.toMatchObject({ category: "stale-state" });
      expect(drive).not.toHaveBeenCalled();
      expect(login).toHaveBeenCalledOnce();
      expect(readFileSync(database)).toEqual(bytes);
      expect(
        readFileSync(
          join(saved, "project-tasks", checkpoint.task, "task.sqlite"),
        ),
      ).toEqual(bytes);
    } finally {
      process.chdir(originalCwd);
      drive.mockRestore();
      login.mockRestore();
    }
  },
);

it("requests a concise repair for the affected detail field in the built CLI", ({
  onTestFinished,
}) => {
  // given: the tests field ended mid-sentence
  const f = projectCli();
  onTestFinished(f.dispose);
  const a = f.plan.steps[0]!;
  const plan = { ...f.plan, steps: [a, { ...a, id: "B" }] };
  const detail = {
    approach: "Check inputs.",
    tests: "Test both branches.",
    guidanceIssue: null,
  };
  f.configure({ ...f.recipe, parallel: 1 });
  f.script([
    plan,
    { ...detail, tests: " then compare the".padStart(4000, "x") },
    detail,
    detail,
    review,
  ]);
  // when: the same step receives one repair
  const result = f.ok("plan", "Change old to new", "--live");
  // then: only the requested field needs replacement and the final review sees the corrected content
  expect(f.prompt(2)).toContain("2000");
  expect(JSON.parse(f.prompt(2).split("\n").at(-1)!)).toMatchObject({
    role: "detailPlanner",
    assignment: { id: "A" },
    repairFields: ["tests"],
  });
  expect(result.phase).toBe("reviewed");
  expect(result.plan.steps[0].tests).toBe(detail.tests);
}, 10_000);

it("checks suite inputs against regular files in the pinned Git base before review and approval", ({
  onTestFinished,
}) => {
  // given: the base has input.ts, while the launcher exists only in the working copy
  const f = projectCli();
  onTestFinished(f.dispose);
  const input = "src/input.ts",
    launcher = "src/launcher.ts";
  const config = {
    ...f.recipe,
    planRevisions: 0,
    environment: {
      ...f.recipe.environment,
      suites: [
        { ...f.recipe.environment.suites[0], requiredFiles: [input, launcher] },
      ],
    },
  };
  f.configure(config);
  writeFileSync(join(f.repo, launcher), "local copy");
  // when: the plan omits the untracked file
  const result = f.cli("plan", "Change old to new", "--live");
  // then: the file on disk does not satisfy the check
  expect(result.data).toMatchObject({
    phase: "blocked",
    callCount: 1,
    stop: expect.stringContaining(launcher),
  });
  const seeded = projectCheckpoints(f).seed("reviewed");
  expect(
    f.cli("approve", seeded.task, "--ref", seeded.expect.ref, "--delegated")
      .error,
  ).toContain(launcher);
  // when: the launcher is a regular committed file in a new task
  f.git("add", launcher);
  f.git("commit", "-qm", "Pin check launcher");
  f.script([null, f.plan, review]);
  const planned = f.ok("plan", "Change old to new", "--live");
  // then: no edit permission is needed for it
  expect(planned.phase).toBe("reviewed");
  expect(planned.plan.steps[0].files).not.toContain(launcher);
}, 10_000);
