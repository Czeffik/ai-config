import {
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, onTestFinished } from "vitest";
import {
  stageProjection,
  commitTask,
  createTaskBranch,
  inspectTaskBranch,
  projectHead,
} from "../../../src/infrastructure/config/project-workspace.js";
import { projectWorkspace } from "../../fixtures/project-workspace.js";

test("pins a dirty linked source and commits exactly one checked child without hooks", ({
  onTestFinished,
}) => {
  // given: the source is itself a linked worktree with local changes and failing hooks
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target, git, gitAt } = fixture;
  writeFileSync(join(target.repo, "src/file.txt"), "dirty source\n");
  writeFileSync(join(target.repo, "untracked"), "private source\n");
  for (const hook of ["pre-commit", "post-checkout"])
    writeFileSync(
      join(fixture.original, ".git/hooks", hook),
      "#!/bin/sh\nexit 99\n",
      { mode: 0o755 },
    );

  // when: the adapter creates the task branch at committed HEAD and stages measured text
  expect(projectHead(target.repo)).toBe(target.base);
  expect(() => projectHead(join(target.repo, "src"))).toThrow();
  createTaskBranch(target);
  const { tree } = inspectTaskBranch(target);
  const texts = [
    { path: "src/file.txt", content: "four two\n" },
    { path: "src/deep/new.txt", content: "created\n" },
  ];
  const candidate = stageProjection(
    target,
    tree,
    texts.map((file) => file.path),
    texts,
  );

  // then: only the owned task worktree contains the exact expected edits
  expect(candidate.paths).toEqual(["src/deep/new.txt", "src/file.txt"]);
  expect(candidate.diff).toContain("+four two");
  expect(candidate.diff).toBe(
    gitAt(
      target.cwd,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--no-renames",
      "--binary",
      "--full-index",
      target.head,
      candidate.tree,
      "--",
    ),
  );
  expect(gitAt(target.cwd, "show", candidate.tree + ":src/deep/new.txt")).toBe(
    "created\n",
  );
  expect(gitAt(target.cwd, "status", "--short")).toBe(
    "A  src/deep/new.txt\nM  src/file.txt\n",
  );
  expect(readFileSync(join(target.repo, "src/file.txt"), "utf8")).toBe(
    "dirty source\n",
  );

  // when: only the exact frozen tree is authorized for commit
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

function measuredPair(fixture = projectWorkspace()) {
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

test("refuses the complete measured batch on stale, duplicate, unsupported or unapproved changes", () => {
  // given: an owned clean tree and a valid first file change
  const { target, gitAt, tree, texts, scope } = measuredPair();
  const valid = texts[0]!;

  // when: a subsequent entry is invalid or the snapshot is stale
  // then: no partial changes reach the worktree or index
  for (const denied of [
    { ...valid, content: "duplicate\n" },
    { path: "src/new/test.txt", content: "invalid\0text" },
    { path: "src/repeated.txt", content: "one one\n" },
    { path: "src/unapproved.txt", content: "three" },
  ]) {
    expect(() =>
      stageProjection(
        target,
        tree,
        [...scope, "src/repeated.txt"],
        [valid, denied],
      ),
    ).toThrow();
  }
  expect(() => stageProjection(target, "0".repeat(40), scope, texts)).toThrow();
  expect(() => stageProjection(target, tree, scope, [])).toThrow();
  expect(gitAt(target.cwd, "status", "--short")).toBe("");
  expect(readFileSync(join(target.cwd, valid.path), "utf8")).toBe("one two\n");
});

test("protects repository metadata, ignored destinations and case-colliding paths", () => {
  // given: an owned clean tree with a protected recipe and a tracked path
  const { target, gitAt, tree } = measuredPair();

  // when: a proposal supplies unsafe destinations as though they were approved
  // then: the measured batch is rejected without creating or changing files
  for (const path of [
    ".Git",
    "../escaped",
    ".ai-runner.json",
    "src/hidden.ignored",
    "SRC/file.txt",
  ]) {
    expect(() =>
      stageProjection(target, tree, [path], [{ path, content: "x" }]),
    ).toThrow();
  }
  expect(gitAt(target.cwd, "status", "--short", "--ignored")).toBe("");
});

test("rejects ignored worktree content both before and after ref advancement", () => {
  // given: a valid staged tree and an ignored filesystem entry invisible to Git status
  const { target, gitAt, tree, texts, scope } = measuredPair();
  const candidate = stageProjection(target, tree, scope, texts);
  const ignored = join(target.cwd, "artifact.ignored");
  writeFileSync(ignored, "unexpected output\n");
  expect(gitAt(target.cwd, "status", "--short")).not.toContain(
    "artifact.ignored",
  );

  // when: the runner inspects or attempts to advance with unexpected content
  // then: both operations reject and the original parent stays in place
  expect(() => inspectTaskBranch(target)).toThrow();
  expect(() =>
    commitTask(target, candidate.tree, "Invalid workspace"),
  ).toThrow();
  expect(gitAt(target.cwd, "rev-parse", "HEAD").trim()).toBe(target.head);

  // when: the clean tree advances and unexpected content appears at the resulting HEAD
  rmSync(ignored);
  const head = commitTask(target, candidate.tree, "Advance verified tree");
  mkdirSync(ignored);

  // then: the post-advance inspection also rejects an otherwise invisible empty directory
  expect(gitAt(target.cwd, "status", "--short", "--ignored")).toBe("");
  expect(() => inspectTaskBranch({ ...target, head })).toThrow();
});

test("rejects ignored symlink ancestors and hardlinked files in the staged worktree", () => {
  // given: Git ignores both aliases but neither is part of the frozen inventory
  const { target, gitAt, tree, texts, scope } = measuredPair();
  const file = join(target.cwd, "src/file.txt");
  const alias = join(target.cwd, "alias.ignored");
  const link = join(target.cwd, "link.ignored");

  // when: staging or inspection sees either alias
  // then: the adapter refuses the entire attempt before touching the index
  for (const [path, create] of [
    [alias, () => linkSync(file, alias)],
    [link, () => symlinkSync(target.repo, link)],
  ] as const) {
    create();
    expect(() => inspectTaskBranch(target)).toThrow();
    expect(() => stageProjection(target, tree, scope, texts)).toThrow();
    rmSync(path);
  }
  expect(gitAt(target.cwd, "status", "--short", "--ignored")).toBe("");
  expect(readFileSync(file, "utf8")).toBe("one two\n");
});

test("rejects unstaged worktree drift without advancing the task branch", () => {
  // given: a measured candidate has already been staged
  const { target, gitAt, tree, texts, scope } = measuredPair();
  const candidate = stageProjection(target, tree, scope, texts);

  // when: working bytes change without a new frozen tree
  writeFileSync(join(target.cwd, "src/file.txt"), "unexpected\n");

  // then: neither inspection nor commit accepts those bytes
  expect(() => inspectTaskBranch(target)).toThrow();
  expect(() =>
    commitTask(target, candidate.tree, "Drifted workspace"),
  ).toThrow();
  expect(gitAt(target.cwd, "rev-parse", "HEAD").trim()).toBe(target.head);
});

test("refuses new ignore rules before touching the index", () => {
  // given: two measured files for the step
  const { target, gitAt, tree, texts, scope } = measuredPair();

  // when: a worker attempts to hide a newly written file
  // then: no partial changes reach the worktree
  expect(() =>
    stageProjection(
      target,
      tree,
      [...scope, ".gitignore"],
      [...texts, { path: ".gitignore", content: "src/new\n" }],
    ),
  ).toThrow();
  expect(gitAt(target.cwd, "status", "--short", "--ignored")).toBe("");
  expect(readFileSync(join(target.cwd, ".gitignore"), "utf8")).toBe(
    "node_modules/\n*.ignored\n",
  );
});

test("stages the exact measured texts before a correction", () => {
  // given: two measured files for the step
  const { target, gitAt, tree, texts, scope } = measuredPair();

  // when: the runner freezes the measured snapshot and then a correction
  const candidate = stageProjection(target, tree, scope, texts);
  const corrected = stageProjection(target, candidate.tree, scope, [
    { path: "src/file.txt", content: "final\n" },
  ]);

  // then: the correction starts from the frozen files on the same parent
  expect(gitAt(target.cwd, "show", corrected.tree + ":src/new/test.txt")).toBe(
    "works\n",
  );
  expect(gitAt(target.cwd, "show", corrected.tree + ":src/file.txt")).toBe(
    "final\n",
  );
  expect(gitAt(target.cwd, "rev-parse", "HEAD").trim()).toBe(target.head);
});

test("stages text in empty files and preserves executable mode through an empty correction baseline", () => {
  // given: an owned worktree with a committed empty executable
  const path = "src/empty.sh";
  const { target, gitAt, tree } = measuredPair(
    projectWorkspace({ [path]: { content: "", mode: 0o755 } }),
  );
  const scope = [path, "src/file.txt"];

  // when: measured edits fill the executable and empty another tracked file
  const candidate = stageProjection(target, tree, scope, [
    { path, content: "#!/bin/sh\nexit 0\n" },
    { path: "src/file.txt", content: "" },
  ]);

  // then: Git has the exact bytes, requested paths and the original executable mode
  expect(candidate.paths).toEqual(scope);
  expect(gitAt(target.cwd, "show", `${candidate.tree}:${path}`)).toBe(
    "#!/bin/sh\nexit 0\n",
  );
  expect(gitAt(target.cwd, "show", `${candidate.tree}:src/file.txt`)).toBe("");
  expect(gitAt(target.cwd, "ls-tree", candidate.tree, "--", path)).toMatch(
    /^100755 blob /u,
  );

  // when: a correction fills the previously emptied file and empties the executable
  const corrected = stageProjection(target, candidate.tree, scope, [
    { path: "src/file.txt", content: "corrected\n" },
    { path, content: "" },
  ]);

  // then: the correction uses the staged baseline and keeps the executable tracked
  expect(gitAt(target.cwd, "show", `${corrected.tree}:src/file.txt`)).toBe(
    "corrected\n",
  );
  expect(gitAt(target.cwd, "show", `${corrected.tree}:${path}`)).toBe("");
  expect(gitAt(target.cwd, "ls-tree", corrected.tree, "--", path)).toMatch(
    /^100755 blob /u,
  );
  expect(gitAt(target.cwd, "rev-parse", "HEAD").trim()).toBe(target.head);
});

test("rejects an unchanged empty file or binary source before any edit is written", () => {
  // given: a valid measured edit along with a committed empty file and binary file
  const empty = "src/empty.txt";
  const binary = "src/binary.dat";
  const { target, gitAt, tree, texts } = measuredPair(
    projectWorkspace({
      [empty]: { content: "" },
      [binary]: { content: "a\0b" },
    }),
  );
  const valid = texts[0]!;

  // when: a batch includes the unchanged file or attempts to replace the binary
  // then: the entire batch leaves the worktree and index as they were
  for (const denied of [
    { path: empty, content: "" },
    { path: binary, content: "text\n" },
  ]) {
    expect(() =>
      stageProjection(target, tree, [valid.path, denied.path], [valid, denied]),
    ).toThrow("Unsupported projected change.");
  }
  expect(gitAt(target.cwd, "status", "--short")).toBe("");
  expect(inspectTaskBranch(target).tree).toBe(tree);
});
