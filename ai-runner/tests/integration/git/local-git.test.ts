import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { decideWorktree } from "../../../src/domain/coordination/worktrees.js";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import {
  forkGitProbe,
  gitFixture,
  gitProbeTimeout,
  incorporated,
  type Fixture,
  type Owned,
} from "./fixtures.js";
import type { ObservationResponse } from "./observe-process.js";
import { joinCleanup } from "../../fixtures/cli/children.js";
import { signature } from "../../fixtures/git/repository.js";

// Each scenario synchronously runs real Git commands with fsync in a disposable repository.
vi.setConfig({ testTimeout: 10_000 });

function candidate(
  f: Fixture,
  { git, worker }: Owned,
  content = "approved result\n",
) {
  const view = git.project(worker, ["src/"]);
  expect(existsSync(join(view.path, ".git"))).toBe(false);
  expect(existsSync(join(view.path, "shared"))).toBe(false);
  writeFileSync(join(view.path, "src/file"), content);
  chmodSync(join(view.path, "src/file"), 0o755);
  f.uses.set(worker.id, "exited");
  return git.collect(view, ["src/file"]);
}

it("isolates two runs and incorporates one exact candidate with durable intent and cleanup", async () => {
  // given: two sets of linked worktrees and one unrelated worktree
  using f = gitFixture();
  const foreign = join(f.root, "foreign");
  f.git("worktree", "add", "-b", "foreign", foreign, f.head);
  writeFileSync(join(foreign, "foreign.ignored"), "preserve");
  const [a, b] = await Promise.all([f.owned("one"), f.owned("two")]);
  const result = candidate(f, a);
  const otherResult = candidate(f, b, "second run result\n");
  const otherPreparation = b.git.prepare(b.integration, otherResult, signature);
  expect(a.git.observeCandidate(result)).toMatchObject({
    worktree: a.worker,
    gitCommonDirectory: f.gitCommonDirectory,
    worker: "stopped",
    dirtyPaths: ["src/file"],
    unsafePaths: [],
  });
  const checkPath = a.git.materialize(result.tree);
  const preparation = a.git.prepare(a.integration, result, signature);
  f.onRecord((intent) => {
    if (intent.kind === "advance" && intent.id === "commit-one") {
      expect(f.git("rev-parse", a.integration.ref)).toBe(f.head);
      expect(() =>
        f.git("cat-file", "-e", preparation.update.commit),
      ).toThrow();
    }
  });

  // when: the reviewed object advances the checked-out task worktree
  const [observed, otherObserved] = await Promise.all([
    a.git.advance("commit-one", a.integration, result, preparation),
    b.git.advance("commit-two", b.integration, otherResult, otherPreparation),
  ]);
  f.receipts.set("receipt-one", {
    id: "receipt-one",
    intentId: "commit-one",
    update: observed.update,
    worktree: a.worker,
    integration: a.integration,
  });
  const cleanWorker = await a.git.snapshotWorker(
    "snapshot-one",
    a.worker,
    "receipt-one",
  );
  expect(cleanWorker).toMatchObject({
    worktree: a.worker,
    worker: "stopped",
    dirtyPaths: [],
    unsafePaths: [],
  });
  const cleaned = await a.git.cleanup(
    "remove-one",
    a.worker,
    "receipt-one",
    "snapshot-one",
  );

  // then: the exact candidate and worker snapshot are separate and only owned resources changed
  expect(observed).toEqual({
    kind: "ref-updated",
    update: preparation.update,
    clean: true,
  });
  expect(f.git("rev-parse", a.integration.ref)).toBe(preparation.update.commit);
  expect(f.git("show", "-s", "--format=%T %P", preparation.update.commit)).toBe(
    `${result.tree} ${f.head}`,
  );
  expect(f.gitAt(a.integration.path, "status", "--porcelain")).toBe("");
  expect(readFileSync(join(checkPath, "src/file"), "utf8")).toBe(
    "approved result\n",
  );
  expect(statSync(join(checkPath, "src/file")).mode & 0o777).toBe(0o755);
  expect(cleaned.kind).toBe("removed");
  if (cleaned.kind !== "removed") throw new Error("expected removal");
  expect(cleaned.snapshot).not.toBe(preparation.update.commit);
  expect(f.git("show", "-s", "--format=%T %P", cleaned.snapshot)).toBe(
    `${result.tree} ${f.head}`,
  );
  expect(existsSync(a.worker.path)).toBe(false);
  expect(f.git("for-each-ref", "--format=%(refname)", a.worker.ref)).toBe("");
  expect(
    await a.git.cleanup("remove-one", a.worker, "receipt-one", "snapshot-one"),
  ).toEqual(cleaned);
  expect(f.git("rev-parse", "main")).toBe(f.head);
  expect(f.git("status", "--porcelain")).toBe("");
  expect(readFileSync(join(foreign, "foreign.ignored"), "utf8")).toBe(
    "preserve",
  );
  expect(otherObserved.update.commit).not.toBe(observed.update.commit);
  expect(f.git("rev-parse", b.worker.ref, b.integration.ref)).toBe(
    `${f.head}\n${otherPreparation.update.commit}`,
  );
  expect(readFileSync(join(b.integration.path, "src/file"), "utf8")).toBe(
    "second run result\n",
  );
});

it("finds the exact direct child after restart and preserves a changed task parent", async () => {
  // given: a verified candidate whose ref update already ran
  using f = gitFixture();
  const a = await f.owned();
  const result = candidate(f, a);
  const preparation = a.git.prepare(a.integration, result, signature);
  await a.git.advance("commit-one", a.integration, result, preparation);

  // when: the result was lost and a new process reconciles the recorded intent
  const restarted = f.adapter();
  expect(restarted.recover("commit-one")).toEqual({
    status: "observed",
    result: { kind: "ref-updated", update: preparation.update, clean: true },
  });
  const b = await f.owned("other");
  const other = candidate(f, b);
  const otherPreparation = b.git.prepare(b.integration, other, signature);
  f.gitAt(b.integration.path, "commit", "--allow-empty", "-m", "base drift");

  // then: this candidate requires fresh evidence and no second update was recorded
  await expect(
    b.git.advance("stale", b.integration, other, otherPreparation),
  ).rejects.toThrow();
  expect(f.intents.some(({ id }) => id === "stale")).toBe(false);
  f.gitAt(
    a.integration.path,
    "commit",
    "--allow-empty",
    "-m",
    "outside update",
  );
  expect(restarted.recover("commit-one")).toEqual({ status: "unknown" });
});

it.each([
  "hook",
  "filter",
  "fsmonitor",
  "include",
  "replacement",
  "attributes",
])(
  "refuses an unsafe %s before invoking any project code",
  async (mechanism) => {
    // given: a sentinel and a local repository mechanism
    using f = gitFixture();
    const worker = f.claim("one", "worker");
    const sentinel = join(f.root, "sentinel");
    const script = join(f.root, "control");
    writeFileSync(script, `#!/bin/sh\ntouch "${sentinel}"\ncat\n`, {
      mode: 0o755,
    });
    if (mechanism === "hook")
      writeFileSync(
        join(f.gitCommonDirectory, "hooks/post-checkout"),
        readFileSync(script),
        { mode: 0o755 },
      );
    if (mechanism === "filter") {
      writeFileSync(
        join(f.repository, ".gitattributes"),
        "* filter=sentinel\n",
      );
      f.git("add", ".gitattributes");
      f.git("commit", "-m", "filter attributes");
      f.git("config", "filter.sentinel.smudge", script);
      f.git("config", "filter.sentinel.clean", script);
    }
    if (mechanism === "fsmonitor") f.git("config", "core.fsmonitor", script);
    if (mechanism === "include")
      f.git("config", "include.path", join(f.root, "outside-config"));
    if (mechanism === "replacement")
      f.git("update-ref", `refs/replace/${f.head}`, f.head);
    if (mechanism === "attributes")
      writeFileSync(
        join(f.gitCommonDirectory, "info/attributes"),
        "* filter=sentinel\n",
      );

    // when: the first operation attempts to observe and create a worktree
    await expect(
      f.adapter().create("create", worker, "worker"),
    ).rejects.toThrow();

    // then: no script or Git effect ran
    expect(existsSync(sentinel)).toBe(false);
    expect(existsSync(worker.path)).toBe(false);
    expect(f.intents).toEqual([]);
  },
);

it("enforces complete rename endpoints, exact-file and directory-prefix scope, and declared safe additions", async () => {
  // given: a confined view of the exact source file
  using f = gitFixture();
  const a = await f.owned();
  const view = a.git.project(a.worker, ["src/file"]);
  f.uses.set(a.worker.id, "exited");

  // when: the result renames a file beyond that exact grant
  renameSync(join(view.path, "src/file"), join(view.path, "src/other"));
  expect(() => a.git.collect(view, ["src/file", "src/other"])).toThrow();
  const directory = a.git.project(a.worker, ["src/"]);
  renameSync(
    join(directory.path, "src/file"),
    join(directory.path, "src/other"),
  );
  writeFileSync(join(directory.path, "src2"), "lookalike prefix");
  expect(() =>
    a.git.collect(directory, ["src/file", "src/other", "src2"]),
  ).toThrow();
  rmSync(join(directory.path, "src2"));
  const leaf = a.git.project(a.worker, ["src/"]);
  renameSync(join(leaf.path, "src/file"), join(leaf.path, "same-name"));
  rmdirSync(join(leaf.path, "src"));
  renameSync(join(leaf.path, "same-name"), join(leaf.path, "src"));
  expect(() => a.git.collect(leaf, ["src", "src/file"])).toThrow();
  writeFileSync(join(directory.path, "src/ghost.ignored"), "ignored");
  expect(() =>
    a.git.collect(directory, ["src/file", "src/other", "src/ghost.ignored"]),
  ).toThrow();
  rmSync(join(directory.path, "src/ghost.ignored"));
  expect(() => a.git.collect(directory, ["src/file"])).toThrow();

  // then: the full rename is accepted only with both endpoints within scope and declared
  expect(a.git.collect(directory, ["src/file", "src/other"]).changes).toEqual([
    "src/file",
    "src/other",
  ]);
  expect(existsSync(join(a.worker.path, "src/file"))).toBe(false);
  expect(readFileSync(join(a.worker.path, "src/other"), "utf8")).toBe(
    "original\n",
  );
});

it("preserves dirty, in-use, stale-generation and reused worker resources", async () => {
  // given: the exact child already integrates the claimed worker result
  using f = gitFixture();
  const a = await f.owned();
  const result = candidate(f, a);
  incorporated(f, a, result, "commit-one", "receipt-one");

  // when: cleanup sees ignored content or uncertain ownership and use
  writeFileSync(join(a.worker.path, "generated.ignored"), "preserve");
  await expect(
    a.git.cleanup("remove-one", a.worker, "receipt-one"),
  ).rejects.toThrow();
  expect(readFileSync(join(a.worker.path, "generated.ignored"), "utf8")).toBe(
    "preserve",
  );
  rmSync(join(a.worker.path, "generated.ignored"));
  f.uses.set(a.worker.id, "live");
  await expect(
    a.git.cleanup("remove-one", a.worker, "receipt-one"),
  ).rejects.toThrow();
  f.uses.set(a.worker.id, "exited");
  f.claims.set(a.worker.id, { ...a.worker, generation: 2 });
  await expect(
    a.git.cleanup("remove-one", a.worker, "receipt-one"),
  ).rejects.toThrow();
  f.claims.set(a.worker.id, a.worker);
  renameSync(a.worker.path, `${a.worker.path}-saved`);
  mkdirSync(a.worker.path);
  writeFileSync(join(a.worker.path, "foreign"), "preserve");

  // then: the replacement and original contents are retained
  await expect(
    a.git.cleanup("remove-one", a.worker, "receipt-one"),
  ).rejects.toThrow();
  expect(readFileSync(join(a.worker.path, "foreign"), "utf8")).toBe("preserve");
  expect(readFileSync(join(`${a.worker.path}-saved`, "src/file"), "utf8")).toBe(
    "approved result\n",
  );
});

it("rejects symlink projection content, traversal, missing changes and a modified baseline", async () => {
  // given: one owned baseline and no active user
  using f = gitFixture();
  const a = await f.owned();
  f.uses.set(a.worker.id, "exited");

  // when: the requested scope, content or original baseline is invalid
  expect(() => a.git.project(a.worker, ["src/../"])).toThrow();
  const view = a.git.project(a.worker, ["src/"]);
  expect(() => a.git.collect(view, [])).toThrow();
  symlinkSync(join(f.repository, "shared"), join(view.path, "src/unsafe"));
  expect(() => a.git.collect(view, ["src/unsafe"])).toThrow();
  rmSync(join(view.path, "src/unsafe"));
  writeFileSync(join(view.path, "src/file"), "candidate");
  writeFileSync(join(a.worker.path, "shared"), "changed baseline");

  // then: the old projection cannot overwrite the worker after baseline drift
  expect(() => a.git.collect(view, ["src/file"])).toThrow();
  expect(readFileSync(join(a.worker.path, "src/file"), "utf8")).toBe(
    "original\n",
  );
});

it("ignores foreign Git environment before initial repository observation", async (context) => {
  using cleanup = joinCleanup(context);
  // given: environment overrides for another Git installation and a shell control
  using f = gitFixture();
  const foreign = join(f.root, "foreign");
  const sentinel = join(f.root, "environment-sentinel");
  const hook = join(f.root, "environment-hook");
  writeFileSync(hook, `#!/bin/sh\ntouch "${sentinel}"\n`, { mode: 0o755 });
  f.git("worktree", "add", "-b", "foreign", foreign, f.head);

  // when: a separate process creates and observes its own checkout under those overrides
  await using probe = forkGitProbe<ObservationResponse>(
    new URL("./observe-process.ts", import.meta.url),
    [],
    {
      execArgv: [
        "--import",
        new URL("../sqlite/resolve-typescript.mjs", import.meta.url).href,
      ],
      timeout: gitProbeTimeout(cleanup.deadline),
      env: {
        HOME: f.home,
        TMPDIR: f.root,
        PATH: process.env.PATH,
        GIT_DIR: join(f.gitCommonDirectory, "worktrees/foreign"),
        GIT_WORK_TREE: foreign,
        GIT_INDEX_FILE: join(f.root, "foreign-index"),
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.fsmonitor",
        GIT_CONFIG_VALUE_0: hook,
      },
    },
  );

  const { observed, expected } = await probe.receive();
  expect(await probe.closed).toEqual([0, null]);

  // then: only the registered repository and worktree were used
  expect(existsSync(sentinel)).toBe(false);
  expect(existsSync(join(f.root, "foreign-index"))).toBe(false);
  expect(f.gitAt(foreign, "rev-parse", "HEAD")).toBe(f.head);
  expect(expected).toMatchObject({
    ref: "refs/heads/codex/one-integration",
    head: expect.stringMatching(/^[0-9a-f]{40}$/),
    tree: expect.stringMatching(/^[0-9a-f]{40}$/),
  });
  expect(observed).toEqual(expected);
});

it("plans a distinct pinned parent pair for later target sync and rejects a moved pin", async () => {
  // given: an exact ordinary task head and an independently advanced main
  using f = gitFixture();
  const a = await f.owned();
  const result = candidate(f, a);
  const ordinary = a.git.prepare(a.integration, result, signature);
  await a.git.advance("commit-one", a.integration, result, ordinary);
  f.git("commit", "--allow-empty", "-m", "pinned main fixture");
  const mainTip = f.git("rev-parse", "main");
  const pin = {
    taskRef: a.integration.ref,
    taskHead: ordinary.update.commit,
    mainRef: "refs/heads/main" as const,
    mainTip,
    tree: result.tree,
  };

  // when: computing the exact object identity for the ordered pair
  const sync = a.git.prepareTargetSync(a.integration, pin, signature);

  // then: neither branch advances and a changed main invalidates the plan
  expect(sync.update).toMatchObject({
    ref: a.integration.ref,
    parents: [ordinary.update.commit, mainTip],
    mainTip,
    tree: result.tree,
  });
  expect(sync.update.commit).not.toBe(ordinary.update.commit);
  expect(f.git("rev-parse", a.integration.ref)).toBe(ordinary.update.commit);
  expect(f.git("rev-parse", "main")).toBe(mainTip);
  f.git("commit", "--allow-empty", "-m", "main moved again");
  expect(() => a.git.prepareTargetSync(a.integration, pin, signature)).toThrow(
    /stale/,
  );
});

it("reconciles an interruption between non-forced worktree removal and scoped ref deletion", async () => {
  // given: an exact receipt and cleanup intent interrupted before finishing
  using f = gitFixture();
  const a = await f.owned();
  const result = candidate(f, a);
  const receipt = incorporated(f, a, result, "commit-one", "receipt-one");
  f.onRecord((intent) => {
    if (intent.kind === "remove") f.uses.set(a.worker.id, "unknown");
  });
  await expect(
    a.git.cleanup("remove-one", a.worker, "receipt-one"),
  ).rejects.toThrow();
  f.uses.set(a.worker.id, "exited");
  const plan = f.intents.find(({ id }) => id === "remove-one");
  if (plan?.kind !== "remove")
    throw new Error("expected durable cleanup intent");

  // and: the equivalent crash fixture completed the non-forced removal only
  expect(f.git("rev-parse", a.worker.ref)).toBe(plan.snapshot);
  f.git("worktree", "remove", a.worker.path);
  expect(f.adapter().recover("remove-one")).toEqual({ status: "unknown" });

  // when: a fresh adapter reconciles the recorded cleanup with current custody
  const restarted = f.adapter();
  expect(
    await restarted.cleanup("remove-one", a.worker, "receipt-one"),
  ).toMatchObject({ kind: "removed", snapshot: plan.snapshot });

  // then: only the exact disposable ref was removed and the durable task result survived
  expect(f.git("for-each-ref", "--format=%(refname)", a.worker.ref)).toBe("");
  expect(f.git("rev-parse", a.integration.ref)).toBe(receipt.update.commit);
  expect(restarted.recover("remove-one")).toEqual({
    status: "observed",
    result: { kind: "worktree-removed", worktree: a.worker },
  });
});

it.each(["symlink", "submodule"])(
  "rejects a baseline containing a %s before reserving creation",
  async (entry) => {
    // given: an exact commit containing an unsupported Git leaf mode
    using f = gitFixture();
    if (entry === "symlink") {
      symlinkSync("shared", join(f.repository, "unsupported"));
      f.git("add", "unsupported");
    } else {
      f.git(
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${f.head},unsupported`,
      );
    }
    f.git("commit", "-m", "unsupported entry fixture");
    const worktree = {
      ...f.claim("one", "worker"),
      head: f.git("rev-parse", "HEAD"),
    };
    f.claims.set(worktree.id, worktree);

    // when: the trusted Git adapter attempts to create a worktree
    await expect(
      f.adapter().create("unsupported", worktree, "worker"),
    ).rejects.toThrow(/unsupported Git file mode|Unsupported Git tree entry/);

    // then: it records no effect and leaves the worktree path unallocated
    expect(f.intents).toEqual([]);
    expect(existsSync(worktree.path)).toBe(false);
  },
);

it("recovers a physical creation while its durable custody is still pending", async () => {
  // given: the creation ran but the durable store has yet to observe it
  using f = gitFixture();
  const worker = f.claim("one", "worker");
  f.pending.add(worker.id);
  await f.adapter().create("create-one", worker, "worker");

  // when: a fresh adapter independently checks the exact registration and contents
  const recovered = f.adapter().recover("create-one");

  // then: recovery returns the observed worktree without granting another creation
  expect(recovered).toEqual({
    status: "observed",
    result: { kind: "worktree-created", worktree: worker },
  });
  await expect(
    f.adapter().create("create-again", worker, "worker"),
  ).rejects.toThrow();
  expect(f.intents).toHaveLength(1);
});

it("resumes a snapshot with the exact result staged under its original worker parent", async () => {
  // given: a verified cleanup intent interrupted after staging, before advancing the disposable ref
  using f = gitFixture();
  const a = await f.owned();
  const result = candidate(f, a);
  const receipt = incorporated(f, a, result, "commit-one", "receipt-one");
  f.onRecord((intent) => {
    if (intent.kind === "snapshot") f.uses.set(a.worker.id, "unknown");
  });
  await expect(
    a.git.cleanup("remove-one", a.worker, "receipt-one"),
  ).rejects.toThrow();
  f.uses.set(a.worker.id, "exited");
  f.gitAt(a.worker.path, "read-tree", "--reset", result.tree);

  // when: the restarted consumer receives an exclusive grant to reconcile the exact cleanup
  const cleanup = await f
    .adapter()
    .cleanup("remove-one", a.worker, "receipt-one");

  // then: only the owned worker was retired
  expect(cleanup.kind).toBe("removed");
  expect(existsSync(a.worker.path)).toBe(false);
  expect(f.git("rev-parse", a.integration.ref)).toBe(receipt.update.commit);
});

it("rechecks the task parent after recording the exact commit intent", async () => {
  // given: a candidate that was current during prepare and an external branch update during reservation
  using f = gitFixture();
  const a = await f.owned();
  const result = candidate(f, a);
  const prepared = a.git.prepare(a.integration, result, signature);
  f.onRecord((intent) => {
    if (intent.kind === "advance")
      f.gitAt(
        a.integration.path,
        "commit",
        "--allow-empty",
        "-m",
        "parent moved during reservation",
      );
  });

  // when: the durable start no longer matches the task parent
  await expect(
    a.git.advance("commit-one", a.integration, result, prepared),
  ).rejects.toThrow(/parent is stale/);

  // then: the new head and candidate remain intact, and recovery preserves the uncertain intent
  expect(f.gitAt(a.integration.path, "status", "--porcelain")).toBe("");
  expect(f.git("rev-parse", a.integration.ref)).not.toBe(
    prepared.update.commit,
  );
  expect(readFileSync(join(a.worker.path, "src/file"), "utf8")).toBe(
    "approved result\n",
  );
  expect(f.adapter().recover("commit-one")).toEqual({ status: "unknown" });
});

it("resumes a successor plan at the same integration checkout and exact HEAD", async () => {
  // given: an earlier card is incorporated and a successor plan uses that exact baseline
  using f = gitFixture();
  const a = await f.owned("one");
  const other = await f.owned("other");
  const first = candidate(f, a);
  const prepared = a.git.prepare(a.integration, first, signature);
  await a.git.advance("commit-before-replan", a.integration, first, prepared);
  const observed = a.git.observeTask(a.integration);
  const renewed = {
    ...a.integration,
    planRef: "approved-successor-plan",
    head: observed.head,
  };
  const gitfile = readFileSync(join(a.integration.path, ".git"));
  const pathIdentity = statSync(a.integration.path).ino;
  const priorRefs = f.git("show-ref");
  const priorReflog = f.gitAt(a.integration.path, "reflog", "--format=%H");

  // when: renewal is attempted without a durable approved succession
  await expect(
    a.git.renewIntegration("unauthorized", a.integration, renewed, observed),
  ).rejects.toThrow();
  f.approveRenewal("renew-task", a.integration, renewed, observed);
  await expect(
    a.git.renewIntegration(
      "foreign",
      a.integration,
      { ...renewed, runId: other.integration.runId },
      observed,
    ),
  ).rejects.toThrow();
  await expect(
    a.git.renewIntegration(
      "other-generation",
      a.integration,
      { ...renewed, generation: 2 },
      observed,
    ),
  ).rejects.toThrow();
  await expect(
    a.git.renewIntegration(
      "stale-head",
      a.integration,
      { ...renewed, head: f.head },
      { ...observed, head: f.head },
    ),
  ).rejects.toThrow();

  // then: only the authorized integration custody changes, with the physical checkout and refs intact
  expect(
    await a.git.renewIntegration(
      "renew-task",
      a.integration,
      renewed,
      observed,
    ),
  ).toEqual(observed);
  const restarted = f.adapter();
  expect(restarted.observeTask(renewed)).toEqual(observed);
  expect(restarted.recover("renew-task")).toMatchObject({
    status: "observed",
    result: { kind: "integration-renewed", worktree: renewed, observed },
  });
  expect(() => restarted.observeTask(a.integration)).toThrow();
  await expect(
    restarted.renewIntegration("stale-owner", a.integration, renewed, observed),
  ).rejects.toThrow();
  await expect(
    restarted.renewIntegration(
      "worker",
      a.worker,
      { ...a.worker, planRef: renewed.planRef },
      observed,
    ),
  ).rejects.toThrow();
  expect(() =>
    restarted.observeCandidate({
      ...first,
      worktree: { ...a.worker, planRef: renewed.planRef },
    }),
  ).toThrow();
  expect(readFileSync(join(renewed.path, ".git"))).toEqual(gitfile);
  expect(statSync(renewed.path).ino).toBe(pathIdentity);
  expect(f.git("show-ref")).toBe(priorRefs);
  expect(f.gitAt(renewed.path, "reflog", "--format=%H")).toBe(priorReflog);

  // when: a worker under the newly approved plan delivers the next card
  const worker = {
    ...f.claim("successor", "worker"),
    runId: renewed.runId,
    planRef: renewed.planRef,
    head: observed.head,
  };
  f.claims.set(worker.id, worker);
  await restarted.create("create-successor-worker", worker, "worker");
  const second = candidate(
    f,
    { git: restarted, worker, integration: renewed },
    "replanned result\n",
  );
  const next = restarted.prepare(renewed, second, signature);
  await restarted.advance("commit-after-replan", renewed, second, next);

  // then: the new direct child uses the approved head and old and foreign workers retain their files
  expect(f.git("rev-parse", renewed.ref)).toBe(next.update.commit);
  expect(f.git("rev-parse", `${next.update.commit}^`)).toBe(observed.head);
  expect(readFileSync(join(a.worker.path, "src/file"), "utf8")).toBe(
    "approved result\n",
  );
  expect(readFileSync(join(other.worker.path, "src/file"), "utf8")).toBe(
    "original\n",
  );
  expect(f.git("rev-parse", "main", other.integration.ref)).toBe(
    `${f.head}\n${f.head}`,
  );
});

it("observes unclaimed absence before domain reservation and recovers the exact worker effect", async () => {
  // given: an approved worker claim with neither path nor ref custody acquired
  using f = gitFixture();
  const git = f.adapter();
  const worker = f.claim("run", "worker");
  const integration = f.claim("run", "integration");
  f.claims.delete(worker.id);
  const owner = {
    runId: worker.runId,
    planRef: worker.planRef,
    repository: worker.repository,
  };
  const gitCommonDirectory = f.gitCommonDirectory;
  const facts = {
    version: 1,
    root: f.worktreeRoot,
    gitCommonDirectory,
    taskRef: integration.ref,
    worktrees: [],
    reserved: worker,
    custody: { path: null, ref: null },
    effectSlot: null,
  };

  // when: supplying the independent filesystem and Git observation to the domain
  const observed = git.observeCreation(worker, "worker");
  const decision = decideWorktree(
    {
      kind: "materialize",
      owner,
      expectedVersion: 1,
      reservationId: "domain-worker",
      worktree: worker,
      observed,
      proof: null,
    },
    facts,
  );

  // then: only the worker is eligible for the domain's custody transaction
  expect(observed).toEqual({ kind: "absent", canonicalPath: worker.path });
  expect(decision.kind).toBe("eligible");
  if (decision.kind !== "eligible")
    throw new Error("expected worker reservation");
  expect(
    decideWorktree(
      {
        kind: "materialize",
        owner,
        expectedVersion: 1,
        reservationId: "task-branch",
        worktree: integration,
        observed: git.observeCreation(integration, "integration"),
        proof: null,
      },
      { ...facts, reserved: integration },
    ),
  ).toMatchObject({ kind: "rejected" });
  await expect(git.create("domain-worker", worker, "worker")).rejects.toThrow();
  expect(f.intents).toHaveLength(0);

  // given: the domain reservation and both pending custody keys have been committed
  const reservation = decision.reservation;
  f.claims.set(worker.id, worker);
  f.pending.add(worker.id);
  const holder = {
    worktree: worker,
    gitCommonDirectory,
    state: "pending" as const,
  };
  const authority = {
    owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "lease",
    until: 10,
  };
  const slot = { reservation, state: "reserved" as const };
  const reserved = {
    version: 2,
    reservation,
    state: "reserved" as const,
    slot,
    authority,
    custody: { path: holder, ref: holder },
  };
  f.onRecord(async (intent) => {
    expect(intent).toMatchObject({
      kind: "create",
      role: "worker",
      id: reservation.id,
      worktree: worker,
    });
    expect(existsSync(worker.path)).toBe(false);
    expect(
      await recordEffect(
        {
          kind: "start",
          expectedVersion: 2,
          reservation,
          authority,
          now: 1,
          observation: null,
        },
        reserved,
        {
          async apply(start) {
            expect(start).toMatchObject({
              next: "executing",
              disposition: "start",
            });
            return "recorded";
          },
        },
      ),
    ).toMatchObject({ kind: "started" });
  });

  // when: the approved worker effect runs and the process restarts before recording its result
  await git.create(reservation.id, worker, "worker");
  const recovered = f.adapter().recover(reservation.id);
  if (
    recovered.status !== "observed" ||
    recovered.result.kind !== "worktree-created"
  )
    throw new Error("expected independently observed worker creation");
  const observation = {
    id: "physical-worker",
    reservationId: reservation.id,
    owner,
    target: reservation.target,
    status: "observed" as const,
    result: recovered.result,
  };
  const executing = {
    ...reserved,
    version: 3,
    state: "executing" as const,
    slot: { ...slot, state: "executing" as const },
    observation,
  };

  // then: the domain accepts the exact Git result without a second effect
  expect(
    await recordEffect(
      {
        kind: "recover",
        expectedVersion: 3,
        reservation,
        observation,
      },
      executing,
      {
        async apply(recovery) {
          expect(recovery).toMatchObject({
            next: "observed",
            disposition: "recover",
          });
          return "recorded";
        },
      },
    ),
  ).toMatchObject({ kind: "reconciled", disposition: "recover" });
  expect(f.intents).toHaveLength(1);
});

it("requires distinct current-plan admission to materialize the task integration branch", async () => {
  // given: the task ref has pending custody but no integration admission
  using f = gitFixture();
  const git = f.adapter();
  const integration = f.claim("one", "integration");
  await expect(
    git.create("unapproved-task", integration, "integration"),
  ).rejects.toThrow();
  expect(existsSync(integration.path)).toBe(false);

  // when: the approved run authorizes that exact integration claim
  f.approveIntegration("admitted-task", integration);
  await git.create("admitted-task", integration, "integration");

  // then: the distinct intent and physical observation identify the admitted task checkout
  expect(f.intents).toEqual([
    expect.objectContaining({
      kind: "create-integration",
      id: "admitted-task",
      worktree: integration,
    }),
  ]);
  expect(f.adapter().recover("admitted-task")).toMatchObject({
    status: "observed",
    result: { kind: "integration-created", worktree: integration },
  });
});

it("refuses a declared common directory with its own common-directory marker", () => {
  // given: a declared common directory with a benign self marker
  using f = gitFixture();
  const worker = f.claim("one", "worker");
  writeFileSync(join(f.gitCommonDirectory, "commondir"), ".\n");

  // when: observing the registered path and ref
  expect(() => f.adapter().observeCreation(worker, "worker")).toThrow(
    /terminal common directory/,
  );

  // then: the worktree remains absent and no effect was reserved
  expect(existsSync(worker.path)).toBe(false);
  expect(f.intents).toHaveLength(0);
});

it("reaps a stalled writer before the Git fixture needs cleanup", async () => {
  // given: setup left only a short time before the cleanup window
  const timeout = gitProbeTimeout(10_000, 8_980);
  await using writer = forkGitProbe(
    new URL("../../fixtures/git/parallel-child.mjs", import.meta.url),
    [],
    { env: {}, execArgv: [], timeout },
  );

  // when: both ends wait for the other to send the first message
  const reservation = writer.receive();

  // then: timeout interrupts IPC and the child has closed
  await expect(reservation).rejects.toThrow(
    "parallel-child.mjs exceeded 20 ms",
  );
  expect(await writer.closed).toEqual([null, "SIGKILL"]);
});

it.for(["timeout", "stop", "crash", "exit"] as const)(
  "joins a blocked Git reader before releasing its workspace on %s",
  async (reason, context) => {
    using cleanup = joinCleanup(context);
    // given: Git cannot finish until this test closes the writer, even if Node exits
    using f = gitFixture();
    const fifo = join(f.root, "input");
    execFileSync("/usr/bin/mkfifo", [fifo], { timeout: 1_000 });
    await using _writer = await open(fifo, "r+");
    await using probe = forkGitProbe<number, "crash" | "exit">(
      new URL("../../fixtures/git/blocked-reader.mjs", import.meta.url),
      [f.executable, fifo],
      {
        env: { HOME: f.home, PATH: "/usr/bin:/bin", TMPDIR: f.root },
        execArgv: [],
        timeout: Math.min(500, gitProbeTimeout(cleanup.deadline)),
      },
    );
    const pid = await probe.receive();
    expect(process.kill(pid, 0)).toBe(true);

    // when: the owner stops the probe or the wrapper exits on its own
    if (reason === "timeout")
      await expect(probe.receive()).rejects.toThrow(
        "blocked-reader.mjs exceeded",
      );
    else if (reason === "stop") await Promise.all([probe.stop(), probe.stop()]);
    else probe.send(reason);

    // then: closure includes Git while the workspace and writer are still owned
    expect(await probe.closed).toEqual(
      reason === "exit" ? [0, null] : [null, "SIGKILL"],
    );
    expect(() => process.kill(-probe.pid!, 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
    );
    expect(() => process.kill(pid, 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
    );
  },
);

it("caps a Git probe and refuses launch when only cleanup time remains", () => {
  // given: a fast case with a fixed deadline
  const deadline = 10_000;

  // when: requesting probe lifetimes at entry and after slow setup
  const initial = gitProbeTimeout(deadline, 0);
  const late = () => gitProbeTimeout(deadline, 9_000);

  // then: even an early probe has a short limit and a late one cannot start
  expect(initial).toBe(2_000);
  expect(late).toThrow("Git probe");
});

it("advances two independent processes through overlapping durable intents in one repository", async (context) => {
  using cleanup = joinCleanup(context);
  // given: two exact candidates, two per-run state records, and a dirty foreign checkout
  using f = gitFixture();
  const foreign = join(f.root, "foreign");
  f.git("worktree", "add", "-b", "foreign", foreign, f.head);
  writeFileSync(join(foreign, "foreign.ignored"), "keep foreign data");
  const a = await f.owned("one");
  const b = await f.owned("two");
  const jobs = [a, b].map((run) => {
    const { worker, integration } = run;
    const result = candidate(f, run, `result for ${worker.runId}\n`);
    return {
      id: `commit-${worker.runId}`,
      integration,
      candidate: result,
      prepared: run.git.prepare(integration, result, signature),
      intentPath: join(f.root, `${worker.runId}-intent`),
      receiptPath: join(f.root, `${worker.runId}-receipt`),
      options: {
        executable: f.executable,
        repository: f.repository,
        gitCommonDirectory: f.gitCommonDirectory,
        worktreeRoot: f.worktreeRoot,
        privateRoot: f.privateRoot,
      },
    };
  });

  // when: both child processes independently run real Git up to their recorded start
  const writer = () =>
    forkGitProbe<
      { status: string; pid: number },
      (typeof jobs)[number] | "advance"
    >(new URL("../../fixtures/git/parallel-child.mjs", import.meta.url), [], {
      env: { HOME: f.home, PATH: "/usr/bin:/bin", TMPDIR: f.root },
      execArgv: [],
      timeout: gitProbeTimeout(cleanup.deadline),
    });
  await using first = writer();
  await using second = writer();
  const children = [first, second];
  const reservations = await Promise.all(
    children.map((child, i) => child.receive(jobs[i]!)),
  );
  expect(reservations).toEqual(
    children.map(({ pid }) => ({ status: "reserved", pid })),
  );
  expect(new Set(children.map(({ pid }) => pid)).size).toBe(2);
  for (const job of jobs) {
    expect(JSON.parse(readFileSync(job.intentPath, "utf8"))).toMatchObject({
      id: job.id,
      kind: "advance",
      update: job.prepared.update,
    });
    expect(f.git("rev-parse", job.integration.ref)).toBe(f.head);
  }

  // and: both independent executors are released to complete their exact ref changes
  for (const child of children) child.send("advance");
  expect(await Promise.all(children.map(({ closed }) => closed))).toEqual([
    [0, null],
    [0, null],
  ]);

  // then: each durable result matches its own branch and the unrelated state is intact
  for (const job of jobs) {
    expect(JSON.parse(readFileSync(job.receiptPath, "utf8"))).toEqual({
      kind: "ref-updated",
      clean: true,
      update: job.prepared.update,
    });
    expect(f.git("rev-parse", job.integration.ref)).toBe(
      job.prepared.update.commit,
    );
    expect(
      f.git("show", "-s", "--format=%T %P", job.prepared.update.commit),
    ).toBe(`${job.candidate.tree} ${f.head}`);
    expect(f.gitAt(job.integration.path, "status", "--porcelain")).toBe("");
  }
  expect(f.git("rev-parse", "main", "foreign")).toBe(`${f.head}\n${f.head}`);
  expect(readFileSync(join(foreign, "foreign.ignored"), "utf8")).toBe(
    "keep foreign data",
  );
}, 10_000);

it.each([
  "before snapshot",
  "before removal",
  "after checkout removal",
  "already removed",
])(
  "preserves and reconciles historical worker cleanup across renewal (%s)",
  async (checkpoint) => {
    // given: an exact old-plan worker result and its durable receipt
    using f = gitFixture();
    const a = await f.owned("old");
    const result = candidate(f, a);
    const receipt = incorporated(f, a, result, "old-commit", "old-receipt");
    const removalId = "old-removal";

    let removed;
    if (checkpoint === "already removed") {
      removed = await a.git.cleanup(removalId, a.worker, receipt.id);
      f.settleRemoval(removalId);
    } else {
      f.onRecord((intent) => {
        if (
          intent.kind ===
          (checkpoint === "before snapshot" ? "snapshot" : "remove")
        )
          f.uses.set(a.worker.id, "unknown");
      });
      await expect(
        a.git.cleanup(removalId, a.worker, receipt.id),
      ).rejects.toThrow();
      f.uses.set(a.worker.id, "exited");
      if (checkpoint === "after checkout removal")
        f.git("worktree", "remove", a.worker.path);
    }

    // and: an approved successor keeps the same task ref, checkout and HEAD
    const observed = a.git.observeTask(a.integration);
    let renewed = {
      ...a.integration,
      planRef: "successor-plan",
      head: observed.head,
    };
    f.approveRenewal("renew-task", a.integration, renewed, observed);
    await a.git.renewIntegration(
      "renew-task",
      a.integration,
      renewed,
      observed,
    );
    if (checkpoint === "after checkout removal") {
      const final = { ...renewed, planRef: "second-successor" };
      f.approveRenewal("renew-again", renewed, final, observed);
      await a.git.renewIntegration("renew-again", renewed, final, observed);
      renewed = final;
    }

    // when: a restarted executor resumes or replays the old worker's removal
    const restarted = f.adapter();
    const cleaned = await restarted.cleanup(removalId, a.worker, receipt.id);

    // then: the historical receipt remains valid and only its exact worker is retired
    expect(cleaned).toMatchObject({ kind: "removed", worktree: a.worker });
    if (removed) expect(cleaned).toEqual(removed);
    expect(f.receipts.get(receipt.id)).toEqual(receipt);
    expect(restarted.recover(removalId)).toMatchObject({
      status: "observed",
      result: { kind: "worktree-removed", worktree: a.worker },
    });
    expect(restarted.observeTask(renewed)).toEqual(observed);
    expect(existsSync(a.worker.path)).toBe(false);
    expect(f.git("for-each-ref", "--format=%(refname)", a.worker.ref)).toBe("");
  },
);

it("preserves old-plan cleanup when linked succession or current ancestry is unverified", async () => {
  // given: historical incorporation and a foreign workflow with its own approved renewal
  using f = gitFixture();
  const a = await f.owned("old");
  const b = await f.owned("foreign");
  const result = candidate(f, a);
  incorporated(f, a, result, "old-commit", "old-receipt");
  const foreign = b.git.observeTask(b.integration);
  const foreignNext = { ...b.integration, planRef: "foreign-next" };
  f.approveRenewal("foreign-renewal", b.integration, foreignNext, foreign);
  await b.git.renewIntegration(
    "foreign-renewal",
    b.integration,
    foreignNext,
    foreign,
  );
  const observed = a.git.observeTask(a.integration);
  const next = { ...a.integration, planRef: "next", head: observed.head };
  f.approveRenewal("renew", a.integration, next, observed);
  await a.git.renewIntegration("renew", a.integration, next, observed);

  // when: the authority lookup returns a foreign renewal, or misses the approved link
  const restarted = f.adapter();
  f.setCleanupSuccessor(a.integration, "foreign-renewal");
  await expect(
    restarted.cleanup("foreign-attempt", a.worker, "old-receipt"),
  ).rejects.toThrow();
  f.setCleanupSuccessor(a.integration, null);
  await expect(
    restarted.cleanup("missing-attempt", a.worker, "old-receipt"),
  ).rejects.toThrow();

  // and: an approved successor's task ref no longer contains the old integration
  f.setCleanupSuccessor(a.integration, "renew");
  f.gitAt(next.path, "reset", "--hard", f.head);
  await expect(
    restarted.cleanup("stale-ancestry", a.worker, "old-receipt"),
  ).rejects.toThrow();

  // then: no cleanup can begin and the worker still has the exact old result
  expect(
    f.intents.some(({ kind }) => kind === "snapshot" || kind === "remove"),
  ).toBe(false);
  expect(f.git("rev-parse", a.worker.ref)).toBe(f.head);
  expect(readFileSync(join(a.worker.path, "src/file"), "utf8")).toBe(
    "approved result\n",
  );
  expect(restarted.observeTask(foreignNext)).toEqual(foreign);
});

it("requires stopped custody for absent unsettled removals and durable completion for released replay", async () => {
  // given: an exact receipt and a removal interrupted with its intent still unsettled
  using f = gitFixture();
  const a = await f.owned("old");
  const result = candidate(f, a);
  const receipt = incorporated(f, a, result, "old-commit", "old-receipt");
  const receiptId = receipt.id;
  const removalId = "interrupted-remove";
  f.onRecord((intent) => {
    if (intent.kind === "remove") f.uses.set(a.worker.id, "unknown");
  });
  await expect(a.git.cleanup(removalId, a.worker, receiptId)).rejects.toThrow();
  const plan = f.intents.find(({ id }) => id === removalId);
  if (plan?.kind !== "remove")
    throw new Error("expected durable cleanup intent");

  // and: the equivalent crash fixture completed the physical Git removal only
  f.git("worktree", "remove", a.worker.path);
  f.git("update-ref", "--no-deref", "-d", a.worker.ref, plan.snapshot);
  const restarted = f.adapter();
  const expectUnsettled = async () => {
    expect(restarted.recover(removalId)).toEqual({ status: "unknown" });
    await expect(
      restarted.cleanup(removalId, a.worker, receiptId),
    ).rejects.toThrow();
  };

  // when: records still show a live or unknown user, or the exact custody is missing or uncertain
  for (const use of ["live", "unknown"] as const) {
    f.uses.set(a.worker.id, use);
    await expectUnsettled();
  }
  f.uses.set(a.worker.id, "exited");
  f.claims.delete(a.worker.id);
  await expectUnsettled();
  f.claims.set(a.worker.id, a.worker);
  f.uncertain.add(a.worker.id);
  await expectUnsettled();
  f.uncertain.delete(a.worker.id);

  // then: a stopped worker with exact custody is eligible for independent observation
  const observed = {
    status: "observed",
    result: { kind: "worktree-removed", worktree: a.worker },
  };
  expect(restarted.recover(removalId)).toEqual(observed);
  const removed = await restarted.cleanup(removalId, a.worker, receiptId);
  expect(removed).toEqual({
    kind: "removed",
    worktree: a.worker,
    snapshot: plan.snapshot,
  });

  // when: the verified removal is settled and custody released by the authority
  f.settleRemoval(removalId);

  // then: replay requires a completion bound to the exact removal and receipt
  const completion = f.completions.get(removalId);
  if (!completion) throw new Error("expected durable completion");
  f.completions.set(removalId, {
    ...completion,
    intent: {
      ...completion.intent,
      receipt: { ...completion.intent.receipt, id: "foreign-receipt" },
    },
  });
  await expectUnsettled();
  f.completions.set(removalId, completion);
  expect(restarted.recover(removalId)).toEqual(observed);
  expect(await restarted.cleanup(removalId, a.worker, receiptId)).toEqual(
    removed,
  );
  expect(f.git("rev-parse", a.integration.ref)).toBe(receipt.update.commit);
});
