import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { joinCleanup } from "../../fixtures/cli/children.js";
import {
  ordersChanges,
  ordersExample,
  ordersProject,
  ordersStep,
} from "../../fixtures/project-orders.js";
import {
  expectSubmission,
  expectCommitPreparation,
} from "../../fixtures/project-submission.js";
import { approveProjectRun } from "../../fixtures/project-terminal.js";

it("keeps terminal approval without starting an implementer when Docker is unavailable", async (context) => {
  // given: an interactive plan with no setup commands or optional test draft
  const f = ordersProject(context.onTestFinished);
  using _cleanup = joinCleanup(context);
  writeFileSync(join(f.home, "docker-failure"), "unavailable");

  // when: the owner approves in the same terminal that planned the task
  const terminal = await approveProjectRun(f, "Look up orders", context.signal);

  // then: only the planning calls were reserved and the same approval can resume
  expect(terminal.status, terminal.output).toBe(1);
  const id = /^Task ([a-f0-9]{12}) · implementing · revision /m.exec(
    terminal.output,
  )?.[1];
  expect(id, terminal.output).toBeDefined();
  expect(terminal.output).toContain(
    `ai-runner task resume ${id} --live --trust-project`,
  );
  expect(f.ok("status", id!)).toMatchObject({
    approval: "operator",
    pending: null,
    stop: expect.stringMatching(/Docker CLI/),
    reservedCalls: 2,
    callCount: 2,
    verification: [],
  });
}, 90000);

it("corrects failed Orders checks after terminal approval and leaves exact acceptance pending", async (context) => {
  const { onTestFinished, signal } = context;
  // given: a trusted, disposable project whose first candidate fails its check
  const f = ordersProject(onTestFinished);
  using _cleanup = joinCleanup(context);
  const { source, tests } = ordersChanges(f);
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
  const submissions = phases.map((phase, index) => {
    const call = ready.calls[index];
    const submission = expectSubmission(f, index, phase, preview, call);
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
    return submission;
  });
  expect(terminal.output).not.toContain("Keep each store private.");
  expect(ready.changes[0].guidance.selected).toContainEqual(
    expect.objectContaining({ source: "project:titles.md" }),
  );

  // and: the corrected tree matches its independent observation and the resulting commit
  const [, , author, correction, reviewer] = submissions;
  expect(author.currentFiles["test/orders.test.ts"]).toBe(f.original);
  expect(ready.changes).toHaveLength(1);
  expect(ready.version).toBe(2);
  expectCommitPreparation(preview, ready.changes[0], reviewer.candidateDiff);
  expect(f.git("log", "-1", "--format=%s", ready.head)).toBe(ordersStep.title);
  expect(ready.changes[0].tree).toBe(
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
      request: { ref: ready.ref, tree: ready.changes[0].tree, attempt: 2 },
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
  expect(failed.tree).not.toBe(ready.changes[0].tree);
  expect(failed.diagnostics).toMatch(
    /^ok 1 - found$[\s\S]*^not ok 2 - absent$/m,
  );
  expect(failed.diagnostics).toContain("17");
  expect(f.git("rev-list", "--count", base + ".." + ready.head)).toBe("1");
  expect(
    readFileSync(join(ready.worktree, "test/orders.test.ts"), "utf8"),
  ).toBe(tests);
  expect(tests.startsWith(f.original)).toBe(true);
  expect(readFileSync(join(ready.worktree, "src/orders.ts"), "utf8")).toBe(
    source,
  );
}, 90_000);
