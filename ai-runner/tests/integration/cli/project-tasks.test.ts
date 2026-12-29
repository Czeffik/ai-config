import { it, expect } from "vitest";
import { join } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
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
