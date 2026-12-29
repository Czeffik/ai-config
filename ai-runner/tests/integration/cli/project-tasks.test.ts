import { it, expect } from "vitest";
import { join } from "node:path";
import { symlinkSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { projectCli } from "../../fixtures/project-cli.js";
import {
  loadTask,
  taskWriter,
} from "../../../src/infrastructure/config/project-state.js";

it("initializes once and diagnoses configuration without dispatching a role", ({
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
  f.configure();
  const content = readFileSync(path, "utf8");
  expect(f.cli("init").status).not.toBe(0);
  expect(readFileSync(path, "utf8")).toBe(content);
  expect(f.ok("doctor").checksConfigured).toBe(true);
  expect(f.ok("list")).toEqual([]);
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
});

it("keeps status available across concurrent ownership and an interrupted reservation", ({
  onTestFinished,
}) => {
  // given: an existing task with its writer held across a model operation
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const plan = f.ok("plan", "Change old to new", "--live");
  const dir = join(f.home, ".ai-runner-projects", "project-tasks", plan.id);
  {
    using owner = taskWriter(dir, false);
    const task = loadTask(dir);
    // when: another process attempts to approve
    expect(f.cli("approve", plan.id, "--ref", plan.ref).status).not.toBe(0);
    // then: it can only inspect the last checkpoint
    expect(f.ok("status", plan.id).phase).toEqual("reviewed");
    owner.save({ ...task, phase: "plan-review", pending: "planReviewer" });
  }
  // when: the writer has exited without settling
  const retry = f.cli("resume", plan.id, "--live");
  // then: no automatic replay and no invented total
  expect(retry.status).not.toBe(0);
  expect(f.ok("report", plan.id)).toMatchObject({
    pending: "planReviewer",
    totals: { inputTokens: null },
  });
  expect(existsSync(join(f.home, "call-2"))).toBe(false);
});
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
  expect(outcome.status).not.toBe(0);
  expect(outcome.data.stop).toMatch(/guidance/);
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
});

it("permits another revision after the planner returned invalid output", ({
  onTestFinished,
}) => {
  // given: an approved base and a failed revision
  const f = projectCli();
  onTestFinished(f.dispose);
  f.configure();
  const review = { summary: "Reviewed", blocking: [], risks: [] };
  f.script([f.plan, review, {}, f.plan, review]);
  const initial = f.ok("plan", "Change old to new", "--live");
  // when: the new request is saved but the planner cannot deliver it
  const failed = f.cli(
    "revise",
    initial.id,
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
    f.ok(
      "revise",
      initial.id,
      "Keep it small",
      "--ref",
      failed.data.ref,
      "--live",
    ).phase,
  ).toBe("reviewed");
});

it("checks a required sibling guide at the pinned revision before dispatch", ({
  onTestFinished,
}) => {
  // given: a conditional guide beside the nested instructions
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(
    join(f.repo, "src/AGENTS.md"),
    "Follow the [project guide](guide.md).",
  );
  f.git("commit", "-qam", "Require project guide");
  // when: review needs this scope but the guide is missing
  const denied = f.cli("plan", "Change old to new", "--live");
  // then: only the planner started
  expect(denied.data.stop).toMatch(/guidance/);
  expect(existsSync(join(f.home, "call-1"))).toBe(false);
  // when: the required guide is committed
  writeFileSync(join(f.repo, "src/guide.md"), "Read this when changing input.");
  f.git("add", "src/guide.md");
  f.git("commit", "-qm", "Provide guide");
  f.script([null, f.plan, { summary: "ok", blocking: [], risks: [] }]);
  const plan = f.ok("plan", "Change old to new", "--live");
  // then: the reviewer can read the pinned source
  expect(plan.phase).toBe("reviewed");
  expect(f.prompt(2)).toContain("guide.md");
  // and: the reviewer receives the small scoped source in its first request
  expect(JSON.parse(f.prompt(2).split("\n").at(-1)!).currentFiles).toEqual({
    "src/input.ts": "old",
  });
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

it("requires directly referenced AGENTS files and ignores illustrative links", ({
  onTestFinished,
}) => {
  // given: an explicit directive, a separate reference and a fenced example
  const f = projectCli();
  onTestFinished(f.dispose);
  writeFileSync(
    join(f.repo, "AGENTS.md"),
    "Read [guidance](missing/AGENTS.md). See [example](optional.md).\n```\nFollow [example](missing.md).\n```",
  );
  f.git("commit", "-qam", "Require another guide");
  // when: the referenced AGENTS file does not exist
  const denied = f.cli("plan", "Change old to new", "--live");
  // then: no role starts
  expect(denied.data.stop).toMatch(/guidance/);
  expect(existsSync(join(f.home, "call-0"))).toBe(false);
  // when: only the required link resolves
  writeFileSync(
    join(f.repo, "AGENTS.md"),
    "Read [guidance](src/AGENTS.md). See [example](optional.md).\n```\nFollow [example](missing.md).\n```",
  );
  f.git("commit", "-qam", "Point to the available guide");
  // then: examples do not block dispatch
  expect(f.ok("plan", "Change old to new", "--live").phase).toBe("reviewed");
});
