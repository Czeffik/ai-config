import { expect, test } from "vitest";
import { counterFeature } from "../../fixtures/cli/local-feature.js";
import { runFeature } from "../../../src/infrastructure/config/local-feature.js";

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "records a checked counter and test together without changing the primary checkout",
  { timeout: 20_000 },
  async (ctx) => {
    // given: an authorized disposable repository and synthetic role responses
    const f = counterFeature(ctx);
    const before = f.primary();
    const notices: string[] = [];
    let reviewInput = "";
    const start = Date.now();
    // when: the reviewed plan is accepted and real offline Java checks run
    const outcome = await runFeature(f.input, {
      ask: async (request) => {
        if (request.role === "codeReviewer" && !reviewInput)
          reviewInput = request.prompt;
        return f.ask(request);
      },
      approve: async () => true,
      notice: (text) => notices.push(text),
    });
    // then: Git shows one direct child, including the assertion and rationale
    const ref = "refs/heads/ai-runner/feature/add-amount";
    const commit = f.git("rev-parse", ref);
    const tree = f.git("rev-parse", ref + "^{tree}");
    console.log(
      JSON.stringify({
        start,
        end: Date.now(),
        base: before.head,
        commit,
        tree,
      }),
    );
    expect(outcome.kind).toBe("ready");
    expect(f.git("show", "-s", "--format=%P", ref)).toBe(before.head);
    const reason =
      "To add amount, keep Counter.java and CounterTest.java together so regressions can be checked in isolation.";
    expect(f.git("show", "-s", "--format=%b", ref)).toBe(reason);
    expect(reviewInput).toContain(reason);
    expect(reviewInput).toContain(f.plan.tasks[0]!.summary);
    expect(reviewInput).toContain(f.plan.tests[0]!);
    expect(f.git("diff", "--name-only", before.head, ref).split("\n")).toEqual(
      f.edits.map((e) => e.path),
    );
    for (const edit of f.edits)
      expect(f.git("show", ref + ":" + edit.path)).toBe(edit.content.trim());
    expect(notices[0]).toContain(ref);
    expect(f.primary()).toEqual(before);
    const [status] = f.cli(["local-status"]).data.tasks;
    expect(status).toMatchObject({ verified: true, pending: ["integration"] });
    // when: somebody stages an unrelated deletion in the disposable linked index
    f.git("-C", status.worktree, "rm", "--cached", "README.md");
    // then: fresh inspection reports stale custody without repairing it
    const [stale] = f.cli(["local-status", status.taskId]).data.tasks;
    expect(stale).toMatchObject({
      verified: false,
      pending: expect.arrayContaining(["recovery"]),
    });
    expect(
      f.git("-C", status.worktree, "diff", "--cached", "--name-only"),
    ).toBe("README.md");
    expect(f.primary()).toEqual(before);
  },
);

test
  .skipIf(!process.env.AI_RUNNER_LOCAL_JDK)
  .for(["missing test", "lost correction"])(
  "retains the unverified candidate after %s",
  { timeout: 20_000 },
  async (problem, ctx) => {
    // given: incomplete scoped work or an assertion failure, with an interrupted correction
    const f = counterFeature(ctx);
    const base = f.primary();
    const roles: string[] = [];
    // when: the role submits a candidate that cannot be recorded
    const outcome = await runFeature(f.input, {
      ask: async (request) => {
        roles.push(request.role);
        if (request.role === "corrector") throw Error("Role interrupted");
        if (request.role === "implementer")
          return {
            summary: "Change the counter",
            edits:
              problem === "missing test"
                ? [f.edits[0]]
                : f.edits.map((e) => ({
                    ...e,
                    content: e.content.replace("==4;", "==5;"),
                  })),
          };
        return f.ask(request);
      },
      approve: async () => true,
      notice: () => {},
    });
    // then: observe retained state from disk and no Git advancement
    const [summary] = f.cli(["local-status"]).data.tasks;
    const { readTask } =
      await import("../../../src/infrastructure/config/local-feature-state.js");
    const state = readTask(f.store, summary.taskId);
    expect(outcome.kind).toBe("stopped");
    expect(state.phase).toBe("stopped");
    if (problem === "missing test") {
      expect(outcome.changed).toEqual(["src/Counter.java"]);
      expect(outcome.diff).toContain("add(int n)");
      expect(state.attempts).toEqual([]);
      expect(state.patch).toBe("");
      expect(roles).not.toContain("codeReviewer");
      expect(outcome.checks).toHaveLength(0);
    } else {
      expect(state.attempts).toMatchObject([
        {
          commit: null,
          check: { result: { passed: false } },
          review: { result: { findings: [] } },
        },
      ]);
      expect(state.active?.role).toBe("corrector");
    }
    expect(f.git("rev-parse", summary.ref)).toBe(base.head);
    expect(f.primary()).toEqual(base);
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "a declined reviewed plan leaves a discoverable clean branch",
  { timeout: 15000 },
  async (ctx) => {
    // given: a synthetic owner decline and disposable Counter
    const f = counterFeature(ctx);
    const base = f.primary();
    const roles: string[] = [];
    // when: the branch owner declines
    const outcome = await runFeature(f.input, {
      ask: async (request) => {
        roles.push(request.role);
        return f.ask(request);
      },
      approve: async () => false,
      notice: () => {},
    });
    // then: no implementation or integration follows
    const [summary] = f.cli(["local-status"]).data.tasks;
    expect(outcome.kind).toBe("stopped");
    expect(summary).toMatchObject({
      phase: "declined",
      verified: false,
      pending: expect.arrayContaining(["new plan", "integration"]),
    });
    expect(roles).toEqual(["analyst", "planner", "planReviewer"]);
    expect(f.git("rev-parse", summary.ref)).toBe(base.head);
    expect(f.primary()).toEqual(base);
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "a cumulative finding adds a checked correction child without rewriting the first commit",
  { timeout: 30000 },
  async (ctx) => {
    // given: one approved task and a late, scoped concern
    const f = counterFeature(ctx);
    let round = 0;
    const ref = "refs/heads/ai-runner/feature/add-amount";
    const before = f.primary();
    const roles: string[] = [];
    // when: the independent cumulative reviewer asks for a stronger test
    const result = await runFeature(f.input, {
      ask: async (request) => {
        roles.push(request.role);
        if (request.role === "codeReviewer" && ++round === 2)
          return {
            findings: [
              {
                priority: "must-fix",
                location: "test/CounterTest.java:1",
                issue: "Missing zero case",
                fix: "Check adding zero",
              },
            ],
            risks: ["Zero boundary"],
          };
        if (request.role === "corrector")
          return {
            summary: "Cover zero",
            edits: [
              {
                path: "test/CounterTest.java",
                content: f.edits[1]!.content.replace(
                  "==4;",
                  "==4; assert new Counter().add(0)==1;",
                ),
              },
            ],
          };
        return f.ask(request);
      },
      approve: async () => true,
      notice: () => {},
    });
    // then: a bounded second commit resolves it and reopens independent review
    expect(result.kind).toBe("ready");
    const first = f.git("rev-parse", ref + "^");
    const second = f.git("rev-parse", ref);
    const [summary] = f.cli(["local-status"]).data.tasks;
    expect(summary).toMatchObject({
      verified: true,
      pending: ["integration"],
      revisions: [
        { commit: first, parent: before.head, check: "pass", review: "pass" },
        {
          commit: second,
          parent: first,
          check: "pass",
          review: "pass",
          fixOf: first,
        },
      ],
    });
    expect(f.git("show", first + ":test/CounterTest.java")).not.toContain(
      "add(0)",
    );
    expect(f.git("show", second + ":test/CounterTest.java")).toContain(
      "add(0)",
    );
    expect(roles.filter((r) => r === "corrector")).toHaveLength(1);
    expect(round).toBe(4);
    expect(f.primary()).toEqual(before);
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "a failed test is corrected on the same parent and an advisory survives status",
  { timeout: 30000 },
  async (ctx) => {
    // given: an initial regression with a valid correction
    const f = counterFeature(ctx);
    const base = f.primary();
    const roles: string[] = [];
    // when: the first check fails and a fresh review accepts the corrected candidate
    const result = await runFeature(f.input, {
      ask: async (request) => {
        roles.push(request.role);
        if (request.role === "implementer")
          return {
            summary: "Change the counter",
            edits: f.edits.map((e) => ({
              ...e,
              content: e.content.replace("==4;", "==5;"),
            })),
          };
        if (request.role === "corrector")
          return { summary: "Repair assertion", edits: [f.edits[1]] };
        if (request.role === "codeReviewer")
          return {
            findings: [
              {
                priority: "nice-to-have",
                location: "test/CounterTest.java",
                issue: "Could use a named test",
                fix: "Extract later",
              },
            ],
            risks: ["Integer overflow"],
          };
        return f.ask(request);
      },
      approve: async () => true,
      notice: () => {},
    });
    // then: only the verified attempt changes Git history
    const [summary] = f.cli(["local-status"]).data.tasks;
    expect(result.kind).toBe("ready");
    expect(roles.filter((r) => r === "corrector")).toHaveLength(1);
    expect(summary).toMatchObject({
      verified: true,
      risks: ["Integer overflow"],
      revisions: [
        { attempt: 1, commit: null, parent: base.head, check: "fail" },
        {
          attempt: 2,
          correctionOf: 1,
          parent: base.head,
          commit: f.git("rev-parse", summary.ref),
          check: "pass",
        },
      ],
    });
    expect(f.git("rev-list", "--count", base.head + ".." + summary.ref)).toBe(
      "1",
    );
    expect(f.primary()).toEqual(base);
  },
);
