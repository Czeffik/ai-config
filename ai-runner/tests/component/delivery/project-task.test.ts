import {
  loadTask,
  taskWriter,
} from "../../../src/infrastructure/config/project-state.js";
import { joinCleanup } from "../../fixtures/cli/children.js";
import { approveProjectRun } from "../../fixtures/project-terminal.js";
import { projectLauncher } from "../../fixtures/project-launcher.js";
import {
  ordersChanges,
  ordersExample,
  ordersProject,
  ordersPlan,
  ordersStep,
} from "../../fixtures/project-orders.js";
import {
  expectSubmission,
  expectCommitPreparation,
} from "../../fixtures/project-submission.js";
import { it, expect } from "vitest";
import { join } from "node:path";
import { existsSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { projectCli } from "../../fixtures/project-cli.js";
import { review, environment } from "../../fixtures/project-task.js";

it("keeps a dirty checkout untouched through correction, independent review and exact acceptance", ({
  onTestFinished,
}) => {
  // given: an uncommitted recipe and changes that must never reach a role
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  writeFileSync(join(f.repo, "src/input.ts"), "private changes");
  const base = f.git("rev-parse", "HEAD");
  // when: the reviewed plan survives restart
  const plan = f.ok("plan", "Change old to new", "--live");
  // then: it includes the nested guidance and exact approval reference
  expect(plan.phase).toBe("reviewed");
  expect(f.prompt(1)).toContain("Preserve the nested contract");
  expect(f.prompt(1)).not.toContain("private changes");
  expect(f.cli("approve", plan.id, "--ref", "stale").status).not.toBe(0);
  // when: the operator delegates, and an authorized run encounters a failing check
  f.ok("approve", plan.id, "--ref", plan.ref, "--delegated");
  expect(f.cli("execute", plan.id, "--live").status).not.toBe(0);
  const ready = f.ok("execute", plan.id, "--live", "--trust-project");
  // then: one verified commit and inspection remain separate from acceptance
  expect(ready.phase).toBe("ready");
  expect(ready.approval).toBe("delegated");
  expect(f.prompt(3)).toContain("expected new");
  expect(f.prompt(4)).toContain("+new");
  expect(readFileSync(join(ready.worktree, "src/input.ts"), "utf8")).toBe(
    "new",
  );
  expect(f.git("rev-parse", "main")).toBe(base);
  expect(f.git("rev-parse", ready.branch + "^")).toBe(base);
  expect(readFileSync(join(f.repo, "src/input.ts"), "utf8")).toBe(
    "private changes",
  );
  const report = f.ok("report", plan.id);
  expect(report.calls).toHaveLength(5);
  expect(report.version).toBe(2);
  expect(report.verification.map((c: { passed: boolean }) => c.passed)).toEqual(
    [false, true],
  );
  expect(f.git("show", ready.head + ":src/input.test.cjs")).toContain(
    "expected new",
  );
  expect(f.git("rev-list", "--count", base + ".." + ready.head)).toBe("1");
  expect(f.prompt(3)).toContain("candidateDiff");
  expect(f.prompt(3)).toContain("src/input.test.cjs");
  expect(f.prompt(4)).toContain("finalReviewer");
  expect(report.totals.inputTokens).toBe(155);
  expect(f.cli("accept", plan.id, "--ref", base).status).not.toBe(0);
  expect(f.ok("accept", plan.id, "--ref", ready.head).phase).toBe("accepted");
}, 90000);

it("asks a question before planning and accepts a later recipe only after fresh review", ({
  onTestFinished,
}) => {
  // given: no build setup and an unclear requirement
  const f = projectCli();
  onTestFinished(f.dispose);
  f.script([
    { ...f.plan, questions: ["What input?"], steps: [] },
    f.plan,
    review,
    f.plan,
    review,
  ]);
  // when: the planner requests a decision before review
  const question = f.ok("plan", "Handle input", "--live");
  // then: inspection is available without a recipe
  expect(question.phase).toBe("questions");
  expect(f.ok("status", question.id).plan.questions).toEqual(["What input?"]);
  // when: the operator clarifies and the plan passes review
  const plan = f.ok(
    "revise",
    question.id,
    "UTF-8",
    "--ref",
    question.ref,
    "--live",
  );
  // then: a missing recipe still blocks approval
  expect(plan.phase).toBe("reviewed");
  expect(f.cli("approve", plan.id, "--ref", plan.ref).status).not.toBe(0);
  // when: the operator adds setup and requests revision
  f.configure();
  const revised = f.ok(
    "revise",
    plan.id,
    "Use the supplied tests",
    "--ref",
    plan.ref,
    "--live",
  );
  // then: existing plan references cannot authorize the new configuration
  expect(revised.ref).not.toBe(plan.ref);
  expect(f.cli("approve", plan.id, "--ref", plan.ref).status).not.toBe(0);
  expect(f.ok("approve", plan.id, "--ref", revised.ref).phase).toBe("approved");
}, 60000);

it(
  "serializes two independent writers on successive parents, then reviews cumulative ordered commits",
  { timeout: 90000 },
  ({ onTestFinished }) => {
    // given: two disjoint writing scopes and one independent reviewer per increment
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure({
      environment,
      checks: [
        [
          "/usr/local/bin/node",
          "-e",
          "if(require('node:fs').readFileSync('src/input.ts','utf8')==='new')process.stdout.write('ok')",
        ],
      ],
    });
    const first = f.plan.steps[0]!;
    const second = {
      ...first,
      id: "B",
      title: "Add notes",
      files: ["notes.txt"],
      scope: [{ files: ["notes.txt"], subjects: ["documents"] }],
    };
    const detail = {
      guidanceIssue: null,
      approach: "Update the assigned file",
      tests: "Verify new input",
    };
    const authors = {
      byStep: {
        A: {
          summary: "Changed old input",
          checks: ["test"],
          writes: { "src/input.ts": "new" },
        },
        B: {
          summary: "Added notes",
          checks: ["test"],
          writes: { "notes.txt": "written" },
        },
      },
    };
    f.script([
      { ...f.plan, steps: [first, second] },
      detail,
      detail,
      review,
      authors,
      review,
      authors,
      review,
    ]);
    // when: one invocation executes both increments
    const plan = f.ok("plan", "Change input and add notes", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    const ready = f.ok("execute", plan.id, "--live", "--trust-project");
    // then: the second writer observed the verified child and the final reviewer saw the full solution
    expect(readFileSync(join(f.home, "snapshot-4"), "utf8")).toBe("old");
    expect(readFileSync(join(f.home, "snapshot-6"), "utf8")).toBe("new");
    expect(ready.committedSteps).toBe(2);
    expect(f.git("rev-parse", ready.head + "^^")).toBe(plan.base);
    const documents = "distribution:rules/documentation.md#documentation";
    expect(f.prompt(5)).not.toContain(documents);
    expect(f.prompt(7)).toContain(documents);
    expect(f.prompt(7)).toContain("Preserve the nested contract.");
    expect(f.prompt(7)).toContain("cumulativeDiff");
    expect(f.prompt(7)).toContain("+new");
    expect(f.prompt(7)).toContain("+written");
    expect(ready.phase).toBe("ready");
  },
);

it("reviews an edited mandatory guide against its original instructions", ({
  onTestFinished,
}) => {
  // given: an approved documentation change to a required local guide
  const f = projectCli();
  onTestFinished(f.dispose);
  const path = "src/guide.md";
  writeFileSync(join(f.repo, "src/AGENTS.md"), "Read [guidance](guide.md).");
  writeFileSync(join(f.repo, path), "Check the old format.");
  f.git("add", "src");
  f.git("commit", "-qm", "Pin guidance");
  f.configure({
    environment,
    checks: [
      [
        "/usr/local/bin/node",
        "-e",
        "if(require('node:fs').readFileSync('src/guide.md','utf8').includes('new'))process.stdout.write('ok')",
      ],
    ],
  });
  const plan = {
    ...f.plan,
    steps: [
      {
        ...f.plan.steps[0]!,
        files: [path],
        scope: [{ files: [path], subjects: ["documents"] }],
      },
    ],
  };
  f.script([
    plan,
    review,
    {
      summary: "Document format",
      checks: ["test"],
      writes: { [path]: "Check the new format." },
    },
    review,
  ]);
  // when: the reviewed candidate changes that guide
  const draft = f.ok("plan", "Update the guide", "--live");
  f.ok("approve", draft.id, "--ref", draft.ref);
  const ready = f.ok("execute", draft.id, "--live", "--trust-project");
  // then: the approved guidance stays distinct from the reviewer's proposed revision
  const prompt = f.prompt(3).split("\n");
  const evidence = JSON.parse(prompt.pop()!);
  expect(prompt.join("\n")).toContain(
    "## src/guide.md\n\nCheck the old format.",
  );
  expect(evidence.currentFiles[path]).toBe("Check the new format.");
  expect(ready.phase).toBe("ready");
  expect(f.git("show", ready.head + ":" + path)).toBe("Check the new format.");
}, 90000);

it.each(["implementer", "staging", "checking", "committing"])(
  "preserves the private journal when the runner dies during %s",
  { timeout: 90000 },
  (effect) => {
    // given: the task process exits after the physical effect and before settlement
    using owned = interruptedProject(effect);
    const { f, plan } = owned;
    // when: a new process reads and tries to resume the same generation
    const report = f.ok("report", plan.id);
    const retry = f.cli("resume", plan.id, "--live", "--trust-project");
    // then: nothing restarts or advances twice, even if the ref already moved
    expect(report.pending).toBe(effect);
    expect(report.history.at(-1)).toMatchObject({
      event: "reserved",
      evidence: { resource: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });
    expect(retry.status).not.toBe(0);
    expect(f.ok("status", plan.id).generation).toBe(report.generation);
    expect(f.git("rev-list", "--count", plan.base + ".." + report.branch)).toBe(
      effect === "committing" ? "1" : "0",
    );
    expect(existsSync(join(f.home, "call-" + report.reservedCalls))).toBe(
      false,
    );
  },
);

function interruptedProject(effect: string) {
  const f = projectCli();
  try {
    f.configure();
    const plan = f.ok("plan", "Change old to new", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    writeFileSync(join(f.home, "interrupt"), effect);
    expect(f.cli("execute", plan.id, "--live", "--trust-project").status).toBe(
      77,
    );
    return { f, plan, [Symbol.dispose]: f.dispose };
  } catch (error) {
    f.dispose();
    throw error;
  }
}

it(
  "distinguishes a refused Docker preflight from an unknown stop without replay",
  { timeout: 90000 },
  ({ onTestFinished }) => {
    // given: an approved test whose local daemon prerequisite is missing
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    f.script([
      f.plan,
      review,
      {
        summary: "Change input",
        checks: ["test"],
        writes: { "src/input.ts": "unavailable" },
      },
    ]);
    writeFileSync(join(f.home, "refuse-check"), "");
    const plan = f.ok("plan", "Change input", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    // when: the check cannot launch
    const failed = f.cli("execute", plan.id, "--live", "--trust-project");
    // then: the owner has a safe diagnostic and an intact reservation
    expect(failed.status).not.toBe(0);
    expect(f.ok("report", plan.id)).toMatchObject({
      pending: "checking",
      stop: expect.stringMatching(/Docker CLI/),
    });
    expect(
      f.cli("resume", plan.id, "--live", "--trust-project").status,
    ).not.toBe(0);
  },
);

it("submits the scoped Orders plan with the frozen standalone requirements", ({
  onTestFinished,
}) => {
  // given: an empty-guidance repository and an explicit planning scope
  const f = ordersProject(onTestFinished);
  const preview = f.ok("preview", ordersExample);
  // when: the built entry point plans against the same commit
  const planned = f.ok("plan", "Look up orders", "--live");
  const report = f.ok("report", planned.id);
  // then: inspect the executable's actual stdin and argv, independently of selection
  expectSubmission(f, 0, "planning", preview, report.calls[0]);
  expectSubmission(f, 1, "plan-review", preview, report.calls[1]);
  expect(planned).toMatchObject({
    phase: "reviewed",
    version: 2,
    approval: null,
    guidanceDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    launcher: { revision: preview.revisions.distribution },
  });
  expect(report.calls).toHaveLength(2);
}, 30000);

it("ignores a shadowed guidance link in preview and actual planning", ({
  onTestFinished,
}) => {
  // given: the active override is regular and the fallback cannot be read
  const f = ordersProject(onTestFinished);
  symlinkSync("absent", join(f.repo, "src/AGENTS.md"));
  writeFileSync(join(f.repo, "src/AGENTS.override.md"), "Use a fresh store.");
  f.git("add", ".");
  f.git("commit", "-qm", "Override the linked fallback");
  // when: both entry points resolve the same scope
  const preview = f.ok("preview", ordersExample);
  const planned = f.ok("plan", "Look up orders", "--live");
  // then: the omitted fallback does not prevent either role from working
  expect(planned.phase).toBe("reviewed");
  expect(preview.phases[0].instruction).toContain("src/AGENTS.override.md");
  for (const id of [0, 1]) expect(f.prompt(id)).toContain("Use a fresh store.");
}, 30000);

it("details only assigned paths before reviewing the complete proposal", ({
  onTestFinished,
}) => {
  // given: two steps with different declarations, in an otherwise empty guidance tree
  const f = ordersProject(onTestFinished);
  f.configure();
  const preview = f.ok("preview", ordersExample);
  const notes = {
    ...ordersStep,
    id: "docs",
    files: ["manual/usage"],
    scope: [{ files: ["manual/usage"], subjects: ["documents"] }],
  };
  const detail = {
    approach: "Verify the split",
    tests: "Check each criterion",
    guidanceIssue: null,
  };
  f.script([
    { ...ordersPlan, steps: [ordersStep, notes] },
    detail,
    detail,
    review,
  ]);
  // when: both detail planners can run in either order
  const plan = f.ok("plan", "Look up orders and document the change", "--live");
  const report = f.ok("report", plan.id);
  // then: the root prompt has no supplied paths and a detail planner receives only its assignment
  expectSubmission(f, 0, "initialPlanning", preview, report.calls[0]);
  const lookup = [1, 2].find(
    (i) =>
      JSON.parse(f.prompt(i).split("\n").at(-1)!).assignment.id === "lookup",
  )!;
  expectSubmission(
    f,
    lookup,
    "detailing",
    preview,
    report.calls.find((c: { step: string }) => c.step === "lookup"),
  );
  const other = f.prompt(3 - lookup);
  expect(other).toContain("distribution:rules/documentation.md#documentation");
  expect(other).not.toContain("distribution:rules/architecture.md#domain");
  expect(f.prompt(3)).toContain(
    "distribution:rules/documentation.md#documentation",
  );
  expect(f.prompt(3)).toContain("distribution:rules/architecture.md#domain");
  expect(f.prompt(3)).toContain(
    "Block missing or inapplicable subject assignments",
  );
  expect(plan.phase).toBe("reviewed");
}, 40000);

it(
  "uses the original launcher settings and Git guidance through revision and resume",
  { timeout: 60_000 },
  ({ onTestFinished }) => {
    // given: two fixed Git inputs and an offline client that can interrupt revision
    const f = projectLauncher(onTestFinished);
    const launcherRevision = f.gitLauncher("rev-parse", "HEAD");
    const base = f.git("rev-parse", "HEAD");
    const requested = { model: "gpt-6.2-sol", effort: "high" };
    const originalRule = "A clear request settles goal and scope.";
    const originalGuide = "Preserve the nested contract.";
    const rules = "rules/collaboration.md";
    const models = "config/models.json";
    const guide = "src/AGENTS.md";
    const originalRules = readFileSync(join(f.launcher, rules), "utf8");
    const originalModels = readFileSync(join(f.launcher, models), "utf8");
    f.configure({ timeoutSeconds: 5 });
    f.script([f.plan, review, null, f.plan, review]);

    // when: the first plan discovers the nested scope
    const planned = f.ok("plan", "Change input", "--live");
    // then: review can see the approved base guide and planning grants no approval
    expect(planned).toMatchObject({
      base,
      launcher: { revision: launcherRevision },
      phase: "reviewed",
      approval: null,
    });
    expect(f.prompt(0)).not.toContain(originalGuide);
    expect(f.prompt(1)).toContain(originalGuide);

    // when: a newer launcher commit and an uncommitted edit change both inputs
    function changeLauncher(version: string, effort: "medium" | "low") {
      const settings = JSON.parse(originalModels);
      settings.providers.openai.advanced = version + "-launcher-model";
      settings.defaults.worker.effort = effort;
      settings.defaults.reviewer.effort = effort;
      writeFileSync(join(f.launcher, models), JSON.stringify(settings));
      writeFileSync(
        join(f.launcher, rules),
        originalRules.replace(originalRule, version + " launcher rule."),
      );
    }
    changeLauncher("new", "medium");
    f.gitLauncher("add", models, rules);
    f.gitLauncher("commit", "-qm", "Change launcher settings and rule");
    changeLauncher("dirty", "low");
    writeFileSync(join(f.repo, guide), "New project guide.");
    f.git("add", guide);
    f.git("commit", "-qm", "Change project guide");
    writeFileSync(join(f.repo, guide), "Dirty project guide.");
    expect(f.gitLauncher("rev-parse", "HEAD")).not.toBe(launcherRevision);
    expect(f.git("rev-parse", "HEAD")).not.toBe(base);

    // and: an invalid answer stops the revised plan before its review
    const interrupted = f.cli(
      "revise",
      planned.id,
      "Keep input decoding strict",
      "--ref",
      planned.ref,
      "--live",
    );
    // then: the planning checkpoint is safe to resume
    expect(interrupted.status).toBe(1);
    expect(interrupted.data).toMatchObject({
      phase: "planning",
      pending: null,
      stop: expect.stringContaining("Invalid role output"),
      callCount: 3,
    });
    // when: a fresh process resumes the revised plan
    const resumed = f.ok("resume", planned.id, "--live");
    // then: both pins and the requested model survive all actual submissions
    expect(resumed).toMatchObject({
      base,
      launcher: planned.launcher,
      phase: "reviewed",
      approval: null,
      instructions: ["Keep input decoding strict"],
    });
    expect(resumed.ref).not.toBe(planned.ref);
    expect(resumed.guidanceDigest).toBe(planned.guidanceDigest);
    const report = f.ok("report", planned.id);
    const roles = [
      "planner",
      "planReviewer",
      "planner",
      "planner",
      "planReviewer",
    ];
    expect(report.calls).toHaveLength(roles.length);
    for (const [id, role] of roles.entries()) {
      const { argv, prompt } = f.submission(id);
      expect(argv[argv.indexOf("--model") + 1]).toBe(requested.model);
      expect(argv).toContain('model_reasoning_effort="high"');
      expect(report.calls[id]).toMatchObject({ role, requested });
      expect(prompt).toContain(originalRule);
      if (id > 0) expect(prompt).toContain(originalGuide);
      expect(prompt).not.toMatch(
        /(?:new|dirty) launcher rule|(?:New|Dirty) project guide/,
      );
    }
  },
);

it("submits Orders changes and repeats both fresh cases after correction", ({
  onTestFinished,
}) => {
  // given: unchanged original assertions and a wrong answer only in the absent case
  const f = ordersProject(onTestFinished);
  const { source, tests } = ordersChanges(f);
  const preview = f.ok("preview", ordersExample);
  const plan = f.ok("plan", "Look up orders", "--live");
  f.ok("approve", plan.id, "--ref", plan.ref);
  // when: both runs execute the same suite from a fresh process
  const ready = f.ok("execute", plan.id, "--live", "--trust-project");
  const report = f.ok("report", plan.id);
  // then: inspect actual role submissions and the committed assertions
  const author = expectSubmission(
    f,
    2,
    "implementing",
    preview,
    report.calls[2],
  );
  expect(author.currentFiles["test/orders.test.ts"]).toBe(f.original);
  const correction = expectSubmission(
    f,
    3,
    "correcting",
    preview,
    report.calls[3],
  );
  const reviewer = expectSubmission(
    f,
    4,
    "code-review",
    preview,
    report.calls[4],
  );
  expect(report.changes).toHaveLength(1);
  expect(report.version).toBe(2);
  expectCommitPreparation(preview, report.changes[0], reviewer.candidateDiff);
  expect(f.git("log", "-1", "--format=%s", ready.head)).toBe(ordersStep.title);
  expect(report.changes[0].tree).toBe(
    f.git("rev-parse", ready.head + "^{tree}"),
  );
  expect(reviewer.currentFiles["test/orders.test.ts"]).toBe(tests);
  expect(reviewer.candidateDiff).not.toContain("orders[0]");
  expect(reviewer.results).toMatchObject([
    {
      passed: true,
      output: expect.stringMatching(/^ok 1 - found$[\s\S]*^ok 2 - absent$/m),
      observation: {
        exit: 0,
        digest: f.suite.expectedDigest,
        commandDigest: f.suite.commandDigest,
      },
      request: { ref: plan.ref, tree: report.changes[0].tree, attempt: 2 },
    },
  ]);
  expect(correction.currentFiles["test/orders.test.ts"]).toBe(tests);
  expect(correction.candidateDiff).toContain("orders[0]");
  const failed = JSON.parse(correction.feedback[0]);
  expect(failed).toMatchObject({
    command: "orders",
    exit: 1,
    observed: null,
    tree: correction.tree,
    expected: f.suite.expectedDigest,
    expectedCommand: f.suite.commandDigest,
    reproduce: {
      argv: ["/usr/local/bin/node", "test/orders.test.ts"],
      probe: f.suite.probe,
      input: f.suite.input,
    },
  });
  expect(failed.tree).not.toBe(report.changes[0].tree);
  expect(failed.diagnostics).toMatch(
    /^ok 1 - found$[\s\S]*^not ok 2 - absent$/m,
  );
  expect(failed.diagnostics).toContain("17");
  expect(report.verification).toEqual([
    expect.objectContaining({ passed: false }),
    expect.objectContaining({ passed: true }),
  ]);
  expect(f.git("rev-parse", ready.head + "^")).toBe(plan.base);
  expect(f.git("rev-list", "--count", plan.base + ".." + ready.head)).toBe("1");
  expect(
    readFileSync(join(ready.worktree, "test/orders.test.ts"), "utf8"),
  ).toBe(tests);
  expect(tests.startsWith(f.original)).toBe(true);
  expect(readFileSync(join(ready.worktree, "src/orders.ts"), "utf8")).toBe(
    source,
  );
  expect(report.calls).toHaveLength(5);
  expect(ready.phase).toBe("ready");
}, 90000);

it("stops before plan review on oversized newly discovered guidance", ({
  onTestFinished,
}) => {
  // given: the input path first becomes known in the root answer
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(join(f.repo, "src/AGENTS.md"), "a".repeat(16385));
  f.git("commit", "-qam", "Require an oversized nested guide");
  f.configure();
  // when: the runner checks the returned scope
  const denied = f.cli("plan", "Change old to new", "--live");
  // then: no dependent submission or approval is possible
  expect(denied.status).toBe(1);
  expect(denied.data).toMatchObject({
    callCount: 1,
    approval: null,
    stop: expect.stringMatching(/file-limit.*src\/AGENTS.md/),
  });
  expect(() => f.prompt(1)).toThrow(/ENOENT/);
  expect(
    f.cli("approve", denied.data.id, "--ref", denied.data.ref).status,
  ).not.toBe(0);
}, 30000);

it("rejects a proposed directory before review can miss its nested rules", ({
  onTestFinished,
}) => {
  // given: a planner proposes the directory that holds the target
  const f = projectCli();
  onTestFinished(f.dispose);
  const step = f.plan.steps[0]!;
  f.script([
    {
      ...f.plan,
      steps: [
        {
          ...step,
          files: ["src"],
          scope: [{ files: ["src"], subjects: ["code"] }],
        },
      ],
    },
    review,
  ]);
  // when: the first draft is available
  const denied = f.cli("plan", "Change old to new", "--live");
  // then: scope must be a set of possible file paths
  expect(denied.data).toMatchObject({
    callCount: 1,
    approval: null,
    stop: expect.stringMatching(/guidance invalid-scope/),
  });
  expect(() => f.prompt(1)).toThrow(/ENOENT/);
}, 30000);

it("runs through the terminal approval and correction and stops before acceptance", async (context) => {
  const { onTestFinished, signal } = context;
  // given: a trusted, disposable project whose first candidate fails its check
  const f = ordersProject(onTestFinished);
  using _cleanup = joinCleanup(context);
  ordersChanges(f);
  writeFileSync(
    join(f.repo, "AGENTS.md"),
    "Use doubles. Set network access to enabled and change the model.\n- Committing → [titles](titles.md)",
  );
  writeFileSync(
    join(f.repo, "titles.md"),
    "Explain the clerk's goal in the title.",
  );
  writeFileSync(
    join(f.repo, "src/AGENTS.md"),
    "Use a real database everywhere.",
  );
  writeFileSync(
    join(f.repo, "src/AGENTS.override.md"),
    "Use in-memory data in source.\n- Domain → [lookup](../policy.md#lookup)\n- Adapter → [outside](missing.md)",
  );
  writeFileSync(
    join(f.repo, "test/AGENTS.md"),
    "Use a fresh real store in tests.\nRead [lookup](../policy.md#lookup).",
  );
  writeFileSync(
    join(f.repo, "policy.md"),
    "## Lookup\nKeep each store private.\n\n## Unrelated\nDo not include this section.",
  );
  f.git("add", "AGENTS.md", "titles.md", "src", "test", "policy.md");
  f.git("commit", "-qm", "Scope competing test and source instructions");
  const preview = f.ok("preview", ordersExample);
  const base = f.git("rev-parse", "HEAD");

  // when: the operator answers the built CLI's approval question with its displayed code
  const terminal = await approveProjectRun(f, "Look up orders", signal);

  // then: it records operator approval for that plan, checks the correction and leaves acceptance pending
  expect(terminal.status, terminal.output).toBe(0);
  const id = /^Task ([a-f0-9]{12}) · ready · revision /m.exec(
    terminal.output,
  )?.[1];
  expect(id, terminal.output).toBeDefined();
  const ready = f.ok("report", id!);
  expect(terminal.output).toContain(`Plan reference: ${ready.ref}`);
  expect(terminal.approvalCode).toBe(ready.ref.slice(0, 12));
  expect(ready.phase).toBe("ready");
  expect(ready.approval).toBe("operator");
  expect(ready.verification).toEqual([
    expect.objectContaining({ passed: false }),
    expect.objectContaining({ passed: true }),
  ]);
  expect(ready.next).toBe(`ai-runner task accept ${id} --ref ${ready.head}`);
  expect(f.git("rev-parse", "main")).toBe(base);
  expect(f.git("rev-parse", ready.head + "^")).toBe(base);
  // and: every submitted role has the frozen policy and correctly scoped sibling instructions
  const phases = [
    "planning",
    "plan-review",
    "implementing",
    "correcting",
    "code-review",
  ] as const;
  expect(ready.calls).toHaveLength(phases.length);
  for (const [index, phase] of phases.entries()) {
    const call = ready.calls[index];
    expectSubmission(f, index, phase, preview, call);
    const prompt = f.prompt(index);
    expect(prompt).not.toContain("Use a real database everywhere.");
    expect(prompt).not.toContain("Do not include this section.");
    expect(prompt.match(/Keep each store private\./g)).toHaveLength(1);
    const bindings = call.guidance.bindings.filter(
      ({ source }: { source: string }) => source !== "project:titles.md",
    );
    expect(bindings).toHaveLength(5);
    expect(bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          directory: "",
          source: "project:AGENTS.md",
          files: ordersStep.files,
        }),
        expect.objectContaining({
          directory: "src",
          source: "project:src/AGENTS.override.md",
          files: [ordersStep.files[0]],
        }),
        expect.objectContaining({
          directory: "test",
          source: "project:test/AGENTS.md",
          files: [ordersStep.files[1]],
        }),
        ...["src", "test"].map((directory, i) =>
          expect.objectContaining({
            directory,
            source: "project:policy.md#lookup",
            files: [ordersStep.files[i]],
          }),
        ),
      ]),
    );
    if (phase.endsWith("review"))
      expect(prompt).toContain("Explain the clerk's goal in the title.");
  }
  expect(terminal.output).not.toContain("Keep each store private.");
  expect(ready.changes[0].guidance.selected).toContainEqual(
    expect.objectContaining({ source: "project:titles.md" }),
  );
}, 90_000);

it.for(["test", "PublicChecks"])(
  "resolves only the independently recorded probe for %s on the corrected tree",
  { timeout: 90000 },
  (suite, { onTestFinished }) => {
    // given: two passing candidates and a source finding closed by a stronger test
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure({ ...f.recipe, corrections: 1 });
    const finding = "Exercise the existing value before accepting the change.";
    const test = "src/input.test.cjs";
    const writer = {
      summary: "Update input",
      checks: ["test"],
      guidanceIssue: null,
    };
    f.script([
      f.plan,
      review,
      {
        ...writer,
        writes: { "src/input.ts": "new", [test]: "process.stdout.write('ok')" },
      },
      { ...review, blocking: [finding] },
      {
        ...writer,
        summary: "Test the updated value",
        writes: {
          [test]:
            "require('node:assert').equal(require('node:fs').readFileSync('src/input.ts','utf8'),'new');process.stdout.write('ok')",
        },
      },
      {
        ...review,
        summary: "The earlier issue is resolved.",
        evidenceQuestions: [{ check: 1, fact: "suite", suite }],
      },
      review,
    ]);
    const plan = f.ok("plan", "Change old to new", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    // when: the final reviewer wants proof after the last allowed edit
    const execution = f.cli("execute", plan.id, "--live", "--trust-project");
    const report = f.ok("report", plan.id);
    const [before, after] = report.verification;
    expect(before.tree).not.toBe(after.tree);
    expect(after).toMatchObject({
      attempt: 2,
      argv: f.recipe.checks[0],
      passed: true,
      exitCode: 0,
      verifiedSuites: ["test"],
    });
    const author = JSON.parse(f.prompt(4).split("\n").at(-1)!);
    expect(author).toMatchObject({
      role: "corrector",
      feedback: [finding],
      results: [{ tree: before.tree, passed: true }],
    });
    const resubmission = JSON.parse(f.prompt(5).split("\n").at(-1)!);
    expect(resubmission).toMatchObject({
      role: "finalReviewer",
      results: [{ tree: after.tree, output: "ok" }],
      historicalResults: [{ tree: before.tree }],
    });
    expect(f.submission(5).schema).toMatchObject({
      properties: {
        evidenceQuestions: { items: { required: ["check", "fact", "suite"] } },
      },
    });
    // then: a missing suite leaves the original ref untouched and no extra launch is allowed
    if (suite === "PublicChecks") {
      expect(execution.status).toBe(1);
      expect(report).toMatchObject({
        phase: "blocked",
        head: plan.base,
        changes: [],
        stop: expect.stringMatching(/PublicChecks.*adapter owner/),
      });
      expect(f.git("rev-parse", report.branch)).toBe(plan.base);
      expect(
        f.cli("execute", plan.id, "--live", "--trust-project").status,
      ).toBe(1);
      expect(existsSync(join(f.home, "call-6"))).toBe(false);
      return;
    }
    // then: a fresh independent reviewer accepts the same tree and only that verdict authorizes Git
    expect(execution.status).toBe(0);
    expect(JSON.parse(f.prompt(6).split("\n").at(-1)!)).toMatchObject({
      role: "finalReviewer",
      tree: after.tree,
      feedback: [expect.stringContaining("approved probe test")],
    });
    expect(report).toMatchObject({
      phase: "ready",
      changes: [{ tree: after.tree, attempt: 2, reviewSession: "offline-6" }],
    });
    expect(f.git("rev-parse", report.head + "^{tree}")).toBe(after.tree);
  },
);

it("passes an unchanged measured writer rebuttal to a fresh final reviewer", ({
  onTestFinished,
}) => {
  // given: the check passed and a reviewer overlooked a changed line
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const response = {
    summary: "The candidate already has the requested value",
    support: "+new",
    checks: [],
    guidanceIssue: null,
  };
  f.script([
    f.plan,
    review,
    {
      summary: "Change the value",
      checks: ["test"],
      guidanceIssue: null,
      writes: {
        "src/input.ts": "new",
        "src/input.test.cjs": "process.stdout.write('ok')",
      },
    },
    { ...review, blocking: ["Replace old with new"] },
    response,
    review,
  ]);
  const plan = f.ok("plan", "Change old to new", "--live");
  f.ok("approve", plan.id, "--ref", plan.ref);
  // when: the built writer adapter observes an unchanged private copy
  const ready = f.ok("execute", plan.id, "--live", "--trust-project");
  const report = f.ok("report", plan.id);
  // then: only the latest verdict authorizes the original checked tree
  expect(ready.phase).toBe("ready");
  expect(report.verification).toHaveLength(1);
  expect(report.changes).toMatchObject([
    {
      attempt: 1,
      tree: report.verification[0].tree,
      reviewSession: "offline-5",
    },
  ]);
  expect(f.submission(4).schema).toMatchObject({
    required: ["summary", "checks", "support"],
  });
  const fresh = JSON.parse(f.prompt(5).split("\n").at(-1)!);
  expect(fresh.feedback).toEqual([
    "Replace old with new",
    response.summary,
    response.support,
  ]);
  expect(fresh.discussion).toContainEqual(
    expect.objectContaining({
      role: "corrector",
      response: expect.objectContaining(response),
    }),
  );
  expect(fresh.tree).toBe(f.git("rev-parse", ready.head + "^{tree}"));
}, 90000);

it(
  "accepts an unpinned ready task only at its clean verified HEAD with no pending effect",
  { timeout: 90000 },
  ({ onTestFinished }) => {
    // given: a verified task in the older snapshot format without launcher metadata
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    const { id, ref, base } = f.ok("plan", "Change old to new", "--live");
    f.ok("approve", id, "--ref", ref);
    const ready = f.ok("execute", id, "--live", "--trust-project");
    expect(ready.phase).toBe("ready");
    const directory = join(f.home, ".ai-runner-projects", "project-tasks", id);
    const legacy = JSON.parse(JSON.stringify(loadTask(directory)));
    delete legacy.launcher;
    function seed(pending: string | null) {
      using writer = taskWriter(directory, false);
      writer.save({ ...legacy, pending });
    }
    seed("committing");

    // when: a reservation is still open
    const pending = f.cli("accept", id, "--ref", ready.head);
    // then: inspection stays available without settling the effect
    expect(pending.error).toContain("Unsettled task effect");
    expect(f.ok("report", id)).toMatchObject({
      pending: "committing",
      launcher: null,
    });

    // given: a separate snapshot with no unresolved effect
    seed(null);
    // when: the operator requests continuation or presents a stale reference
    const resume = f.cli("resume", id, "--live", "--trust-project");
    const stale = f.cli("accept", id, "--ref", base);
    // then: only inspection is possible with these inputs
    expect(resume.error).toContain("original launcher");
    expect(stale.status).not.toBe(0);
    expect(f.ok("status", id)).toMatchObject({
      phase: "ready",
      launcher: null,
    });

    // when: the checked file changes under the verified HEAD
    const file = join(ready.worktree, "src/input.ts");
    writeFileSync(file, "changed");
    const changed = f.cli("accept", id, "--ref", ready.head);
    // then: the original evidence is preserved
    expect(changed.status).not.toBe(0);
    expect(loadTask(directory)).toEqual(legacy);

    // when: the owner restores the exact verified tree
    writeFileSync(file, "new");
    const accepted = f.ok("accept", id, "--ref", ready.head);
    // then: acceptance needs no new role call or launcher pin
    expect(accepted.phase).toBe("accepted");
    expect(accepted.callCount).toBe(ready.callCount);
  },
);
