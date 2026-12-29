import { it, expect } from "vitest";
import { join } from "node:path";
import { writeFileSync, readFileSync } from "node:fs";
import { projectCli } from "../../fixtures/project-cli.js";
import { review } from "../../fixtures/project-task.js";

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
  expect(report.totals.inputTokens).toBe(155);
  expect(f.cli("accept", plan.id, "--ref", base).status).not.toBe(0);
  expect(f.ok("accept", plan.id, "--ref", ready.head).phase).toBe("accepted");
}, 15000);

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
});
