import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, type TestContext } from "vitest";
import { localWorkspace } from "../../../src/infrastructure/config/local-workspace.js";
import { systemGit } from "../../../src/infrastructure/config/system-git.js";
import { createWorkspace } from "../../fixtures/workspace.js";

const image = `sha256:${"a".repeat(64)}`;
const source = "class Counter { int value() { return 1; } }\n";
const update = "class Counter { int value() { return 2; } }\n";
const example =
  "class CounterTest { public static void main(String[] args) {} }\n";

function javaRepository(context: TestContext) {
  const workspace = createWorkspace("runner-local-workspace-", (root) => {
    const repo = join(root, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "test"));
    const git = (...args: string[]) =>
      execFileSync(systemGit(), args, {
        cwd: repo,
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          HOME: root,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
        timeout: 2_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    const write = (path: string, value: string | Buffer) =>
      writeFileSync(join(repo, path), value);
    git("init", "--initial-branch=main");
    git("config", "user.name", "Local Workspace Fixture");
    git("config", "user.email", "fixture@example.test");
    write("src/Counter.java", source);
    write("test/CounterTest.java", example);
    write("README.md", "Counter demonstration\n");
    write(".gitignore", "src/Ignored.java\n");
    git("add", ".");
    git("commit", "-m", "Fixture baseline");
    return { repo, git, write };
  });
  context.onTestFinished(workspace.dispose);
  return workspace;
}

test("reads supported context and reports modified and added files in a real Git diff", (context) => {
  // Given a clean primary checkout and its exact original Git index
  const { repo, git } = javaRepository(context);
  const index = readFileSync(join(repo, ".git/index"));
  const head = git("rev-parse", "HEAD");
  const workspace = localWorkspace(repo, image);
  expect(workspace.read()).toEqual({
    "README.md": "Counter demonstration\n",
    "src/Counter.java": source,
    "test/CounterTest.java": example,
  });

  // When the runner changes a source file and creates another Java file
  workspace.apply([
    { path: "src/Counter.java", content: update },
    { path: "src/Reset.java", content: "class Reset {}\n" },
  ]);

  // Then the real worktree and patch include both files and the index keeps its original bytes
  expect(workspace.changed()).toEqual(["src/Counter.java", "src/Reset.java"]);
  expect(workspace.read()["src/Counter.java"]).toBe(update);
  const diff = workspace.diff();
  expect(diff).toContain("diff --git a/src/Counter.java b/src/Counter.java");
  expect(diff).toContain(`+${update.trimEnd()}`);
  expect(diff).toContain("diff --git a/src/Reset.java b/src/Reset.java");
  expect(diff).toContain("--- /dev/null\n+++ b/src/Reset.java\n");
  expect(diff).toContain("+class Reset {}\n");
  expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
  expect(git("diff", "--cached")).toBe("");
  expect(git("rev-parse", "HEAD")).toBe(head);

  // When a subsequent assignment restores the baseline source
  workspace.apply([{ path: "src/Counter.java", content: source }]);

  // Then the retained change and patch describe the addition only
  expect(workspace.changed()).toEqual(["src/Reset.java"]);
  expect(workspace.diff()).not.toContain("Counter.java");
});

test.for([
  ["README.md", "scope"],
  ["src/../Escaped.java", "scope"],
  ["src/nested/Nested.java", "scope"],
  ["src/Éxample.java", "scope"],
  ["src/counter.java", "case"],
  ["src/Ignored.java", "ignored"],
] as const)(
  "rejects %s before writing any file in the assignment",
  ([path, reason], context) => {
    // Given a clean working tree
    const { repo, git } = javaRepository(context);
    const workspace = localWorkspace(repo, image);

    // When a batch includes a permitted edit and an unauthorized path
    const apply = () =>
      workspace.apply([
        { path: "src/Counter.java", content: update },
        { path, content: "class Example {}\n" },
      ]);

    // Then validation refuses the batch before changing the worktree
    expect(apply).toThrow(new RegExp(reason, "i"));
    expect(readFileSync(join(repo, "src/Counter.java"), "utf8")).toBe(source);
    expect(git("status", "--porcelain", "--ignored")).toBe("");
  },
);

test.for(["untracked", "ignored", "unstaged", "staged"])(
  "requires a clean starting checkout with no %s files",
  (kind, context) => {
    // Given a checkout with external changes
    const { repo, git, write } = javaRepository(context);
    if (kind === "untracked") write("Other.java", source);
    if (kind === "ignored") write("src/Ignored.java", source);
    if (kind === "unstaged" || kind === "staged")
      write("src/Counter.java", update);
    if (kind === "staged") git("add", "src/Counter.java");

    // When the runner opens the checkout
    const open = () => localWorkspace(repo, image);

    // Then no working copy can be opened until the checkout is clean
    expect(open).toThrow(/clean/i);
  },
);

test("rejects external index, content and branch drift between operations", async (context) => {
  // Given a pinned checkout and a model that can return later
  const { repo, git, write } = javaRepository(context);
  const workspace = localWorkspace(repo, image);
  workspace.apply([{ path: "src/Counter.java", content: update }]);
  await Promise.resolve();

  // When a separate writer replaces an already changed file
  write("src/Counter.java", "class Counter { int value() { return 7; } }\n");

  // Then it cannot be reviewed or overwritten using the earlier snapshot
  expect(() => workspace.diff()).toThrow(/changed/i);
  expect(() =>
    workspace.apply([{ path: "src/Counter.java", content: source }]),
  ).toThrow(/changed/i);

  // When the original candidate returns with a staged change or another branch at the same commit
  write("src/Counter.java", update);
  git("add", "src/Counter.java");
  expect(() => workspace.changed()).toThrow(/changed/i);
  git("reset", "--quiet", "HEAD", "--", "src/Counter.java");
  git("switch", "-c", "other");

  // Then the pinned checkout rejects the new branch as well
  expect(() => workspace.read()).toThrow(/changed/i);
});

test("refuses symlink replacement of a source directory before writing", (context) => {
  // Given a workspace whose source directory is subsequently replaced by a symlink
  const { repo, root } = javaRepository(context);
  const workspace = localWorkspace(repo, image);
  const external = join(root, "outside");
  renameSync(join(repo, "src"), external);
  symlinkSync(external, join(repo, "src"));

  // When the runner tries to apply a scoped edit
  const apply = () =>
    workspace.apply([{ path: "src/Counter.java", content: update }]);

  // Then the referenced directory keeps its original file
  expect(apply).toThrow();
  expect(readFileSync(join(external, "Counter.java"), "utf8")).toBe(source);
});

test("also refuses tracked file symlinks, oversized files and invalid UTF-8", (context) => {
  // Given a clean checkout containing invalid model context bytes
  const { repo, git, write } = javaRepository(context);
  write("src/Invalid.java", Buffer.from([0xc3, 0x28]));
  git("add", ".");
  git("commit", "-m", "Invalid encoding");

  // When a fresh checkout is opened for each unsupported file form
  // Then the adapter rejects the file before returning model context
  expect(() => localWorkspace(repo, image)).toThrow(/UTF-8/i);
  write("src/Invalid.java", "a".repeat(256 * 1024));
  git("add", ".");
  git("commit", "-m", "Excessive size");
  expect(() => localWorkspace(repo, image)).toThrow(/limit/i);
  git("rm", "src/Invalid.java");
  symlinkSync("/dev/null", join(repo, "src/Invalid.java"));
  git("add", ".");
  git("commit", "-m", "Tracked symlink");
  expect(() => localWorkspace(repo, image)).toThrow(/regular/i);
});

const jdk = process.env.AI_RUNNER_LOCAL_JDK;
test.runIf(jdk)(
  "runs Java assertions against a copy, preserving a failed result",
  (context) => {
    // given: an existing assertion and an approved local JDK image
    const { repo, write, git } = javaRepository(context);
    write(
      "test/CounterTest.java",
      example.replace(
        "args) {}",
        "args) { assert new Counter().value() == 1; }",
      ),
    );
    git("commit", "-am", "Assert counter value");
    const workspace = localWorkspace(repo, jdk!);
    // when: exercising the clean baseline
    const baseline = workspace.check();
    // then: the existing test runs and leaves the checkout clean
    expect(baseline).toEqual({ passed: true, output: "Running CounterTest" });
    expect(git("status", "--porcelain", "--ignored")).toBe("");
    // when: testing a change that violates the assertion
    workspace.apply([{ path: "src/Counter.java", content: update }]);
    const candidate = workspace.check();
    // then: the real failing assertion is visible and only the source changed
    expect(candidate.passed).toBe(false);
    expect(candidate.output).toContain("AssertionError");
    expect(git("status", "--porcelain", "--ignored")).toBe(
      " M src/Counter.java\n",
    );
  },
);
