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

it(
  "authors two independent steps on the original snapshot, then reviews cumulative ordered commits",
  { timeout: 30000 },
  ({ onTestFinished }) => {
    // given: two disjoint writing scopes and one independent reviewer per increment
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    const first = f.plan.steps[0]!;
    const second = {
      ...first,
      id: "B",
      title: "Add notes",
      files: ["notes.txt"],
      scope: [{ files: ["notes.txt"], subjects: ["documents"] }],
    };
    const detail = {
      approach: "Update the assigned file",
      tests: "Verify new input",
    };
    const authors = {
      byStep: {
        A: {
          summary: "Changed old input",
          edits: [{ path: "src/input.ts", before: "old", after: "new" }],
        },
        B: {
          summary: "Added notes",
          edits: [{ path: "notes.txt", before: "", after: "written" }],
        },
      },
    };
    f.script([
      { ...f.plan, steps: [first, second] },
      detail,
      detail,
      review,
      authors,
      authors,
      review,
      review,
    ]);
    // when: one invocation executes both increments
    const plan = f.ok("plan", "Change input and add notes", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    const ready = f.ok("execute", plan.id, "--live", "--trust-project");
    // then: independent authors observed the same input and the final reviewer saw the full solution
    expect(readFileSync(join(f.home, "snapshot-4"), "utf8")).toBe("old");
    expect(readFileSync(join(f.home, "snapshot-5"), "utf8")).toBe("old");
    expect(ready.committedSteps).toBe(2);
    expect(f.git("rev-parse", ready.head + "^^")).toBe(plan.base);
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
  f.configure({ checks: [["/usr/bin/grep", "-q", "new", path]] });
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
      edits: [{ path, before: "old", after: "new" }],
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
}, 15000);
