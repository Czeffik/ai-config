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
        if (request.role === "codeReviewer") reviewInput = request.prompt;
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
    expect(f.cli(["local-status"]).data.tasks).toHaveLength(1);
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
