import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Plan } from "../../../src/domain/local-feature-delivery.js";
import { runFeature } from "../../../src/infrastructure/config/local-feature.js";
import { readTask } from "../../../src/infrastructure/config/local-feature-state.js";
import {
  answerFeature,
  cleanReview,
  counterSequence,
  independentCounter,
  walletSequence,
} from "../../fixtures/cli/local-feature-sequence.js";

const utc = () => new Date().toISOString();
const noNotice = () => {};

function roleInput(prompt: string): {
  diff?: string;
  readOnlyFiles?: Record<string, string>;
  editableFiles?: Record<string, string | null>;
} {
  return JSON.parse(prompt.slice(prompt.indexOf("\n\n{") + 2));
}

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK).for([
  { layout: "flat Counter", setup: counterSequence },
  { layout: "Wallet", setup: walletSequence },
])(
  "records each $layout increment before releasing the dependent assignment",
  { timeout: 40_000 },
  async ({ layout, setup }, ctx) => {
    // given: two independently checkable increments on a clean primary checkout
    const f = setup(ctx);
    const before = f.primary();
    const [first, second] = f.increments;
    const ref = `refs/heads/ai-runner/${f.input.type}/${f.input.description}`;
    const ask = answerFeature(f.plan, f.increments);
    const calls: {
      role: string;
      taskId: string;
      startedAt: string;
      endedAt: string;
    }[] = [];
    const reviews: ReturnType<typeof roleInput>[] = [];
    let approved: Plan | undefined;
    let dependency:
      | {
          observedAt: string;
          commit: string;
          parent: string;
          tree: string;
          status: string;
          files: string[];
          input: ReturnType<typeof roleInput>;
        }
      | undefined;

    // when: the runner composes approved synthetic role responses with real Git and JDK
    const startedAt = utc();
    const outcome = await runFeature(f.input, {
      ask: async (request) => {
        const { role, taskId, prompt } = request;
        const startedAt = utc();
        if (role === "implementer" && taskId === second.id) {
          const linked = f.worktree(ref);
          const commit = f.git("-C", linked, "rev-parse", "HEAD");
          dependency = {
            observedAt: utc(),
            commit,
            parent: f.git("show", "-s", "--format=%P", commit),
            tree: f.git("rev-parse", commit + "^{tree}"),
            status: f.git(
              "-C",
              linked,
              "--no-optional-locks",
              "status",
              "--porcelain",
              "--ignored",
            ),
            files: first.edits.map(({ path }) =>
              readFileSync(join(linked, path), "utf8"),
            ),
            input: roleInput(prompt),
          };
        }
        if (role === "codeReviewer") reviews.push(roleInput(prompt));
        try {
          return await ask(request);
        } finally {
          calls.push({ role, taskId, startedAt, endedAt: utc() });
        }
      },
      approve: async (plan) => {
        approved = plan;
        return true;
      },
      notice: noNotice,
    });
    const endedAt = utc();

    // then: the actual first checked tree was already committed and exposed as dependency input
    expect(outcome.kind, outcome.summary).toBe("ready");
    expect(approved).toEqual(f.plan);
    expect(dependency).toMatchObject({
      parent: before.head,
      status: "",
      files: first.edits.map(({ content }) => content),
      input: {
        readOnlyFiles: { [first.edits[0]!.path]: first.edits[0]!.content },
      },
    });
    if (layout === "Wallet") {
      const submission = "src/test/java/SubmissionTests.java";
      expect(f.git("ls-tree", "--name-only", before.head, submission)).toBe("");
      expect(dependency?.input.editableFiles?.[submission]).toBe(
        first.edits[1]!.content,
      );
    }
    const firstCommit = dependency!.commit;
    const tip = f.git("rev-parse", ref);
    const finalTree = f.git("rev-parse", tip + "^{tree}");
    expect(
      f.git("rev-list", "--reverse", before.head + ".." + ref).split("\n"),
    ).toEqual([firstCommit, tip]);
    expect(f.git("show", "-s", "--format=%P", tip)).toBe(firstCommit);
    expect(
      f.git(
        "-C",
        f.worktree(ref),
        "--no-optional-locks",
        "status",
        "--porcelain",
        "--ignored",
      ),
    ).toBe("");
    for (const [parent, commit, step] of [
      [before.head, firstCommit, first],
      [firstCommit, tip, second],
    ] as const) {
      expect(f.git("diff", "--name-only", parent, commit).split("\n")).toEqual(
        step.edits.map(({ path }) => path),
      );
      for (const { path, content } of step.edits) {
        expect(f.git("show", commit + ":" + path)).toBe(content.trim());
      }
    }

    // and: scoped reviews precede each successor and the final review sees the cumulative patch
    expect(calls.map(({ role }) => role)).toEqual([
      "analyst",
      "planner",
      "planReviewer",
      "implementer",
      "codeReviewer",
      "implementer",
      "codeReviewer",
      "codeReviewer",
    ]);
    expect(reviews.map(({ diff }) => diff?.trim())).toEqual(
      [
        [before.head, firstCommit],
        [firstCommit, tip],
        [before.head, tip],
      ].map(([parent, commit]) =>
        f.git(
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--binary",
          "--full-index",
          "--no-renames",
          parent!,
          commit!,
          "--",
        ),
      ),
    );
    const status = f.cli(["local-status"]);
    expect(status.code).toBe(0);
    expect(status.data.tasks).toMatchObject([
      { ref, worktree: f.worktree(ref), phase: "ready" },
    ]);
    const taskId: string = status.data.tasks[0].taskId;
    const state = readTask(f.store, taskId);
    expect(state.baselineCheck).toMatchObject({ passed: true });
    const commits = [
      {
        step: first,
        commit: firstCommit,
        parent: before.head,
        tree: dependency!.tree,
      },
      { step: second, commit: tip, parent: firstCommit, tree: finalTree },
    ];
    expect(state.attempts).toHaveLength(commits.length);
    for (const [index, { step, commit, parent, tree }] of commits.entries()) {
      const observed = state.attempts[index]!;
      expect(observed).toMatchObject({
        subject: { taskId: step.id, parent, tree },
        commit,
        check: {
          subject: observed.subject,
          image: f.input.image,
          recipe: "local-java",
          result: {
            passed: true,
            output: expect.stringContaining(step.checkOutput),
          },
        },
        review: {
          subject: observed.subject,
          independent: true,
          result: cleanReview,
        },
      });
    }
    if (layout === "Wallet") {
      expect(state.baselineCheck?.output).toContain("CHECKS 2 2");
      expect(state.baselineCheck?.output).not.toContain(
        "Running SubmissionTests",
      );
      for (const { check } of state.attempts) {
        expect(check?.result.output).toContain("CHECKS 2 2");
        expect(check?.result.output).toContain("Running SubmissionTests");
      }
    } else {
      expect(state.attempts[1]!.check?.result.output).toContain(
        "Running CounterTest",
      );
    }
    expect(state.reviews).toMatchObject([
      {
        head: tip,
        tree: finalTree,
        digest: state.evidence?.digest,
        review: cleanReview,
      },
    ]);
    expect(f.cli(["local-status", taskId]).data.tasks).toMatchObject([
      {
        taskId,
        ref,
        verified: true,
        pending: ["integration"],
        cumulativeReview: "pass",
        revisions: commits.map(({ step, commit, parent, tree }) => ({
          taskId: step.id,
          commit,
          parent,
          tree,
          check: "pass",
          review: "pass",
        })),
      },
    ]);
    const textStatus = f.cli(["local-status", taskId], undefined, false);
    expect(textStatus.code).toBe(0);
    for (const text of [
      ref,
      firstCommit,
      tip,
      "Cumulative review: pass",
      "Pending: integration",
    ]) {
      expect(textStatus.stdout).toContain(text);
    }
    expect(f.primary()).toEqual(before);
    console.log(
      JSON.stringify({
        layout,
        startedAt,
        endedAt,
        calls,
        base: before.head,
        target: before.main,
        ref,
        firstObservedAt: dependency!.observedAt,
        baselineCheck: state.baselineCheck,
        commits: state.attempts.map(({ subject, commit, check, review }) => ({
          subject,
          commit,
          check,
          review,
        })),
        cumulativeReview: state.reviews.at(-1),
      }),
    );
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "allocates separate branches and private histories for overlapping same-named tasks",
  { timeout: 40_000 },
  async (ctx) => {
    // given: the same requested branch in two private homes and an existing user branch
    const f = counterSequence(ctx);
    const other = independentCounter(f);
    const [first] = f.increments;
    const firstPlan = {
      goal: "Add an amount to the count",
      solution: "Add the supplied amount",
      acceptanceCriteria: ["Add the supplied amount"],
      tasks: [f.plan.tasks[0]!],
      tests: ["Run CounterTest"],
    };
    const firstAsk = answerFeature(firstPlan, [first]);
    const secondAsk = answerFeature(other.plan, [other.increment]);
    const leaf = "ai-runner/feature/add-amount";
    const plainRef = "refs/heads/" + leaf;
    const numberedRef = plainRef + "-2";
    const userRef = plainRef + "-3";
    f.git("branch", leaf + "-3", "HEAD^");
    const userTip = f.git("rev-parse", userRef);
    const before = f.primary();
    const firstNotices: string[] = [];
    const secondNotices: string[] = [];
    let otherKind: string | undefined;
    let overlap: { first: string; second: string; paths: string[] } | undefined;
    let firstTipWhileSecondFinished: string | undefined;

    // when: the second task checks and records its own change while the first analyst waits
    const firstResult = await runFeature(f.input, {
      ask: async (request) => {
        if (request.role === "analyst") {
          const secondResult = await runFeature(other.input, {
            ask: async (secondRequest) => {
              if (secondRequest.role === "analyst") {
                overlap = {
                  first: f.git("rev-parse", plainRef),
                  second: f.git("rev-parse", numberedRef),
                  paths: [f.worktree(plainRef), f.worktree(numberedRef)],
                };
              }
              return secondAsk(secondRequest);
            },
            approve: async () => true,
            notice: (message) => secondNotices.push(message),
          });
          otherKind = secondResult.kind;
          firstTipWhileSecondFinished = f.git("rev-parse", plainRef);
        }
        return firstAsk(request);
      },
      approve: async () => true,
      notice: (message) => firstNotices.push(message),
    });

    // then: both reservations overlap, with distinct edits, branches, journals and worktrees
    expect(firstResult.kind, firstResult.summary).toBe("ready");
    expect(otherKind).toBe("ready");
    expect(overlap).toMatchObject({ first: before.head, second: before.head });
    expect(new Set(overlap!.paths).size).toBe(2);
    expect(firstTipWhileSecondFinished).toBe(before.head);
    expect(firstNotices[0]).toContain(plainRef);
    expect(secondNotices[0]).toContain(numberedRef);
    const [plain, numbered] = [f.store, other.input.home].map((home) => {
      const status = f.cli(["local-status"], undefined, true, home);
      expect(status.code).toBe(0);
      expect(status.data.tasks).toHaveLength(1);
      return status.data.tasks[0];
    });
    expect(plain).toMatchObject({
      ref: plainRef,
      worktree: overlap!.paths[0],
      phase: "ready",
    });
    expect(numbered).toMatchObject({
      ref: numberedRef,
      worktree: overlap!.paths[1],
      phase: "ready",
    });
    expect(plain.taskId).not.toBe(numbered.taskId);
    expect(plain.directory).not.toBe(numbered.directory);
    expect(f.git("rev-parse", plainRef)).not.toBe(
      f.git("rev-parse", numberedRef),
    );
    for (const [ref, step, home, taskId] of [
      [plainRef, first, f.store, plain.taskId],
      [numberedRef, other.increment, other.input.home, numbered.taskId],
    ] as const) {
      expect(f.git("show", "-s", "--format=%P", ref)).toBe(before.head);
      for (const { path, content } of step.edits) {
        expect(f.git("show", ref + ":" + path)).toBe(content.trim());
      }
      expect(readTask(home, taskId).attempts).toMatchObject([
        { commit: f.git("rev-parse", ref) },
      ]);
    }
    expect(f.git("rev-parse", userRef)).toBe(userTip);
    expect(f.primary()).toEqual(before);
  },
);
