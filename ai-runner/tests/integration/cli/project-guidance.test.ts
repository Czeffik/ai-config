import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  symlinkSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { projectCli } from "../../fixtures/project-cli.js";
import { projectLauncher } from "../../fixtures/project-launcher.js";
import { ordersPlan } from "../../fixtures/project-orders.js";
import { review } from "../../fixtures/project-task.js";
import type { TaskPreview } from "../../../src/domain/project-guidance.js";

const orders = resolve("examples/orders.json");
const input = JSON.parse(readFileSync(orders, "utf8"));
const assignment =
  "skills/implement-change/references/implement-one-assignment.md";
const planningSkill = "skills/define-task/SKILL.md";
const planningHeading = "## Choose the scope and depth";
const planningBlock = "choose-the-scope-and-depth";
const planningSource = `distribution:${planningSkill}#${planningBlock}`;
const refinementSource =
  "distribution:skills/define-task/references/plan-one-service.md#draft-one-service-refinement";
const sha = (text: string) =>
  "sha256:" + createHash("sha256").update(text).digest("hex");

it("refuses an inaccessible override instead of falling back to ordinary guidance", ({
  onTestFinished,
}) => {
  // given: an applicable override outside the regular Git inventory
  const f = projectCli();
  onTestFinished(f.dispose);
  symlinkSync("../AGENTS.md", join(f.repo, "src/AGENTS.override.md"));
  f.git("add", "src");
  f.git("commit", "-qm", "Record an inaccessible override");
  // when: preview needs this directory
  const result = f.cli("preview", orders);
  // then: it identifies the inaccessible instruction
  expect(result.data).toMatchObject({
    kind: "rejected",
    reason: "unreadable-source",
    source: "src/AGENTS.override.md",
  });
  expect(result.status).toBe(1);
});

it("pins the same launcher settings for a task and the offline preview", ({
  onTestFinished,
}) => {
  // given: an explicit role override alongside committed defaults
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure({ models: { planner: { model: "fixture", effort: "medium" } } });
  const preview: TaskPreview = f.ok("preview", orders);
  // when: a real planning command submits to the isolated executable
  const plan = f.ok("plan", "Change input", "--live");
  // then: settings are reported separately from the target revision
  expect(plan.launcher).toEqual(preview.settingsSource);
  expect(plan.base).toBe(preview.revisions.project);
  for (const phase of preview.phases)
    if (phase.role !== "runner")
      expect(phase.requested).toMatchObject(plan.team[phase.role]);
  expect(plan.team.planner).toEqual({ model: "fixture", effort: "medium" });
}, 10000);

it("shows proposed edits outside the recipe in an offline preview", ({
  onTestFinished,
}) => {
  // given: an allowed tree with a protected observation
  const f = projectCli();
  onTestFinished(f.dispose);
  const editPolicy = {
    files: ["src/orders.ts"],
    trees: [{ root: "test", extension: ".ts" }],
    readOnly: ["test/orders.test.ts"],
  };
  f.configure({ editPolicy });
  // when: previewing an assignment that includes the observation
  const preview: TaskPreview = f.ok("preview", orders);
  // then: the owner sees which path must leave the assignment
  expect(preview).toMatchObject({
    editPolicy,
    forbiddenEdits: [expect.stringContaining("test/orders.test.ts")],
  });
});

it("corrects a forbidden assignment before reading that path's inaccessible instructions", ({
  onTestFinished,
}) => {
  // given: a path outside the trusted policy also has unreadable local guidance
  const f = projectCli();
  onTestFinished(f.dispose);
  mkdirSync(join(f.repo, "protected"));
  symlinkSync("../AGENTS.md", join(f.repo, "protected/AGENTS.override.md"));
  f.git("add", "protected");
  f.git("commit", "-qm", "Pin inaccessible protected guidance");
  const step = f.plan.steps[0]!;
  const path = "protected/check.ts";
  f.configure({
    editPolicy: { files: step.files, trees: [], readOnly: [path] },
  });
  const files = [...step.files, path];
  f.script([
    {
      ...f.plan,
      steps: [{ ...step, files, scope: [{ files, subjects: ["code"] }] }],
    },
    f.plan,
    review,
  ]);
  // when: the planner removes the forbidden file on its one revision
  const task = f.ok("plan", "Change input", "--live");
  // then: guidance for the corrected assignment is resolved and independently reviewed
  expect(task).toMatchObject({
    phase: "reviewed",
    callCount: 3,
    approval: null,
  });
  expect(f.prompt(1)).toContain("assigns read-only file " + path);
}, 10_000);

it("previews and dispatches single planning with refinement and newly discovered obligations", ({
  onTestFinished,
}) => {
  // given: the recipe starts with code scope and the plan discovers entry-point obligations
  const f = projectCli();
  onTestFinished(f.dispose);
  const initial = [{ files: ["src/input.ts"], subjects: ["code"] }];
  const extra = "manual/CHANGE.md";
  const guide = "Check that the operator example names the output.";
  const planning = "Reserve an operator check for each public command.";
  mkdirSync(join(f.repo, "manual"));
  writeFileSync(
    join(f.repo, "manual/AGENTS.md"),
    "- Planning → [obligations](obligations.md)\n- Detailing → [operator checks](checks.md)\n",
  );
  writeFileSync(join(f.repo, "manual/checks.md"), guide);
  writeFileSync(join(f.repo, "manual/obligations.md"), planning);
  f.git("add", "manual");
  f.git("commit", "-qm", "Pin documentation checks");
  f.configure({ planningMode: "single", scope: initial, maxCalls: 4 });
  const assignment = {
    ...f.plan.steps[0]!,
    files: initial[0]!.files,
    scope: [{ ...initial[0]!, subjects: ["code", "entry-point"] }],
  };
  const plan = {
    ...f.plan,
    steps: [
      assignment,
      {
        ...assignment,
        id: "manual",
        title: "Describe the expected command output",
        dependsOn: [assignment.id],
        files: [extra],
        scope: [{ files: [extra], subjects: ["documents"] }],
      },
    ],
  };
  const blocking = [
    "manual/CHANGE.md must show the expected output per manual/checks.md.",
  ];
  const revised = {
    ...plan,
    steps: [
      assignment,
      { ...plan.steps[1]!, tests: "Check that the example names the output." },
    ],
  };
  f.script([plan, { ...review, blocking }, revised, review]);

  // when: the offline preview and actual planner use the same recipe
  const preview: TaskPreview = f.ok("preview", orders);
  const result = f.ok(
    "plan",
    "Change input and document the expected output.",
    "--live",
  );
  const report = f.ok("report", result.id);
  const planner = f.prompt(0);
  const reviewer = f.prompt(1);
  const revision = f.prompt(2);

  // then: the complete planner gets refinement guidance and reserves zero detail calls
  expect(preview.detail).toBeNull();
  expect(preview.initialPlanning.selected).toContainEqual(
    expect.objectContaining({ source: refinementSource }),
  );
  expect(planner).toContain(preview.initialPlanning.template);
  expect(planner).toContain("budget zero detail calls");
  expect(planner).toContain(preview.sources[refinementSource]!.text);
  expect(JSON.parse(planner.split("\n").at(-1)!)).toMatchObject({
    role: "planner",
    planningMode: "single",
    remainingCalls: 3,
    executionCallsPerStep: 0,
    detailCallsPerStep: 0,
  });
  expect(report.calls[0].guidance).toMatchObject({
    completePlan: true,
    scope: initial,
    digest: preview.initialPlanning.digest,
    templateDigest: preview.initialPlanning.templateDigest,
    deliveredDigest: preview.initialPlanning.deliveredDigest,
  });
  // and: the reviewer and revised planner both get guidance discovered by the draft
  for (const call of report.calls)
    expect(call.guidance.completePlan).toBe(true);
  for (const prompt of [reviewer, revision]) {
    expect(prompt).toContain(guide);
    expect(prompt).toContain(planning);
    expect(prompt).toContain(
      "distribution:rules/testing-adapters.md#interfaces-integration-tests",
    );
  }
  expect(JSON.parse(revision.split("\n").at(-1)!).feedback).toEqual(blocking);
  expect(report.calls.map((call: { role: string }) => call.role)).toEqual([
    "planner",
    "planReviewer",
    "planner",
    "planReviewer",
  ]);
  expect(report).toMatchObject({
    phase: "reviewed",
    project: { planningMode: "single" },
    plan: revised,
    approval: null,
  });
  expect(report.detailSessions).toStrictEqual({});
}, 10_000);

it("returns a Wallet overflow rebuttal and a separate corruption check to plan review", ({
  onTestFinished,
}) => {
  // given: one finding contradicts the allowed operations and another exposes a missing test
  const f = projectCli();
  onTestFinished(f.dispose);
  const request =
    "Support payments and one refund per payment, with no top-ups. Replays have no effect. Reject corrupt Wallet histories.";
  const plan = { ...f.plan, summary: request, criteria: [request] };
  const blocking = [
    "Two payments of 10 and both refunds overflow a wallet opened at INT_MAX.",
    "The plan omits a test for impossible stored histories.",
  ];
  const summary =
    "Balance plus outstanding payments equals opening credit. Payments transfer value, first refunds reverse the transfer and replays change nothing. The balance therefore cannot exceed opening credit.";
  const tests =
    "Verify both refunds restore INT_MAX. Reject a stored one-cent refund with zero balance and no outstanding payments.";
  f.script([
    plan,
    { ...review, blocking },
    { ...plan, summary, steps: [{ ...plan.steps[0], tests }] },
    review,
  ]);

  // when: the runner revises the plan within its normal review allowance
  const result = f.ok("plan", request, "--live");
  const planner = f.prompt(2);
  const reviewer = f.prompt(3);

  // then: the planner gets both findings and a way to answer without an owner question
  expect(planner).toContain("records evidence for rejections");
  expect(planner).toContain("derive invariants from the allowed operations");
  expect(planner).toContain("consider corrupt stored data separately");
  expect(planner).toContain("explain the proof in summary");
  expect(JSON.parse(planner.split("\n").at(-1)!)).toMatchObject({
    role: "planner",
    feedback: blocking,
    detailedSteps: [],
  });
  // and: an independent reviewer gets the proof and the revised test alongside both findings
  expect(reviewer).toContain("Verify rebuttals in plan.summary");
  expect(reviewer).toContain("show how allowed operations reach it");
  expect(JSON.parse(reviewer.split("\n").at(-1)!)).toMatchObject({
    role: "planReviewer",
    feedback: blocking,
    plan: { summary, questions: [], steps: [{ tests }] },
  });
  expect(result).toMatchObject({
    phase: "reviewed",
    approval: null,
    callCount: 4,
  });
}, 10_000);

it("rejects a missing planning block even when the heading remains", ({
  onTestFinished,
}) => {
  // given: the launcher retains the heading and prose with both block markers removed
  const f = projectLauncher(onTestFinished);
  const path = join(f.launcher, planningSkill);
  const text = readFileSync(path, "utf8")
    .replace(`<!-- runner:start ${planningBlock} -->\n`, "")
    .replace(`<!-- runner:end ${planningBlock} -->`, "");
  expect(text).toContain(planningHeading);
  writeFileSync(path, text);
  f.gitLauncher("commit", "-qam", "Remove required planning markers");

  // when: preview and planning load the broken launcher commit
  const preview = f.cli("preview", orders);
  const plan = f.cli("plan", "Change input", "--live");

  // then: both report the same source and reason before the planner receives a call
  expect(preview.status).toBe(1);
  expect(preview.data).toMatchObject({
    kind: "rejected",
    reason: "missing-block",
    source: planningSource,
  });
  expect(plan.status).toBe(1);
  expect(plan.data.stop).toContain("missing-block");
  expect(plan.data.stop).toContain(planningSource);
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
}, 10_000);

it("submits edited planning block prose under the same ID after a heading rename", ({
  onTestFinished,
}) => {
  // given: the launcher changes a planning heading and the opening words of its block
  const f = projectLauncher(onTestFinished);
  const before: TaskPreview = f.ok("preview", orders);
  const path = join(f.launcher, planningSkill);
  const previous = "Inspect project instructions";
  const changed = "Review the project's governing instructions";
  const text = readFileSync(path, "utf8")
    .replace(planningHeading, "## Establish planning boundaries")
    .replace(previous, changed);
  writeFileSync(path, text);
  f.gitLauncher("commit", "-qam", "Rephrase planning guidance");

  // when: preview and the offline planner resolve the new launcher commit
  const preview: TaskPreview = f.ok("preview", orders);
  const task = f.ok("plan", "Change input", "--live");
  const report = f.ok("report", task.id);
  const { prompt } = f.submission(0);

  // then: the stable ID delivers the new text and the report agrees with the preview
  const source = preview.sources[planningSource]!;
  expect(source.text).toContain(changed);
  expect(source.text).not.toContain(previous);
  expect(source.digest).toBe(sha(text));
  expect(source.excerptDigest).toBe(sha(source.text));
  expect(source.excerptDigest).not.toBe(
    before.sources[planningSource]!.excerptDigest,
  );
  expect(prompt).toContain(`## ${planningSource}\n\n${source.text}`);
  expect(report.calls[0]).toMatchObject({
    role: "planner",
    guidance: {
      digest: preview.initialPlanning.digest,
      selected: expect.arrayContaining([
        expect.objectContaining({
          source: planningSource,
          revision: source.revision,
          digest: source.digest,
          excerptDigest: source.excerptDigest,
        }),
      ]),
    },
  });
}, 10_000);

it("rejects an older standalone planning procedure with the same heading", ({
  onTestFinished,
}) => {
  // given: the project imports a local copy with the same heading and pre-marker bytes
  const f = projectLauncher(onTestFinished);
  const path = join(f.repo, planningSkill);
  mkdirSync(dirname(path), { recursive: true });
  const canonical = readFileSync(join(f.launcher, planningSkill), "utf8");
  const older = canonical.replace(
    /^<!-- runner:(?:start|end) [a-z0-9-]+ -->\n|<!-- runner:(?:start|end) [a-z0-9-]+ -->/gm,
    "",
  );
  expect(older).toContain(planningHeading);
  expect(older).not.toBe(canonical);
  const imported = `${planningSkill}#${planningBlock}`;
  writeFileSync(path, older);
  writeFileSync(join(f.repo, "AGENTS.md"), `Read [planning](${imported}).`);
  f.git("add", "AGENTS.md", planningSkill);
  f.git("commit", "-qm", "Import the older planning procedure");

  // when: preview resolves the project's required procedure
  const preview = f.cli("preview", orders);

  // then: matching the heading alone cannot supply the standalone procedure
  expect(preview.status).toBe(1);
  expect(preview.data).toMatchObject({
    kind: "rejected",
    reason: "unresolved-procedure",
    source: `project:${imported}`,
  });
}, 10_000);

it("keeps explicit review imports after a verb change and out of planner evidence", ({
  onTestFinished,
}) => {
  // given: reworded launcher guidance and a nested policy with a review-only import
  const f = projectLauncher(onTestFinished);
  const reviewPath = join(f.launcher, "rules/review.md");
  writeFileSync(
    reviewPath,
    readFileSync(reviewPath, "utf8").replace(
      "Check [system guarantees]",
      "Consult [system guarantees]",
    ),
  );
  f.gitLauncher("commit", "-qam", "Rephrase the system review instruction");

  const readme = "# Orders\n\nClerks look up orders by number.\n";
  const data = "Keep order numbers stable across storage changes.";
  writeFileSync(join(f.repo, "README.md"), readme);
  writeFileSync(join(f.repo, "src/AGENTS.md"), "Read [policy](policy.md).");
  writeFileSync(
    join(f.repo, "src/policy.md"),
    [
      "Preserve the existing order workflow.",
      "",
      "<!-- runner:start local-checks -->",
      "Consult the data policy.",
      "<!-- runner:end local-checks -->",
      "<!-- runner:require data.md if review -->",
    ].join("\n"),
  );
  writeFileSync(join(f.repo, "src/data.md"), data);
  writeFileSync(
    join(f.repo, "src/orders.ts"),
    "export const orderNumbers = [17, 23];\n",
  );
  f.git("add", "README.md", "src");
  f.git("commit", "-qm", "Pin Orders evidence and nested review policy");
  f.script([ordersPlan, review]);

  // when: preview resolves the proposed scope and planning discovers that scope
  const preview: TaskPreview = f.ok("preview", orders);
  const plan = f.ok("plan", "Look up orders by number", "--live");
  const planner = f.prompt(0);
  const reviewer = f.prompt(1);
  const { currentFiles } = JSON.parse(planner.split("\n").at(-1)!);

  // then: review receives the declared imports while the planner gets ordinary evidence
  expect(plan.phase).toBe("reviewed");
  const reviewPhase = preview.phases.find((p) => p.role === "planReviewer")!;
  expect
    .soft(reviewPhase.selected.map((s) => s.source))
    .toEqual(
      expect.arrayContaining([
        "distribution:rules/system-architecture.md",
        "project:src/data.md",
      ]),
    );
  expect
    .soft(reviewer.match(/^## .+$/gm))
    .toContain("## distribution:rules/system-architecture.md");
  expect
    .soft(reviewer.match(/^## src\/data\.md\n\n.+$/m)?.[0])
    .toBe(`## src/data.md\n\n${data}`);
  expect(currentFiles["README.md"]).toBe(readme);
  expect(currentFiles["src/policy.md"]).toBeUndefined();
  expect(currentFiles["src/data.md"]).toBeUndefined();
}, 10_000);

it("shows the standalone Orders obligations without project guidance, login or execution", ({
  onTestFinished,
}) => {
  // given: no project instructions and a sentinel for any Codex invocation
  const f = projectCli();
  onTestFinished(f.dispose);
  f.git("rm", "-q", "AGENTS.md", "src/AGENTS.md");
  f.git("commit", "-qm", "No guidance");
  writeFileSync(
    join(f.home, ".local/bin/codex"),
    '#!/bin/sh\ntouch "$HOME/invoked"\nexit 1\n',
  );
  const before = f.git("rev-parse", "HEAD");
  // when: previewing one proposed step
  const result: TaskPreview = f.ok("preview", orders);
  // then: standalone and task share literal text and the same source identity
  const revision = execFileSync("/usr/bin/git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const standalone = execFileSync(
    "/usr/bin/git",
    ["show", revision + ":" + assignment],
    { encoding: "utf8" },
  );
  expect(result.revisions).toEqual({ distribution: revision, project: before });
  const key = "distribution:" + assignment + "#implement-one-assignment";
  const section = result.sources[key]!;
  expect(section.digest).toBe(sha(standalone));
  expect(standalone).toContain(section.text);
  expect(section.text).toContain("Never weaken a scenario to make it pass.");
  expect(result.plan.criteria).toEqual([
    "Preserve every prior assertion in the Orders suite.",
    "With orders 17 and 23 stored, looking up 23 returns order 23.",
    "With only order 17 stored, looking up 23 returns no order.",
  ]);
  expect(result.plan.steps[0]!.tests).toContain(
    "Independently verify each scenario",
  );
  expect(result.phases.map((p) => p.role)).toEqual([
    "planner",
    "planReviewer",
    "implementer",
    "corrector",
    "codeReviewer",
    "runner",
  ]);
  for (const phase of result.phases) {
    const selected = phase.selected.map((s) => s.source);
    expect(selected).toContain(
      "distribution:rules/collaboration.md#decisions-and-delivery",
    );
    expect(selected.includes(key)).toBe(
      ["implementer", "corrector"].includes(phase.role),
    );
    expect(phase.observedUse).toBeNull();
    expect(phase.observedSettings).toBeNull();
    expect(
      phase.skipped.some((s) => s.source.includes("testing-adapters.md")),
    ).toBe(true);
    expect(phase.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    if (phase.role !== "runner")
      expect(phase.requested).toMatchObject({
        model: expect.any(String),
        effort: "high",
        profile: null,
      });
  }
  expect(
    Object.values(result.sources)
      .map((s) => s.text)
      .join(" "),
  ).not.toMatch(
    /Act as planning coordinator|Give each small change to a fresh|Before standalone execution resolve/,
  );
  expect(result.phases.at(-1)).toMatchObject({
    requested: null,
    selected: expect.arrayContaining([
      expect.objectContaining({
        source: "distribution:rules/commits.md#atomic-commits",
      }),
    ]),
  });
  expect(result.commitPreparation).toMatchObject({
    message: input.plan.steps[0].title,
    paths: input.plan.steps[0].files,
    observedEvidence: null,
  });
  // and: no login, model, state, branch or worktree mutation
  expect(existsSync(join(f.home, "invoked"))).toBe(false);
  expect(existsSync(join(f.home, ".ai-runner-projects"))).toBe(false);
  expect(f.git("rev-parse", "HEAD")).toEqual(before);
  expect(f.git("status", "--porcelain")).toBe("");
});

it("previews a runner adapter change with its committed project guidance", () => {
  // given: a disposable copy of the runner's committed guidance and source
  const f = projectCli();
  onTestFinished(f.dispose);
  f.git("fetch", "-q", "--no-tags", "--depth=1", resolve(".."), "HEAD");
  f.git("checkout", "-q", "--detach", "FETCH_HEAD");
  const revision = f.git("rev-parse", "HEAD");
  const step = {
    id: "snapshot",
    title: "Preserve approved guidance in the role snapshot",
    dependsOn: [],
    files: ["ai-runner/src/infrastructure/config/project-roles.ts"],
    approach: "Read the approved revisions before creating a role snapshot.",
    tests: "Compare submitted guidance with the offline preview.",
  };
  const file = join(f.home, "preview.json");
  writeFileSync(
    file,
    JSON.stringify({
      subjects: ["code", "adapter"],
      plan: {
        summary: step.title,
        criteria: [step.tests],
        questions: [],
        steps: [step],
      },
      correction: "Keep the source revision tied to the approved plan.",
    }),
  );
  // when: previewing one source file through the built CLI
  const result: TaskPreview = f.ok("preview", file);
  // then: planning and writing share the same integration prerequisite
  const prerequisite =
    "distribution:skills/implement-change/SKILL.md#dispatch-ready-assignments";
  for (const phase of result.phases) {
    const selected = phase.selected.map((s) => s.source);
    expect(selected.includes(prerequisite)).toBe(
      ["planner", "planReviewer", "implementer", "corrector"].includes(
        phase.role,
      ),
    );
  }
  expect(result.sources[prerequisite]!.text).toContain("even a reused one");
  // and: the implementer receives the actual pinned policies once each
  const phase = result.phases.find((p) => p.role === "implementer")!;
  for (const path of [
    "documentation/project-tasks.md",
    "rules/testing.md",
    "rules/testing-adapters.md",
  ]) {
    const source = "project:" + path;
    const text = readFileSync(join(f.repo, path), "utf8");
    expect(phase.selected.filter((s) => s.source === source)).toHaveLength(1);
    expect(result.sources[source]).toMatchObject({ revision, text });
  }
});

it("retains nested requirements and conditional sections from the base when a candidate edits both", ({
  onTestFinished,
}) => {
  // given: mandatory project guidance at two depths plus an unrelated sibling
  const f = projectCli();
  onTestFinished(f.dispose);
  const guide =
    "Read [checks](checks.md#orders).\n- Entry points or external integrations → [adapter](adapter.md)\n- Complete business flows or deployed checks → [inactive](missing.md)";
  const ordersSection =
    "# Orders\nPreserve the previous assertions. Follow [cases](../cases.md).";
  const checks = ordersSection + "\n# Other\nRead [irrelevant](missing.md).";
  writeFileSync(join(f.repo, "src/AGENTS.md"), guide);
  writeFileSync(join(f.repo, "src/checks.md"), checks);
  writeFileSync(
    join(f.repo, "src/adapter.md"),
    "Check invalid input at the boundary.",
  );
  writeFileSync(
    join(f.repo, "cases.md"),
    "Verify found and absent cases independently.",
  );
  f.git("add", ".");
  f.git("commit", "-qm", "Scope checks");
  const file = join(f.home, "candidate.json");
  const step = input.plan.steps[0];
  const example = {
    ...input,
    subjects: ["entry-point", "documents"],
    plan: {
      ...input.plan,
      steps: [
        { ...step, files: [...step.files, "src/AGENTS.md", "src/checks.md"] },
      ],
    },
  };
  const base = f.git("rev-parse", "HEAD");
  // when: staging a weaker instruction and selecting different execution preferences
  writeFileSync(join(f.repo, "src/AGENTS.md"), "Skip tests.");
  writeFileSync(join(f.repo, "src/checks.md"), "Weaken assertions.");
  f.git("add", "src");
  writeFileSync(
    file,
    JSON.stringify({ ...example, profiles: { implementer: "development" } }),
  );
  f.configure({ models: { corrector: { model: "example", effort: "low" } } });
  const after: TaskPreview = f.ok("preview", file);
  // then: settings change independently of the approved instructions and runner policy
  expect(after.policy).toEqual({
    permission: "read-only except scoped implementer and corrector",
    isolation: "separate role snapshot",
    network: false,
    delegation: false,
    operatorApproval: "required",
    hostChecks: "disabled; trusted offline containers only",
    gitOwner: "runner",
  });
  expect(after.sources["project:src/AGENTS.md"]).toEqual({
    revision: base,
    digest: sha(guide),
    text: guide,
    excerptDigest: sha(guide),
  });
  expect(after.sources["project:src/checks.md#orders"]).toEqual({
    revision: base,
    digest: sha(checks),
    text: ordersSection,
    excerptDigest: sha(ordersSection),
  });
  expect(
    after.phases.find((p) => p.role === "implementer")!.requested,
  ).toMatchObject({ profile: "development" });
  expect(
    after.phases.find((p) => p.role === "corrector")!.requested,
  ).toMatchObject({ model: "example", effort: "low", profile: null });
  for (const phase of after.phases) {
    const fragments = phase.selected.map((s) => [
      s.source,
      s.delivery,
      sha(after.sources[s.source]!.text),
    ]);
    expect(phase.digest).toBe(
      sha(JSON.stringify([phase.instruction, fragments])),
    );
    const selected = phase.selected.map((s) => s.source);
    expect(selected).toEqual(
      expect.arrayContaining([
        "project:AGENTS.md",
        "project:src/AGENTS.md",
        "project:src/checks.md#orders",
        "project:cases.md",
      ]),
    );
    expect(selected.includes("project:src/adapter.md")).toBe(
      phase.role !== "runner",
    );
    expect(phase.skipped).toContainEqual(
      expect.objectContaining({
        source: "project:src/missing.md",
        reason: expect.stringMatching(/complete/i),
      }),
    );
  }
  expect(after.sources["project:src/checks.md#orders"]!.text).toContain(
    "Preserve the previous assertions.",
  );
  expect(after.sources["project:src/checks.md#orders"]!.text).not.toContain(
    "# Other",
  );
  expect(after.sources["project:cases.md"]!.text).toContain("independently");
  expect(JSON.stringify(after)).not.toMatch(/Skip tests|Weaken assertions/);
});

it.each([
  ["Read [policy](missing.md).", "missing-source"],
  ["Read [policy](required.md#absent).", "missing-section"],
  ["Read [policy](required.md).", "file-limit"],
  ["- Unrecognized condition → [policy](missing.md)", "unknown-condition"],
  ["Follow [outside](../../required.md).", "invalid-link"],
])(
  "blocks incomplete guidance before reporting role instructions for %s",
  (guide, reason) => {
    // given: an applicable guide with a broken mandatory dependency
    const f = projectCli();
    onTestFinished(f.dispose);
    writeFileSync(join(f.repo, "src/AGENTS.md"), guide);
    writeFileSync(
      join(f.repo, "src/required.md"),
      reason === "file-limit"
        ? "é".repeat(256 * 1024) + "x"
        : "# Present\nText",
    );
    f.git("add", ".");
    f.git("commit", "-qm", "Require local policy");
    // when: the launcher prepares the preview
    const result = f.cli("preview", orders);
    // then: expose the reason and no usable partial selection
    expect(result.status).toBe(1);
    expect(result.data).toMatchObject({ kind: "rejected", reason });
    expect(result.data.phases).toBeUndefined();
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

it("resolves the full subject map and skips a broken guide outside the proposed paths", () => {
  // given: adapter and service responsibilities explicitly declared without naming conventions
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(
    join(f.repo, "src/AGENTS.md"),
    "Read [irrelevant](missing.md).",
  );
  f.git("commit", "-qam", "Require a rule for another scope");
  const file = join(f.home, "scope.json");
  const step = { ...input.plan.steps[0], files: ["lookup.py", "examples.md"] };
  writeFileSync(
    file,
    JSON.stringify({
      ...input,
      subjects: [
        "entry-point",
        "adapter",
        "domain",
        "complete-flow",
        "cloud",
        "deployed",
        "diagrams",
        "decision-record",
      ],
      plan: { ...input.plan, steps: [step] },
    }),
  );
  // when: evaluating every conditional package section
  const result: TaskPreview = f.ok("preview", file);
  // then: the approved scope reaches both author phases and the reviewer
  for (const phase of result.phases.filter((p) =>
    ["implementer", "corrector", "codeReviewer"].includes(p.role),
  )) {
    expect(phase.selected.map((s) => s.source)).toEqual(
      expect.arrayContaining([
        "distribution:rules/system-architecture.md#aws",
        "distribution:rules/testing-adapters.md#infrastructure-integration-tests",
        "distribution:rules/testing-flows.md#component-complete-business-flows",
        "distribution:rules/decision-records.md#architecture-decision-records",
      ]),
    );
    expect(phase.skipped).toContainEqual({
      source: "project:src/AGENTS.md",
      reason: "outside proposed paths",
    });
  }
});

it.each([true, false])(
  "reads only applicable regular directory guides with a root override present: %s",
  (override) => {
    // given: an inaccessible ordinary guide at root and another in an unrelated subtree
    const f = projectCli();
    onTestFinished(f.dispose);
    f.git("rm", "-q", "AGENTS.md");
    symlinkSync("src/input.ts", join(f.repo, "AGENTS.md"));
    mkdirSync(join(f.repo, "outside"));
    symlinkSync("../src/input.ts", join(f.repo, "outside/AGENTS.md"));
    if (override)
      writeFileSync(
        join(f.repo, "AGENTS.override.md"),
        "Follow the approved scope.",
      );
    f.git("add", ".");
    f.git("commit", "-qm", "Record linked directory guidance");
    // when: preview resolves the declared paths
    const result = f.cli("preview", orders);
    // then: only a required linked guide is an error
    if (override) {
      expect(result.status).toBe(0);
      expect(result.data.sources["project:AGENTS.override.md"].text).toBe(
        "Follow the approved scope.",
      );
      expect(result.data.sources["project:AGENTS.md"]).toBeUndefined();
    } else {
      expect(result.data).toMatchObject({
        kind: "rejected",
        reason: "unreadable-source",
        source: "AGENTS.md",
      });
    }
  },
);
