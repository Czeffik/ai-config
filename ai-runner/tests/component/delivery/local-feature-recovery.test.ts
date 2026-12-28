import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { featureRecovery } from "../../fixtures/cli/local-feature-recovery.js";

test("reconciles an absent allocation without replacing its numbered reservation", (ctx) => {
  // given: another owner branch occupies the requested name and the writer stops before Git
  const f = featureRecovery(ctx);
  const primary = f.primary();
  f.git("branch", f.branch);
  f.interrupt("reserved");
  const task = f.status();
  expect(task).toMatchObject({ phase: "reserved", ref: f.ref + "-2" });
  expect(existsSync(task.worktree)).toBe(false);

  // when: the owner reconciles twice without granting execution
  const first = f.recover(task.taskId);
  const second = f.recover(task.taskId);

  // then: absence is recorded once under the original identity
  expect(first.code, first.stderr).toBe(0);
  expect(first.data).toMatchObject({
    kind: "local-recovery",
    result: "absent",
    task: { taskId: task.taskId, ref: task.ref, phase: "absent" },
  });
  expect(first.data.task.pending).not.toContain("recovery");
  expect(first.data.task.next).toContain("new task");
  expect(second.code, second.stderr).toBe(0);
  expect(second.data.task).toEqual(first.data.task);
  expect(f.status(task.taskId)).toEqual(first.data.task);
  expect(
    f.git("for-each-ref", "--format=%(refname)", "refs/heads/ai-runner"),
  ).toBe(f.ref);
  expect(f.git("rev-parse", f.ref)).toBe(primary.head);
  expect(existsSync(task.worktree)).toBe(false);
  expect(f.trace()).toEqual(["stop:reserved"]);
  expect(f.primary()).toEqual(primary);
});

test("holds an interrupted allocation for manual inspection without adopting the link", (ctx) => {
  // given: real Git created a link and branch before the runner could populate or bind them
  const f = featureRecovery(ctx);
  const primary = f.primary();
  f.interrupt("partial");
  const task = f.status();
  expect(task).toMatchObject({ phase: "reserved", ref: f.ref });
  expect(f.worktree(task.ref)).toBe(task.worktree);
  const pointer = readFileSync(join(task.worktree, ".git"));
  expect(existsSync(join(task.worktree, "src"))).toBe(false);

  // when: the owner requests reconciliation twice
  for (const result of [f.recover(task.taskId), f.recover(task.taskId)]) {
    // then: each inspection leaves the worktree, journal and branch available for manual recovery
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/inspect|manual/i);
  }
  expect(f.status(task.taskId)).toEqual(task);
  expect(f.worktree(task.ref)).toBe(task.worktree);
  expect(readFileSync(join(task.worktree, ".git"))).toEqual(pointer);
  expect(existsSync(join(task.worktree, "src"))).toBe(false);
  expect(f.git("rev-parse", task.ref)).toBe(primary.head);
  expect(f.trace()).toEqual(["stop:partial"]);
  expect(f.primary()).toEqual(primary);
});

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "recovers a bound worktree before planning and retains a subsequently declined plan",
  { timeout: 65_000 },
  (ctx) => {
    // given: the verified link was recorded, before any check or planning call
    const f = featureRecovery(ctx);
    const primary = f.primary();
    f.interrupt("linked");
    const task = f.status();
    expect(task).toMatchObject({ phase: "linked", ref: f.ref });
    expect(f.linkedStatus(task.worktree)).toBe("");
    expect(f.trace()).toEqual(["stop:linked"]);

    // when: the owner reconciles the complete allocation, then explicitly resumes
    const recovered = f.recover(task.taskId);
    expect(recovered.code, recovered.stderr).toBe(0);
    expect(recovered.data).toMatchObject({
      result: "allocated",
      task: { taskId: task.taskId, ref: task.ref, phase: "resumable" },
    });
    const repeated = f.recover(task.taskId);
    expect(repeated.code, repeated.stderr).toBe(0);
    expect(repeated.data.task).toEqual(recovered.data.task);
    expect(f.trace()).toEqual(["stop:linked"]);
    const unauthorized = f.resume(task.taskId, { authorized: false });
    expect(unauthorized.code, unauthorized.stderr).toBe(1);
    expect(f.status(task.taskId)).toEqual(recovered.data.task);
    expect(f.trace()).toEqual(["stop:linked"]);
    const resumed = f.resume(task.taskId, { accepted: false });

    // then: only the baseline and planning run, and the declined checkpoint stays intact
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(resumed.data).toMatchObject({ kind: "stopped" });
    const declined = f.status(task.taskId);
    expect(declined).toMatchObject({ phase: "declined", revisions: [] });
    const trace = [
      "stop:linked",
      "jdk:0",
      "analyst:repository",
      "planner:plan-1",
      "planReviewer:plan-1",
      "approve",
    ];
    expect(f.trace()).toEqual(trace);
    const denied = f.recover(task.taskId);
    expect(denied.code, denied.stderr).toBe(1);
    expect(denied.stderr).toMatch(/declined|inspect/i);
    const deniedResume = f.resume(task.taskId);
    expect(deniedResume.code, deniedResume.stderr).toBe(1);
    expect(f.trace()).toEqual(trace);
    expect(f.status(task.taskId)).toEqual(declined);
    expect(f.git("rev-parse", task.ref)).toBe(primary.head);
    expect(f.linkedStatus(task.worktree)).toBe("");
    expect(f.primary()).toEqual(primary);
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "retains an interrupted role attempt without repeating it on recovery or resume",
  { timeout: 65_000 },
  (ctx) => {
    // given: the baseline passed and the planner call started before the process stopped
    const f = featureRecovery(ctx);
    const primary = f.primary();
    f.interrupt("planner");
    const task = f.status();
    expect(task).toMatchObject({
      phase: "planning",
      active: { role: "planner", taskId: "plan-1" },
      revisions: [],
    });
    const trace = [
      "jdk:0",
      "analyst:repository",
      "planner:plan-1",
      "stop:planner",
    ];
    expect(f.trace()).toEqual(trace);

    // when: the owner tries reconciliation and separately supplies renewed execution authority
    const recovered = f.recover(task.taskId);
    const resumed = f.resume(task.taskId);

    // then: unresolved role work is retained for inspection without repeating the call
    expect(recovered.code, recovered.stderr).toBe(1);
    expect(recovered.stderr).toMatch(/inspect|manual/i);
    expect(resumed.code, resumed.stderr).toBe(1);
    expect(f.status(task.taskId)).toEqual(task);
    expect(f.trace()).toEqual(trace);
    expect(f.git("rev-parse", task.ref)).toBe(primary.head);
    expect(f.linkedStatus(task.worktree)).toBe("");
    expect(f.primary()).toEqual(primary);
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "records an interrupted commit once and resumes only the remaining checked increment",
  { timeout: 65_000 },
  (ctx) => {
    // given: the first increment changed the feature ref before progress was recorded
    const f = featureRecovery(ctx);
    const primary = f.primary();
    f.interrupt("committed");
    const task = f.status();
    const [first, second] = f.increments;
    const commit = f.git("rev-parse", task.ref);
    const tree = f.git("rev-parse", commit + "^{tree}");
    const chain = () =>
      f.git("rev-list", "--reverse", primary.head + ".." + task.ref);
    expect(task).toMatchObject({
      phase: "committing",
      revisions: [{ taskId: first.id, commit: null }],
    });
    expect(chain()).toBe(commit);
    expect(f.git("show", "-s", "--format=%P", commit)).toBe(primary.head);
    expect(f.linkedStatus(task.worktree)).toBe("");
    for (const { path, content } of first.edits)
      expect(f.git("show", commit + ":" + path)).toBe(content.trimEnd());
    const initialTrace = [
      "jdk:0",
      "analyst:repository",
      "planner:plan-1",
      "planReviewer:plan-1",
      "approve",
      "implementer:" + first.id,
      "jdk:0",
      "codeReviewer:candidate-1",
      "stop:committed",
    ];
    expect(f.trace()).toEqual(initialTrace);

    // when: the owner reconciles twice and the CLI declines unattended execution
    const recovery = f.recover(task.taskId);
    expect(recovery.code, recovery.stderr).toBe(0);
    expect(recovery.data).toMatchObject({
      kind: "local-recovery",
      result: "recorded",
      task: {
        taskId: task.taskId,
        ref: task.ref,
        phase: "resumable",
        remaining: [second.id],
        revisions: [
          {
            taskId: first.id,
            parent: primary.head,
            tree,
            commit,
            check: "pass",
            review: "pass",
          },
        ],
      },
    });
    const repeated = f.recover(task.taskId);
    expect(repeated.code, repeated.stderr).toBe(0);
    expect(repeated.data.task).toEqual(recovery.data.task);
    const unattended = f.unattendedResume(task.taskId);
    expect(unattended.code).toBe(1);
    expect(unattended.stderr).toMatch(/terminal/i);
    expect(f.status(task.taskId)).toEqual(recovery.data.task);

    // then: reconciliation leaves one progress entry, one commit, and no new check or role call
    expect(chain()).toBe(commit);
    expect(f.trace()).toEqual(initialTrace);

    // when: the same task resumes with renewed authority through the offline composition
    const resumed = f.resume(task.taskId);

    // then: only the second increment and the independent cumulative review run
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(resumed.data).toMatchObject({ kind: "ready" });
    const final = f.git("rev-parse", task.ref);
    expect(chain()).toBe(commit + "\n" + final);
    expect(f.git("show", "-s", "--format=%P", final)).toBe(commit);
    expect(f.status(task.taskId)).toMatchObject({
      phase: "ready",
      verified: true,
      cumulativeReview: "pass",
      revisions: [
        { taskId: first.id, commit },
        {
          taskId: second.id,
          parent: commit,
          commit: final,
          check: "pass",
          review: "pass",
        },
      ],
    });
    expect(f.trace().slice(initialTrace.length)).toEqual([
      "implementer:" + second.id,
      "jdk:0",
      expect.stringMatching(/^codeReviewer:candidate-\d+$/u),
      expect.stringMatching(/^codeReviewer:cumulative-\d+$/u),
    ]);
    expect(f.linkedStatus(task.worktree)).toBe("");
    expect(f.primary()).toEqual(primary);
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "holds the staged candidate when interruption precedes the feature ref update",
  { timeout: 65_000 },
  (ctx) => {
    // given: the exact candidate has reached the real linked index but the feature ref remains at its parent
    const f = featureRecovery(ctx);
    const primary = f.primary();
    f.interrupt("staged");
    const task = f.status();
    const staged = () =>
      f.git("-C", task.worktree, "diff", "--cached", "--name-only");
    const paths = f.increments[0].edits
      .map(({ path }) => path)
      .sort()
      .join("\n");
    expect(task).toMatchObject({
      phase: "committing",
      revisions: [{ commit: null }],
    });
    expect(f.git("rev-parse", task.ref)).toBe(primary.head);
    expect(staged()).toBe(paths);
    const trace = f.trace();

    // when: the owner requests recovery of the pending commit
    const result = f.recover(task.taskId);

    // then: recovery keeps the staged files, old ref and last safe journal
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/inspect|manual/i);
    expect(f.git("rev-parse", task.ref)).toBe(primary.head);
    expect(staged()).toBe(paths);
    expect(f.status(task.taskId)).toEqual(task);
    expect(f.trace()).toEqual(trace);
    expect(f.primary()).toEqual(primary);
  },
);

test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK)(
  "refuses a different direct child with the checked tree and a clean worktree",
  { timeout: 65_000 },
  (ctx) => {
    // given: another disposable commit has the expected tree and parent but a different identity
    const f = featureRecovery(ctx);
    const primary = f.primary();
    f.interrupt("committed");
    const task = f.status();
    const exact = f.git("rev-parse", task.ref);
    const tree = f.git("rev-parse", exact + "^{tree}");
    const unrelated = f.git(
      "commit-tree",
      tree,
      "-p",
      primary.head,
      "-m",
      "Unrelated runner candidate",
    );
    expect(unrelated).not.toBe(exact);
    f.git("update-ref", task.ref, unrelated, exact);
    expect(f.git("show", "-s", "--format=%P %T", task.ref)).toBe(
      primary.head + " " + tree,
    );
    expect(f.linkedStatus(task.worktree)).toBe("");
    const trace = f.trace();
    const journal = join(task.directory, "journal.json");
    const before = readFileSync(journal);

    // when: the owner requests reconciliation
    const result = f.recover(task.taskId);

    // then: matching content cannot substitute for the recorded commit identity
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/inspect|manual/i);
    expect(f.git("rev-parse", task.ref)).toBe(unrelated);
    expect(readFileSync(journal)).toEqual(before);
    expect(f.trace()).toEqual(trace);
    expect(f.primary()).toEqual(primary);
  },
);

test("refuses a corrupt journal and preserves its bytes", (ctx) => {
  // given: a durable reservation with a damaged snapshot
  const f = featureRecovery(ctx);
  const primary = f.primary();
  f.interrupt("reserved");
  const task = f.status();
  const journal = join(task.directory, "journal.json");
  const snapshot = JSON.parse(readFileSync(journal, "utf8"));
  snapshot.state.version++;
  const corrupted = JSON.stringify(snapshot);
  writeFileSync(journal, corrupted);

  // when: the owner attempts recovery
  const result = f.recover(task.taskId);

  // then: the runner does not rewrite the journal or allocate a worktree
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toMatch(/journal|inspect/i);
  expect(readFileSync(journal, "utf8")).toBe(corrupted);
  expect(existsSync(task.worktree)).toBe(false);
  expect(f.git("branch", "--list")).toBe("* main");
  expect(f.trace()).toEqual(["stop:reserved"]);
  expect(f.primary()).toEqual(primary);
});

test.for(["committing", "ready", "unknown", null])(
  "retains a contradictory bound phase %j without a launch",
  async (phase, ctx) => {
    // given: an intact checksum but no intent or approved plan for the retained phase
    const { hash } =
      await import("../../../src/infrastructure/config/repository.js");
    const f = featureRecovery(ctx);
    f.interrupt("linked");
    const task = f.status();
    const journal = join(task.directory, "journal.json");
    const { state } = JSON.parse(readFileSync(journal, "utf8"));
    state.phase = phase;
    const bytes = JSON.stringify({
      state,
      digest: hash(JSON.stringify(state)),
    });
    writeFileSync(journal, bytes);
    // when: the owner tries to reconcile or continue
    const result = f.recover(task.taskId);
    // then: a valid checksum cannot turn an unknown state into fresh authority
    expect(result.code).toBe(1);
    expect(f.resume(task.taskId).code).toBe(1);
    expect(readFileSync(journal, "utf8")).toEqual(bytes);
    expect(f.trace()).toEqual(["stop:linked"]);
  },
);
