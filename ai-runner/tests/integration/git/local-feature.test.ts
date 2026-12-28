import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  featureRepository,
  featureScope,
} from "../../fixtures/git/local-feature.js";

it("records the exact checked tree as one clean child and preserves the primary checkout", ({
  onTestFinished,
}) => {
  // given: an admitted primary checkout, a reserved linked path and two exact edits
  const fixture = featureRepository();
  onTestFinished(fixture.dispose);
  const primary = fixture.primary();
  const binding = fixture.create();
  expect(fixture.adapter().observe(binding, fixture.head)).toEqual({
    head: fixture.head,
    tree: fixture.git("rev-parse", "HEAD^{tree}"),
  });
  const edits = fixture.edit();

  // when: preparation freezes the changed bytes and commit consumes persisted intent
  const candidate = fixture
    .adapter()
    .prepare(binding, fixture.head, edits, featureScope);
  expect(candidate.paths).toEqual(["src/added", "src/file"]);
  expect(candidate.diff).toContain("+approved independent assertion");
  expect(candidate.diff).toContain("+approved result");
  const intent = fixture.adapter().intent(binding, candidate, {
    name: "ai-runner",
    email: "local-feature@ai-runner.invalid",
    timestamp: 1_767_225_600,
    message:
      "Add counter behavior\n\nKeep the behavior and its assertion together",
  });
  expect(() => fixture.git("cat-file", "-e", intent.commit)).toThrow();
  expect(fixture.git("rev-parse", fixture.ref)).toBe(fixture.head);
  expect(fixture.gitAt(fixture.path, "diff", "--cached")).toBe("");
  const persisted = JSON.parse(JSON.stringify(intent)) as typeof intent;
  const observed = fixture.adapter().commit(persisted, edits, featureScope);

  // then: ordinary Git and a new adapter identify the same object and clean worktree
  expect(observed).toEqual({ head: intent.commit, tree: candidate.tree });
  expect(fixture.adapter().observeCommit(persisted)).toEqual(observed);
  expect(
    fixture.git("show", "-s", "--format=%T %P%n%an%n%B", intent.commit),
  ).toBe(
    `${candidate.tree} ${fixture.head}\nai-runner\nAdd counter behavior\n\nKeep the behavior and its assertion together`,
  );
  expect(fixture.git("show", `${intent.commit}:src/added`)).toBe(
    "approved independent assertion",
  );
  expect(
    fixture.gitAt(fixture.path, "status", "--porcelain", "--ignored"),
  ).toBe("");
  expect(fixture.primary()).toEqual(primary);
  expect(() =>
    fixture.adapter().commit(persisted, edits, featureScope),
  ).toThrow();
  expect(
    fixture.git("rev-list", "--count", `${fixture.head}..${fixture.ref}`),
  ).toBe("1");
});

it.for([
  "ignored",
  "untracked",
  "staged",
  "mode",
  "in-progress",
  "detached",
  "other branch",
])(
  "refuses a %s primary before creating a worktree",
  (problem, { onTestFinished }) => {
    // given: an unsupported primary baseline
    const fixture = featureRepository();
    onTestFinished(fixture.dispose);
    const file = join(fixture.repository, "src/file");
    if (problem === "ignored")
      writeFileSync(join(fixture.repository, "extra.ignored"), "retain");
    if (problem === "untracked")
      writeFileSync(join(fixture.repository, "extra"), "retain");
    if (problem === "staged") {
      writeFileSync(file, "staged\n");
      fixture.git("add", "src/file");
    }
    if (problem === "mode") chmodSync(file, 0o755);
    if (problem === "in-progress")
      writeFileSync(
        join(fixture.gitCommonDirectory, "MERGE_HEAD"),
        fixture.head,
      );
    if (problem === "detached")
      fixture.git("checkout", "--detach", fixture.head);
    if (problem === "other branch") fixture.git("checkout", "-b", "foreign");

    // when: the adapter checks admission
    expect(() => fixture.adapter().observePrimary()).toThrow();

    // then: the feature ref and link are still absent
    expect(existsSync(fixture.path)).toBe(false);
    expect(
      fixture.git("for-each-ref", "--format=%(refname)", fixture.ref),
    ).toBe("");
  },
);

it("observes packed and dangling symbolic refs and rejects an occupied reservation", ({
  onTestFinished,
}) => {
  // given: a packed branch, a dangling symbolic branch and an independently registered link
  const fixture = featureRepository();
  onTestFinished(fixture.dispose);
  fixture.git("branch", "ai-runner/feature/packed");
  fixture.git("pack-refs", "--all");
  fixture.git("symbolic-ref", fixture.ref, "refs/heads/nonexistent");
  const foreign = join(fixture.worktreeRoot, "foreign");
  fixture.git("worktree", "add", "-b", "foreign", foreign, fixture.head);

  // when: the adapter observes namespace and checks a stale reservation
  const git = fixture.adapter();
  expect(git.namespace()).toMatchObject({
    ambiguous: false,
    refs: expect.arrayContaining([
      fixture.ref,
      "refs/heads/ai-runner/feature/packed",
    ]),
    registered: expect.arrayContaining([
      { ref: "refs/heads/foreign", path: foreign },
    ]),
  });
  expect(() => git.assertAvailable(fixture.ref, fixture.path)).toThrow();
  expect(() =>
    git.assertAvailable("refs/heads/ai-runner/feature/PACKED", fixture.path),
  ).toThrow();
  expect(() =>
    git.assertAvailable(
      "refs/heads/ai-runner/feature/packed/child",
      fixture.path,
    ),
  ).toThrow();
  expect(() =>
    git.assertAvailable("refs/heads/ai-runner/fix/another", foreign),
  ).toThrow();

  // then: user resources remain owned by their original checkout
  expect(fixture.git("symbolic-ref", fixture.ref)).toBe(
    "refs/heads/nonexistent",
  );
  expect(fixture.gitAt(foreign, "rev-parse", "HEAD")).toBe(fixture.head);
});

it("rejects a replaced ancestor and a ref created after allocation", ({
  onTestFinished,
}) => {
  // given: a pinned baseline and free allocation
  const fixture = featureRepository();
  onTestFinished(fixture.dispose);
  const baseline = fixture.adapter().observePrimary();
  const allocation = fixture
    .adapter()
    .assertAvailable(fixture.ref, fixture.path);

  // when: the root is exchanged with a different physical directory
  const moved = join(fixture.root, "moved");
  renameSync(fixture.worktreeRoot, moved);
  mkdirSync(fixture.worktreeRoot, { mode: 0o700 });
  expect(() =>
    fixture.adapter().create(baseline, fixture.ref, fixture.path, allocation),
  ).toThrow();

  // then: restoring the root still cannot bypass a competing ref
  renameSync(fixture.worktreeRoot, join(fixture.root, "replacement"));
  renameSync(moved, fixture.worktreeRoot);
  fixture.git("branch", fixture.ref.slice("refs/heads/".length), fixture.head);
  expect(() =>
    fixture.adapter().create(baseline, fixture.ref, fixture.path, allocation),
  ).toThrow();
  expect(existsSync(fixture.path)).toBe(false);
  expect(fixture.git("rev-parse", fixture.ref)).toBe(fixture.head);
});

it.for([
  "extra",
  "ignored",
  "empty directory",
  "missing",
  "mode",
  "index",
  "alias",
  "stale ref",
  "pointer",
  "scope",
  "no changes",
  "wrong bytes",
])(
  "rejects a candidate with %s and leaves the parent ref in place",
  (problem, { onTestFinished }) => {
    // given: an owned checkout and an expected edit batch
    const fixture = featureRepository();
    onTestFinished(fixture.dispose);
    const binding = fixture.create();
    const edits = problem === "no changes" ? {} : fixture.edit();
    if (problem === "extra")
      writeFileSync(join(fixture.path, "extra"), "retain");
    if (problem === "ignored")
      writeFileSync(join(fixture.path, "extra.ignored"), "retain");
    if (problem === "empty directory") mkdirSync(join(fixture.path, "extra"));
    if (problem === "missing") unlinkSync(join(fixture.path, "shared"));
    if (problem === "mode") chmodSync(join(fixture.path, "src/file"), 0o755);
    if (problem === "index") fixture.gitAt(fixture.path, "add", "src/file");
    if (problem === "alias")
      renameSync(
        join(fixture.path, "src/added"),
        join(fixture.path, "src/ADDED"),
      );
    if (problem === "stale ref")
      fixture.gitAt(fixture.path, "commit", "--allow-empty", "-m", "Unrelated");
    if (problem === "pointer") {
      const pointer = join(fixture.path, ".git");
      renameSync(pointer, join(fixture.root, "old-pointer"));
      const link = join(fixture.gitCommonDirectory, "worktrees", "task-one");
      writeFileSync(pointer, `gitdir: ${link}\n`);
    }
    if (problem === "wrong bytes")
      writeFileSync(join(fixture.path, "src/file"), "different");
    const parent = fixture.git("rev-parse", fixture.ref);

    // when: a confirmed role returns and candidate facts are reobserved
    const scope = problem === "scope" ? ["src/file"] : featureScope;
    expect(() =>
      fixture.adapter().prepare(binding, fixture.head, edits, scope),
    ).toThrow();

    // then: preparation cannot advance the task or primary ref
    expect(fixture.git("rev-parse", fixture.ref)).toBe(parent);
    expect(fixture.git("rev-parse", "main")).toBe(fixture.head);
  },
);

it("rejects an approved edit targeting a Git-ignored path", ({
  onTestFinished,
}) => {
  // given: declared bytes matching the workspace, with one ignored addition
  const fixture = featureRepository();
  onTestFinished(fixture.dispose);
  const binding = fixture.create();
  const edits = { "src/new.ignored": "ignored\n" };
  writeFileSync(
    join(fixture.path, "src/new.ignored"),
    edits["src/new.ignored"],
  );

  // when: the candidate is prepared
  expect(() =>
    fixture.adapter().prepare(binding, fixture.head, edits, featureScope),
  ).toThrow(/ignored/u);

  // then: no commit occurred
  expect(fixture.git("rev-parse", fixture.ref)).toBe(fixture.head);
});

it("rechecks the linked files and index after intent before advancing the ref", ({
  onTestFinished,
}) => {
  // given: a candidate, exact commit intent and subsequent index tampering
  const fixture = featureRepository();
  onTestFinished(fixture.dispose);
  const binding = fixture.create();
  const edits = fixture.edit();
  const git = fixture.adapter();
  const candidate = git.prepare(binding, fixture.head, edits, featureScope);
  const intent = git.intent(binding, candidate, {
    name: "ai-runner",
    email: "local-feature@ai-runner.invalid",
    timestamp: 1_767_225_600,
    message: "Add counter behavior\n\nInclude its assertion",
  });
  fixture.gitAt(fixture.path, "add", "src/added");

  // when: commit rechecks after the durable intent boundary
  expect(() => fixture.adapter().commit(intent, edits, featureScope)).toThrow(
    /index/u,
  );

  // then: the parent and the unexpected staged entry are preserved
  expect(fixture.git("rev-parse", fixture.ref)).toBe(fixture.head);
  expect(fixture.gitAt(fixture.path, "diff", "--cached", "--name-only")).toBe(
    "src/added",
  );
});

it("reports cumulative additions and later changes relative to the original parent", async ({
  onTestFinished,
}) => {
  // given: an isolated link with new and existing files
  const fixture = featureRepository();
  onTestFinished(fixture.dispose);
  const binding = fixture.create();
  const candidate = fixture
    .adapter()
    .prepare(binding, fixture.head, fixture.edit(), featureScope);
  // when: reviewing the cumulative candidate before changing the ref
  const { featurePatch } =
    await import("../../../src/infrastructure/git/local-feature.js");
  const delta = featurePatch(fixture.session(), fixture.head, candidate.tree);
  // then: it includes additions and no empty or unrelated path
  expect(delta.changed).toEqual(["src/added", "src/file"]);
  expect(delta.patch).toBe(candidate.diff);
  expect(fixture.git("rev-parse", fixture.ref)).toBe(fixture.head);
});

it("a restart refuses replacement of an owned source directory with identical bytes", async ({
  onTestFinished,
}) => {
  // given: an independently reopened link with a durable binding
  const { cpSync } = await import("node:fs");
  const f = featureRepository();
  onTestFinished(f.dispose);
  const binding = f.create();
  const src = join(f.path, "src");
  // when: a source ancestor is replaced while the runner is stopped
  const backup = join(f.root, "previous");
  renameSync(src, backup);
  cpSync(backup, src, { recursive: true });
  // then: matching Git bytes do not establish custody
  expect(() => f.adapter().observe(binding, f.head)).toThrow();
  expect(f.git("rev-parse", f.ref)).toBe(f.head);
});
