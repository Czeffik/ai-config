import {
  ordersExample,
  ordersProject,
  ordersPlan,
  ordersStep,
} from "../../fixtures/project-orders.js";
import { expectSubmission } from "../../fixtures/project-submission.js";
import { it, expect } from "vitest";
import { join } from "node:path";
import {
  existsSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { projectCli } from "../../fixtures/project-cli.js";
import {
  commitProjectLinks,
  gitlinkPath,
} from "../../fixtures/project-links.js";
import {
  edit,
  environment,
  exampleDraft,
  review,
} from "../../fixtures/project-task.js";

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
  expect(JSON.parse(f.prompt(1).split("\n").at(-1)!)).not.toHaveProperty(
    "planApproval",
  );
  for (const index of [2, 3, 4]) {
    const input = JSON.parse(f.prompt(index).split("\n").at(-1)!);
    expect(input.planApproval).toEqual({
      ref: plan.ref,
      actor: "delegated",
      reviewPassed: true,
      reviewSession: "offline-1",
    });
    expect(input.verifiedSteps).toEqual([]);
  }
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

  // when: the operator supplies a stale ref or changes the verified worktree
  expect(f.cli("accept", plan.id, "--ref", base).status).not.toBe(0);
  const file = join(ready.worktree, "src/input.ts");
  writeFileSync(file, "changed");
  expect(f.cli("accept", plan.id, "--ref", ready.head).status).not.toBe(0);
  // then: the original evidence is preserved
  expect(f.ok("report", plan.id)).toEqual(report);

  // when: the owner restores the exact verified tree
  writeFileSync(file, "new");
  // then: acceptance needs no new role call
  expect(f.ok("accept", plan.id, "--ref", ready.head)).toMatchObject({
    phase: "accepted",
    callCount: ready.callCount,
  });
}, 90000);

it("corrects a known omission after passing checks and reviews only the completed candidate", ({
  onTestFinished,
}) => {
  // given: the check can pass before the assigned test includes its missing case
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const test = "process.stdout.write('ok')";
  const incomplete = "Add an assertion for the changed input value.";
  f.script([
    f.plan,
    review,
    {
      ...edit,
      incomplete,
      writes: { "src/input.ts": "new", "src/input.test.cjs": test },
    },
    {
      ...edit,
      incomplete: null,
      support: null,
      writes: {
        "src/input.test.cjs":
          "require('node:assert/strict').equal(require('node:fs').readFileSync('src/input.ts', 'utf8'), 'new');\n" +
          test,
      },
    },
    review,
  ]);

  const plan = f.ok(
    "plan",
    "Change old to new and exercise the new value",
    "--live",
  );
  f.ok("approve", plan.id, "--ref", plan.ref);
  const ready = f.ok("execute", plan.id, "--live", "--trust-project");

  // then: the corrector sees the known omission alongside the original passing check
  const report = f.ok("report", plan.id);
  const [first, fresh] = report.verification;
  expect(first).toMatchObject({ attempt: 1, passed: true });
  expect(fresh).toMatchObject({ attempt: 2, passed: true });
  expect(fresh.tree).not.toBe(first.tree);
  expect(report.calls.map((call: { role: string }) => call.role)).toEqual([
    "planner",
    "planReviewer",
    "implementer",
    "corrector",
    "finalReviewer",
  ]);
  const correction = JSON.parse(f.prompt(3).split("\n").at(-1)!);
  expect(correction).toMatchObject({
    feedback: [expect.stringContaining(incomplete)],
    results: [{ attempt: 1, tree: first.tree, passed: true }],
    discussion: [{ role: "implementer", response: { incomplete } }],
  });
  const verdict = JSON.parse(f.prompt(4).split("\n").at(-1)!);
  expect(verdict).toMatchObject({
    results: [{ attempt: 2, tree: fresh.tree, passed: true }],
  });
  expect(ready.phase).toBe("ready");
  expect(report.changes).toMatchObject([
    { attempt: 2, tree: fresh.tree, reviewSession: "offline-4" },
  ]);
  expect(f.git("rev-parse", ready.head + "^{tree}")).toBe(fresh.tree);
}, 90000);

it("checks and reviews both sides of a move and a deletion through correction", ({
  onTestFinished,
}) => {
  // given: an approved move out of a directory and an obsolete empty file
  const f = projectCli();
  onTestFinished(f.dispose);
  const from = "legacy/value.txt";
  const to = "src/value.txt";
  const obsolete = "vendor/obsolete.txt";
  mkdirSync(join(f.repo, "legacy"));
  mkdirSync(join(f.repo, "vendor"));
  writeFileSync(join(f.repo, from), "payload\n");
  writeFileSync(join(f.repo, obsolete), "");
  f.git("add", from, obsolete);
  f.git("commit", "-qm", "Track the legacy value and empty stub");
  commitProjectLinks(f.repo, f.git);
  const step = f.plan.steps[0]!;
  const files = [...step.files, from, to, obsolete];
  const scope = [{ files, subjects: ["code"] }];
  const test = `const fs = require('node:fs');
if (fs.existsSync('legacy/value.txt') || fs.existsSync('vendor/obsolete.txt')) throw Error('obsolete file');
if (fs.readFileSync('src/value.txt', 'utf8') !== 'payload\\n') throw Error('missing value');
if (fs.readFileSync('src/input.ts', 'utf8') !== 'new') throw Error('expected new');
process.stdout.write('ok');`;
  f.configure();
  f.script([
    { ...f.plan, steps: [{ ...step, files, scope }] },
    review,
    {
      ...edit,
      writes: {
        [from]: null,
        [to]: "payload\n",
        [obsolete]: null,
        "src/input.ts": "bad",
        "src/input.test.cjs": test,
      },
    },
    { ...edit, support: null, writes: { "src/input.ts": "new" } },
    review,
  ]);

  // when: the first check requests a correction in the moved tree
  const plan = f.ok("plan", "Move the value and remove the stub", "--live");
  f.ok("approve", plan.id, "--ref", plan.ref);
  const ready = f.ok("execute", plan.id, "--live", "--trust-project");

  // then: correction and final review both receive the complete path changes
  expect(ready.phase).toBe("ready");
  for (const id of [3, 4]) {
    const { candidateDiff, currentFiles } = JSON.parse(
      f.prompt(id).split("\n").at(-1)!,
    );
    expect(candidateDiff).toContain(
      `diff --git a/${from} b/${from}\ndeleted file mode`,
    );
    expect(candidateDiff).toContain(
      `diff --git a/${obsolete} b/${obsolete}\ndeleted file mode`,
    );
    expect(candidateDiff).toContain(
      `diff --git a/${to} b/${to}\nnew file mode`,
    );
    expect(currentFiles[to]).toBe("payload\n");
    expect(currentFiles[from]).toBeUndefined();
    expect(currentFiles[obsolete]).toBeUndefined();
  }
  // and: Git records one verified child without touching the source checkout
  expect(f.git("rev-parse", ready.head + "^")).toBe(plan.base);
  expect(f.git("ls-tree", ready.head, "--", from, obsolete)).toBe("");
  expect(f.git("rev-parse", ready.head + ":" + gitlinkPath)).toBe(
    f.git("rev-parse", plan.base + ":" + gitlinkPath),
  );
  expect(f.git("rev-parse", ready.head + ":" + to)).toBe(
    f.git("rev-parse", plan.base + ":" + from),
  );
  expect(f.git("status", "--short", "--", from, to, obsolete)).toBe("");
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

it("keeps open review findings and a planner response through an owner clarification", ({
  onTestFinished,
}) => {
  // given: an automatic revision answers a false objection and needs one owner decision
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const findings = [
    "The commit subject is absent.",
    "Isolate the CLI mapping.",
  ];
  const response = "Step A already supplies the subject under title mode.";
  const clarification = "Keep the handler signature and production wiring.";
  const revised = {
    ...f.plan,
    summary:
      "Use a recording service to verify the command, count and response.",
  };
  f.script([
    f.plan,
    { ...review, blocking: findings },
    {
      ...f.plan,
      steps: [],
      summary: response,
      questions: ["Which API must stay stable?"],
    },
    revised,
    review,
  ]);
  const paused = f.ok("plan", "Test the CLI", "--live");
  expect(paused.phase).toBe("questions");

  // when: the owner clarifies the contract in a new process
  const replacement = f.ok(
    "revise",
    paused.id,
    clarification,
    "--ref",
    paused.ref,
    "--live",
  );

  // then: both new roles can assess the outstanding work and the rebuttal
  for (const index of [3, 4]) {
    const input = JSON.parse(f.prompt(index).split("\n").at(-1)!);
    expect(input.ownerInput).toEqual([clarification]);
    expect(input.feedback).toEqual(findings);
    expect(input.planDiscussion).toEqual([
      expect.stringContaining(response),
      expect.stringContaining("Which API must stay stable?"),
    ]);
  }
  expect(JSON.parse(f.prompt(4).split("\n").at(-1)!).plan).toEqual(revised);
  expect(replacement).toMatchObject({
    phase: "reviewed",
    approval: null,
    callCount: 5,
  });
  expect(replacement.ref).not.toBe(paused.ref);
  expect(f.cli("approve", paused.id, "--ref", paused.ref).status).not.toBe(0);
  expect(f.ok("approve", paused.id, "--ref", replacement.ref).phase).toBe(
    "approved",
  );
}, 30000);

const inputCheck =
  "if(require('node:fs').readFileSync('src/input.ts','utf8')!=='new'){ console.error('expected new');process.exit(1) }process.stdout.write('ok')";

it.for([undefined, "writer", "runner"] as const)(
  "runs approved checks in order after correction with checkInitiation %s",
  { timeout: 90000 },
  (checkInitiation, { onTestFinished }) => {
    // given: two approved checks and a scripted writer whose first edit fails
    const f = projectCli();
    onTestFinished(f.dispose);
    const inputCommand = f.recipe.checks[0]!;
    const inputSuite = f.recipe.environment.suites[0]!;
    const node = "/usr/local/bin/node";
    const readTest =
      "require('node:fs').readFileSync('src/input.test.cjs','utf8')";
    const testCommand = [
      node,
      "-e",
      `if(${readTest}.includes('expected new'))process.stdout.write('ok')`,
    ];
    const testSuite = {
      ...inputSuite,
      id: "test-source",
      probe: [
        node,
        "-e",
        `if(${readTest}===${JSON.stringify(inputCheck)})process.stdout.write('ok')`,
      ],
    };
    const checks = [inputCommand, testCommand];
    const suites = [inputSuite, testSuite];
    f.configure({
      checks,
      environment: { ...f.recipe.environment, suites },
      checkInitiation,
    });

    // when: the operator approves and executes the recipe
    const plan = f.ok("plan", "Change old to new", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    const ready = f.ok("execute", plan.id, "--live", "--trust-project");

    // then: only the first check runs on the rejected tree, and both run on the correction
    const report = f.ok("report", plan.id);
    expect(ready.phase).toBe("ready");
    expect(report.project).not.toHaveProperty("checkInitiation");
    const tree = f.git("rev-parse", ready.head + "^{tree}");
    const failedTree = report.verification[0].tree;
    expect(failedTree).not.toBe(tree);
    const failed = {
      attempt: 1,
      tree: failedTree,
      argv: inputCommand,
      passed: false,
      exitCode: 1,
      verifiedSuites: [],
    };
    const passed = checks.map((argv, index) => ({
      attempt: 2,
      tree,
      argv,
      passed: true,
      exitCode: 0,
      verifiedSuites: [suites[index]!.id],
    }));
    expect(report.verification).toMatchObject([failed, ...passed]);

    // and: each writer receives the strict response contract and the approved checks
    for (const [index, role, required, results] of [
      [2, "implementer", ["guidanceIssue", "incomplete", "summary"], []],
      [
        3,
        "corrector",
        ["guidanceIssue", "incomplete", "summary", "support"],
        [failed],
      ],
    ] as const) {
      const { prompt, schema } = f.submission(index);
      expect(schema).toMatchObject({ required, additionalProperties: false });
      expect(schema).not.toHaveProperty("properties.checks");
      const context = JSON.parse(prompt.trimEnd().split("\n").at(-1)!);
      expect(context).toMatchObject({
        role,
        checks,
        requiredObservations: suites,
        results,
      });
      expect(context).not.toHaveProperty("checkInitiation");
      expect(context).not.toHaveProperty("checkIds");
    }

    // and: the fresh reviewer receives both passing results before the corrected commit
    const fresh = JSON.parse(f.prompt(4).trimEnd().split("\n").at(-1)!);
    expect(fresh).toMatchObject({
      role: "finalReviewer",
      tree,
      results: passed,
    });
    expect(report.changes).toMatchObject([
      { attempt: 2, tree, reviewSession: "offline-4" },
    ]);
  },
);

it(
  "corrects and reviews a large non-final candidate, then reviews the full cumulative change",
  { timeout: 90000 },
  ({ onTestFinished }) => {
    // given: Git attributes that hide text by default and a large checked first step
    const f = projectCli();
    onTestFinished(f.dispose);
    writeFileSync(join(f.repo, ".gitattributes"), "src/input.ts -diff\n");
    f.git("add", ".gitattributes");
    f.git("commit", "-qm", "Suppress the input diff by default");
    f.configure({
      ...f.recipe,
      scope: [{ files: [".gitattributes"], subjects: ["code"] }],
    });
    const largeLine = "// " + "x".repeat(132 * 1024) + " end of large line";
    const first = f.plan.steps[0]!;
    const second = {
      ...first,
      id: "B",
      dependsOn: [first.id],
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
          guidanceIssue: null,
          writes: {
            "src/input.ts": "bad",
            "src/input.test.cjs": `${largeLine}\n${inputCheck}\n`,
          },
        },
        B: {
          summary: "Added notes",
          guidanceIssue: null,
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
      {
        summary: "Corrected the input",
        support: null,
        guidanceIssue: null,
        writes: { "src/input.ts": "new" },
      },
      review,
      authors,
      review,
    ]);
    // when: one invocation executes both increments
    const plan = f.ok("plan", "Change input and add notes", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    const ready = f.ok("execute", plan.id, "--live", "--trust-project");
    // then: the corrector sees the complete measured candidate and failed check
    const correction = JSON.parse(f.prompt(5).split("\n").at(-1)!);
    expect(correction).toMatchObject({
      role: "corrector",
      results: [
        { passed: false, output: expect.stringContaining("expected new") },
      ],
    });
    expect(correction.candidateDiff).toContain(`\n+${largeLine}\n`);
    expect(correction.candidateDiff).toContain("\n+bad\n");

    // and: the next writer starts from the verified child and both reviewers see complete patches
    expect(readFileSync(join(f.home, "snapshot-4"), "utf8")).toBe("old");
    expect(readFileSync(join(f.home, "snapshot-7"), "utf8")).toBe("new");
    expect(ready.committedSteps).toBe(2);
    const firstCommit = f.git("rev-parse", ready.head + "^");
    expect(f.git("rev-parse", firstCommit + "^")).toBe(plan.base);
    const next = JSON.parse(f.prompt(7).split("\n").at(-1)!);
    expect(next.planApproval).toEqual({
      ref: plan.ref,
      actor: "operator",
      reviewPassed: true,
      reviewSession: "offline-3",
    });
    expect(next.verifiedSteps).toEqual([
      {
        step: first.id,
        parent: plan.base,
        head: firstCommit,
        tree: f.git("rev-parse", firstCommit + "^{tree}"),
        attempt: 2,
        reviewSession: "offline-6",
        verifiedSuites: ["test"],
      },
    ]);
    expect(next.results).toEqual([]);
    expect(next.currentFiles).toEqual({});
    expect(next.dependencyFiles["src/input.ts"]).toBe("new");
    expect(next.assignment.files).toEqual(["notes.txt"]);
    const permissions = f
      .submission(7)
      .argv.find((arg) => arg.startsWith("permissions="));
    expect(permissions).toContain('notes.txt"="write"');
    expect(permissions).not.toContain('src/input.ts"="write"');
    const documents = "distribution:rules/documentation.md#documentation";
    expect(f.prompt(6)).not.toContain(documents);
    expect(f.prompt(8)).toContain(documents);
    expect(f.prompt(8)).toContain("Preserve the nested contract.");
    const firstReview = JSON.parse(f.prompt(6).split("\n").at(-1)!);
    const finalReview = JSON.parse(f.prompt(8).split("\n").at(-1)!);
    const patch = (from: string, to: string) =>
      f.git("diff", "--text", "--full-index", from, to) + "\n";
    expect(firstReview).toMatchObject({
      role: "codeReviewer",
      candidateDiff: patch(plan.base, firstCommit),
      dependencyFiles: { ".gitattributes": "src/input.ts -diff\n" },
    });
    expect(firstReview.currentFiles).toEqual({ "src/input.ts": "new" });
    expect(finalReview.currentFiles).toEqual({
      "src/input.ts": "new",
      "notes.txt": "written",
    });
    expect(finalReview).toMatchObject({
      role: "finalReviewer",
      candidateDiff: patch(firstCommit, ready.head),
      cumulativeDiff: patch(plan.base, ready.head),
    });
    expect(finalReview.cumulativeDiff).toContain("\n+new\n");
    expect(finalReview.cumulativeDiff).toContain("\n+written\n");
    expect(ready.phase).toBe("ready");
  },
);

it.for([
  { input: "new", role: "finalReviewer" },
  { input: "bad", role: "corrector" },
])(
  "preserves the candidate when its serialized diff cannot fit the $role prompt",
  {
    timeout: 90000,
  },
  ({ input, role }, { onTestFinished }) => {
    // given: escaping makes a valid text patch too large for the role prompt
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    f.script([
      f.plan,
      review,
      {
        summary: "Changed input and its check",
        guidanceIssue: null,
        writes: {
          "src/input.ts": input,
          "src/input.test.cjs": `// ${"\\".repeat(260 * 1024)}\n${inputCheck}\n`,
        },
      },
    ]);

    // when: the checked tree needs review or correction
    const plan = f.ok("plan", "Change input and check it", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    const execution = f.cli("execute", plan.id, "--live", "--trust-project");

    // then: the role is never launched and neither branch advances
    expect(execution.status).toBe(1);
    const stopped = execution.data;
    expect(stopped).toMatchObject({
      stop: expect.stringMatching(/excessive task context/u),
      committedSteps: 0,
      head: plan.base,
      pending: null,
    });
    const report = f.ok("report", plan.id);
    expect(report.verification).toMatchObject([{ passed: input === "new" }]);
    expect(report.calls.at(-1)).toMatchObject({ role, sessionId: null });
    expect(existsSync(join(f.home, "call-3"))).toBe(false);
    expect(f.git("rev-parse", stopped.branch, "main")).toBe(
      `${plan.base}\n${plan.base}`,
    );
    expect(f.git("-C", stopped.worktree, "write-tree")).toBe(
      report.verification[0].tree,
    );
  },
);

it("previews, approves and stages all 25 exact paths in a single step", ({
  onTestFinished,
}) => {
  // given: a recipe and a draft with a separate subject declaration per path
  const f = projectCli();
  onTestFinished(f.dispose);
  const added = Array.from({ length: 24 }, (_, i) => `src/value-${i}.txt`);
  const files = ["src/input.ts", ...added];
  const writes = Object.fromEntries(files.map((file) => [file, "new"]));
  const scope = files.map((file) => ({ files: [file], subjects: ["code"] }));
  const plan = {
    ...f.plan,
    steps: [{ ...f.plan.steps[0]!, files, scope }],
  };
  const check = [
    "/usr/local/bin/node",
    "-e",
    `const fs = require('node:fs');
for (const path of ${JSON.stringify(files)}) {
  if (fs.readFileSync(path, 'utf8') !== 'new') process.exit(1);
}
process.stdout.write('ok');`,
  ];
  f.configure({
    scope,
    checks: [check],
    environment: {
      ...environment,
      suites: [{ ...environment.suites[0]!, probe: check }],
    },
  });
  const previewFile = join(f.home, "preview.json");
  writeFileSync(
    previewFile,
    JSON.stringify({
      plan: { ...exampleDraft, steps: [{ ...exampleDraft.steps[0]!, files }] },
      subjects: ["code"],
      correction: "Keep all assigned files in the candidate.",
    }),
  );
  f.script([plan, review, { ...edit, writes }, review]);

  // when: the owner previews, reviews, approves and runs the same exact scope
  const preview = f.ok("preview", previewFile);
  const reviewed = f.ok(
    "plan",
    "Update the input and add its values",
    "--live",
  );
  f.ok("approve", reviewed.id, "--ref", reviewed.ref);
  const ready = f.ok("execute", reviewed.id, "--live", "--trust-project");

  // then: preview, writer, independent reviewer and committed tree cover the assigned paths
  expect(preview.commitPreparation.paths).toEqual(files);
  const writer = JSON.parse(f.prompt(2).trim().split("\n").at(-1)!);
  expect(writer.assignment).toMatchObject({ files, scope });
  const reviewer = JSON.parse(f.prompt(3).trim().split("\n").at(-1)!);
  expect(reviewer.currentFiles).toMatchObject(writes);
  expect(ready.phase).toBe("ready");
  expect(ready.committedSteps).toBe(1);
  expect(
    f.git("diff", "--name-only", reviewed.base, ready.head).split("\n"),
  ).toEqual([...files].sort());
}, 30000);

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
      guidanceIssue: null,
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

it("submits large pinned guidance with the same text and digests as preview", ({
  onTestFinished,
}) => {
  // given: one required reference that alone exceeds the former role budget
  const f = ordersProject(onTestFinished);
  const reference =
    "# Store contract\n" +
    "Preserve results for the supplied cases.\n".repeat(1700) +
    "Verify the final case.";
  writeFileSync(join(f.repo, "AGENTS.md"), "Read [contract](contract.md).");
  writeFileSync(join(f.repo, "contract.md"), reference);
  f.git("add", "AGENTS.md", "contract.md");
  f.git("commit", "-qm", "Pin a large guide");
  // when: preparing a preview and submitting the matching scoped plan
  const preview = f.ok("preview", ordersExample);
  const planned = f.ok("plan", "Look up orders", "--live");
  const report = f.ok("report", planned.id);
  // then: the submitted instructions include the complete reference and match the pinned preview
  expect(planned.phase).toBe("reviewed");
  expect(report.calls).toHaveLength(2);
  expect(Buffer.byteLength(reference)).toBeGreaterThan(64 * 1024);
  expect(preview.sources["project:contract.md"].text).toBe(reference);
  expectSubmission(f, 0, "planning", preview, report.calls[0]);
  expectSubmission(f, 1, "plan-review", preview, report.calls[1]);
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

it("stops before plan review on oversized newly discovered guidance", ({
  onTestFinished,
}) => {
  // given: the input path first becomes known in the root answer
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(join(f.repo, "src/AGENTS.md"), "a".repeat(512 * 1024 + 1));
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
        support: null,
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
    guidanceIssue: null,
  };
  f.script([
    f.plan,
    review,
    {
      summary: "Change the value",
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
    required: ["guidanceIssue", "incomplete", "summary", "support"],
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
