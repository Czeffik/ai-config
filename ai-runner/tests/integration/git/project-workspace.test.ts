import { linkSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi, onTestFinished } from "vitest";
import {
  applyTaskEdits,
  stageProjection,
  commitTask,
  createTaskBranch,
  inspectTaskBranch,
  projectHead,
  runTaskCheck,
} from "../../../src/infrastructure/config/project-workspace.js";
import { projectWorkspace } from "../../fixtures/project-workspace.js";

test("pins a dirty linked source and commits exactly one checked child without hooks", ({
  onTestFinished,
}) => {
  // given: the source is itself a linked worktree with local changes and a failing hook
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target, git, gitAt } = fixture;
  writeFileSync(join(target.repo, "src/file.txt"), "dirty source\n");
  writeFileSync(join(target.repo, "untracked"), "private source\n");
  writeFileSync(
    join(fixture.original, ".git/hooks/pre-commit"),
    "#!/bin/sh\nexit 99\n",
    { mode: 0o755 },
  );
  writeFileSync(
    join(fixture.original, ".git/hooks/post-checkout"),
    "#!/bin/sh\nexit 99\n",
    { mode: 0o755 },
  );

  // when: the adapter creates the task branch at committed HEAD and applies ordered edits
  expect(projectHead(target.repo)).toBe(target.base);
  expect(() => projectHead(join(target.repo, "src"))).toThrow();
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);
  const candidate = applyTaskEdits(
    target,
    tree,
    ["src/file.txt", "src/deep/new.txt"],
    [
      { path: "src/file.txt", before: "one", after: "three" },
      { path: "src/file.txt", before: "three two", after: "four two" },
      { path: "src/deep/new.txt", before: "", after: "created\n" },
    ],
  );

  // then: only the owned task worktree contains the exact expected edits
  expect(candidate).toMatchObject({
    diff: expect.stringContaining("+four two"),
    paths: ["src/deep/new.txt", "src/file.txt"],
  });
  if ("refused" in candidate) throw new Error(candidate.refused);
  expect(gitAt(target.cwd, "show", ":src/deep/new.txt")).toBe("created\n");
  expect(gitAt(target.cwd, "status", "--short")).toBe(
    "A  src/deep/new.txt\nM  src/file.txt\n",
  );
  expect(readFileSync(join(target.repo, "src/file.txt"), "utf8")).toBe(
    "dirty source\n",
  );

  // when: a host check generates ignored dependency files and the approved tree is committed
  const result = runTaskCheck(
    target,
    candidate.tree,
    [
      process.execPath,
      "-e",
      "require('node:fs').mkdirSync('node_modules'); require('node:fs').writeFileSync('node_modules/generated','x'); console.log(process.argv[1])",
      "$HOME; echo expanded",
    ],
    2,
  );
  expect(result).toMatchObject({
    passed: true,
    output: "$HOME; echo expanded",
  });
  expect(() => commitTask(target, tree, "wrong tree")).toThrow();
  const head = commitTask(
    target,
    candidate.tree,
    "Apply checked project edits",
  );

  // then: the independent Git observation proves one clean child with that tree
  expect(gitAt(target.cwd, "rev-list", "--parents", "-1", "HEAD").trim()).toBe(
    `${head} ${target.base}`,
  );
  expect(gitAt(target.cwd, "rev-parse", "HEAD^{tree}").trim()).toBe(
    candidate.tree,
  );
  expect(inspectTaskBranch({ ...target, head })).toEqual({
    tree: candidate.tree,
    diff: "",
    paths: [],
  });
  expect(() => commitTask(target, candidate.tree, "duplicate")).toThrow();
  expect(git("rev-parse", "main").trim()).toBe(target.base);
  expect(gitAt(target.repo, "status", "--short")).toBe(
    " M src/file.txt\n?? untracked\n",
  );
});

test("refuses a complete batch before writes when any edit is ambiguous or outside scope", ({
  onTestFinished,
}) => {
  // given: an owned clean candidate with one unique and one repeated match
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target, gitAt } = fixture;
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);
  const valid = { path: "src/file.txt", before: "one", after: "three" };

  // when: the first proposal is valid but a later edit is ambiguous, absent or unapproved
  for (const denied of [
    { path: "src/repeated.txt", before: "one", after: "three" },
    { path: "src/repeated.txt", before: "missing", after: "three" },
    { path: "src/repeated.txt", before: "", after: "replacement\n" },
    { path: "src/unapproved.txt", before: "", after: "three" },
  ]) {
    expect(
      applyTaskEdits(
        target,
        tree,
        [valid.path, "src/repeated.txt"],
        [valid, denied],
      ),
    ).toHaveProperty("refused");
  }
  expect(
    applyTaskEdits(target, "0".repeat(40), [valid.path], [valid]),
  ).toHaveProperty("refused");
  expect(applyTaskEdits(target, tree, [valid.path], [])).toHaveProperty(
    "refused",
  );

  // then: the exact original candidate and its working file remain untouched
  expect(gitAt(target.cwd, "status", "--short")).toBe("");
  expect(readFileSync(join(target.cwd, valid.path), "utf8")).toBe("one two\n");
});

test("protects repository metadata, ignored paths, symlink ancestors and hardlinked files", ({
  onTestFinished,
}) => {
  // given: the clean task checkout also contains ignored filesystem aliases
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target, gitAt } = fixture;
  createTaskBranch(target);
  const file = join(target.cwd, "src/file.txt");
  linkSync(file, join(target.cwd, "alias.ignored"));
  symlinkSync(target.repo, join(target.cwd, "link.ignored"));
  const { tree } = inspectTaskBranch(target);

  // when: a proposal supplies unsafe paths as though they were approved
  for (const path of [
    ".Git",
    "../escaped",
    "src/hidden.ignored",
    "link.ignored/src/file.txt",
    "SRC/file.txt",
  ]) {
    expect(
      applyTaskEdits(target, tree, [path], [{ path, before: "", after: "x" }]),
    ).toHaveProperty("refused");
  }
  expect(
    applyTaskEdits(
      target,
      tree,
      ["src/file.txt"],
      [{ path: "src/file.txt", before: "one", after: "three" }],
    ),
  ).toHaveProperty("refused");

  // then: neither the worktree index nor the linked file has been modified
  expect(gitAt(target.cwd, "status", "--short")).toBe("");
  expect(readFileSync(file, "utf8")).toBe("one two\n");
});

test("returns a clean nonzero check but rejects workspace drift and interrupted checks", ({
  onTestFinished,
}) => {
  // given: an owned branch pinned to its initial tree
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target } = fixture;
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);

  // when: an approved check exits cleanly with a failing result
  const failed = runTaskCheck(
    target,
    tree,
    [process.execPath, "-e", "console.error('failure'); process.exitCode = 4"],
    2,
  );

  // then: failure is known and its diagnostic is available
  expect(failed).toMatchObject({ passed: false, output: "failure" });

  // when: another check times out or modifies the verified candidate
  expect(() =>
    runTaskCheck(
      target,
      tree,
      [process.execPath, "-e", "setInterval(() => {}, 500)"],
      0.1,
    ),
  ).toThrow(/timed out/);
  expect(() =>
    runTaskCheck(
      target,
      tree,
      [
        process.execPath,
        "-e",
        "require('node:fs').writeFileSync('new-file','unexpected')",
      ],
      2,
    ),
  ).toThrow();

  // then: a nonignored change also bars later inspection and commit
  expect(() => inspectTaskBranch(target)).toThrow();
  expect(() => commitTask(target, tree, "drifted")).toThrow();
});

test("preflights new ignore rules before writing any file in the edit batch", ({
  onTestFinished,
}) => {
  // given: an approved ignore rule and a proposed new file in the same batch
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target, gitAt } = fixture;
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);
  const edits = [
    {
      path: ".gitignore",
      before: "*.ignored\n",
      after: "*.ignored\nsrc/future.txt\n",
    },
    { path: "src/future.txt", before: "", after: "new\n" },
  ];

  // when: the new ignore rule would ignore the other approved edit
  const result = applyTaskEdits(
    target,
    tree,
    [".gitignore", "src/future.txt"],
    edits,
  );

  // then: the safely refused batch has left the candidate unaltered
  expect(result).toHaveProperty("refused");
  expect(gitAt(target.cwd, "status", "--short", "--ignored")).toBe("");
  expect(readFileSync(join(target.cwd, ".gitignore"), "utf8")).toBe(
    "node_modules/\n*.ignored\n",
  );
});

test("uses a bounded check environment with working npm and retained diagnostics", ({
  onTestFinished,
}) => {
  // given: inherited credential and Git overrides that do not belong to the check
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("HOME", join(fixture.root, "home"));
  vi.stubEnv("OPENAI_API_KEY", "synthetic-credential");
  vi.stubEnv("GIT_DIR", join(fixture.root, "foreign-git-directory"));
  const { target } = fixture;
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);

  // when: npm and a verbose check run in the controlled environment
  const npm = runTaskCheck(target, tree, ["npm", "--version"], 3);
  const result = runTaskCheck(
    target,
    tree,
    [
      process.execPath,
      "-e",
      "console.log('start'); console.log('x'.repeat(90_000)); console.error('end'); process.exitCode = Number(!!(process.env.OPENAI_API_KEY || process.env.GIT_DIR));",
    ],
    2,
  );

  // then: argv commands and npm configuration work, and both output boundaries are retained
  expect(npm).toMatchObject({ passed: true, output: /^\d+\.\d+\.\d+$/u });
  expect(result.passed).toBe(true);
  expect(result.output).toMatch(/^start\n/u);
  expect(result.output).toMatch(/\[project check output truncated\]/u);
  expect(result.output).toMatch(/\nend$/u);
  expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(64 * 1024);
});

test("leaves an unresolved result when a check exits while its subprocess is running", ({
  onTestFinished,
}) => {
  // given: a host command that exits without waiting for its own subprocess
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target } = fixture;
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);
  const command =
    "require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 500)'], { stdio: 'ignore' }).unref()";

  // when: the command exits and leaves a process in its process group
  // then: the adapter stops the group but cannot establish a normal check outcome
  expect(() =>
    runTaskCheck(target, tree, [process.execPath, "-e", command], 2),
  ).toThrow(/could not be observed to stop/u);
});

function measuredPair() {
  // given: a measured pair of implementation and test files
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target, gitAt } = fixture;
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);
  const texts = [
    { path: "src/file.txt", content: "corrected\n" },
    { path: "src/new/test.txt", content: "works\n" },
  ];
  const scope = texts.map((file) => file.path);
  return { target, gitAt, tree, texts, scope };
}

test("refuses new ignore rules before touching the index", () => {
  // given: two measured files for the step
  const { target, gitAt, tree, texts, scope } = measuredPair();
  // when: a worker attempts to hide a newly written file or stage against a different tree
  // then: no partial changes reach the worktree
  expect(() =>
    stageProjection(
      target,
      tree,
      [...scope, ".gitignore"],
      [...texts, { path: ".gitignore", content: "src/new\n" }],
    ),
  ).toThrow();
  expect(() =>
    stageProjection(target, tree, scope, [
      ...texts,
      { path: "unplanned", content: "x" },
    ]),
  ).toThrow();
  expect(() => stageProjection(target, "1".repeat(40), scope, texts)).toThrow();
  expect(gitAt(target.cwd, "status", "--short", "--ignored")).toBe("");
});
test(
  "stages the exact measured texts before a correction",
  { timeout: 10000 },
  () => {
    // given: two measured files for the step
    const { target, gitAt, tree, texts, scope } = measuredPair();
    // when: the runner freezes the measured snapshot and then a correction
    const candidate = stageProjection(target, tree, scope, texts);
    const corrected = stageProjection(target, candidate.tree, scope, [
      { path: "src/file.txt", content: "final\n" },
    ]);
    // then: the correction starts from the frozen files on the same parent
    expect(
      gitAt(target.cwd, "show", corrected.tree + ":src/new/test.txt"),
    ).toBe("works\n");
    expect(gitAt(target.cwd, "show", corrected.tree + ":src/file.txt")).toBe(
      "final\n",
    );
    expect(gitAt(target.cwd, "rev-parse", "HEAD").trim()).toBe(target.head);
  },
);
