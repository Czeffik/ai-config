import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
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
const walletFixture = new URL(
  "../../../../tests/evals/cases/projects/java/project/",
  import.meta.url,
);
const wallet = "src/main/java/desk/domain/Wallet.java";
const main = "src/main/java/desk/Main.java";
const publicChecks = "src/test/java/PublicChecks.java";
const submission = "src/test/java/SubmissionTests.java";

function javaRepository(
  context: TestContext,
  layout: "flat" | "nested" = "flat",
) {
  const workspace = createWorkspace("runner-local-workspace-", (root) => {
    const repo = join(root, "repo");
    if (layout === "nested") cpSync(walletFixture, repo, { recursive: true });
    else {
      mkdirSync(join(repo, "src"), { recursive: true });
      mkdirSync(join(repo, "test"));
    }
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
    if (layout === "flat") {
      write("src/Counter.java", source);
      write("test/CounterTest.java", example);
      write("README.md", "Counter demonstration\n");
      write(".gitignore", "src/Ignored.java\n");
    }
    git("add", ".");
    git("commit", "-m", "Fixture baseline");
    return { repo, git, write };
  });
  context.onTestFinished(workspace.dispose);
  return workspace;
}

test("reads and edits the Wallet layout without staging changes", (context) => {
  // Given the fixture's tracked packages, instructions and public checks
  const { repo, git } = javaRepository(context, "nested");
  const index = readFileSync(join(repo, ".git/index"));
  const workspace = localWorkspace(repo, image);
  expect(workspace.read()).toMatchObject({
    "TASK.md": expect.stringContaining("Charge and refund prepaid purchases"),
    [main]: expect.stringContaining("class Main"),
    [publicChecks]: expect.stringContaining("class PublicChecks"),
  });

  // When the runner edits the README and existing entry point and adds Java in allowed packages
  workspace.apply([
    { path: "README.md", content: "Wallet operator instructions\n" },
    { path: main, content: `${workspace.read()[main]}\n` },
    {
      path: "src/main/java/desk/domain/Payment.java",
      content: "package desk.domain; record Payment(int cents) {}\n",
    },
    { path: submission, content: "class SubmissionTests {}\n" },
  ]);

  // Then every edit is in the reviewed patch and the index keeps its original bytes
  expect(workspace.changed()).toEqual([
    "README.md",
    main,
    "src/main/java/desk/domain/Payment.java",
    submission,
  ]);
  expect(workspace.diff()).toContain(`--- /dev/null\n+++ b/${submission}\n`);
  expect(git("diff", "--cached")).toBe("");
  expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
});

test.for([
  "TASK.md",
  publicChecks,
  "src/test/java/publicchecks.java",
  "src/test/java/../Escaped.java",
  "src/main/java/desk/domain/Bad-Name.java",
  "src/main/java/desk/domain/NewPackage/Payment.java",
  "src/main/java/desk/ExtraComposition.java",
  "src/main/java/desk/Domain/Payment.java",
  "test/CounterTest.java",
])("rejects a Wallet batch targeting %s before writing", (path, context) => {
  // Given an empty directory outside the tracked packages
  const { repo, git } = javaRepository(context, "nested");
  mkdirSync(join(repo, "src/main/java/desk/domain/NewPackage"));
  const workspace = localWorkspace(repo, image);
  const original = workspace.read()[wallet];

  // When the batch includes an unauthorized path alongside a valid Java edit
  expect(() =>
    workspace.apply([
      { path: wallet, content: "// Wallet update\n" },
      { path, content: "// Unauthorized edit\n" },
    ]),
  ).toThrow(/scope/i);

  // Then Git stays clean and the first edit was never applied
  expect(workspace.read()[wallet]).toBe(original);
  expect(git("status", "--porcelain", "--ignored")).toBe("");
});

test.for([
  ["src/main", "directory"],
  ["src/main/java/desk/domain", "directory"],
  ["src/main/java/desk/domain", "symlink"],
] as const)(
  "rejects replacing the tracked ancestor %s with a %s even with identical contents",
  ([path, replacement], context) => {
    // Given a pinned Wallet checkout and a replacement containing the same bytes
    const { repo, root } = javaRepository(context, "nested");
    const workspace = localWorkspace(repo, image);
    const original = workspace.read()[wallet];
    const moved = join(root, "moved");
    renameSync(join(repo, path), moved);
    if (replacement === "directory")
      cpSync(moved, join(repo, path), { recursive: true });
    else symlinkSync(moved, join(repo, path));

    // When the runner writes a new file within the replaced ancestor
    const payment = "src/main/java/desk/domain/Payment.java";
    expect(() =>
      workspace.apply([{ path: payment, content: "// New payment state\n" }]),
    ).toThrow();

    // Then no file was created under the replacement
    expect(existsSync(join(repo, payment))).toBe(false);
    expect(readFileSync(join(repo, wallet), "utf8")).toBe(original);
  },
);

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

test("keeps the flat Java layout when tracked notes use a nested path", (context) => {
  // Given a flat Java project with only documentation in the nested tree
  const { repo, git, write } = javaRepository(context);
  mkdirSync(join(repo, "src/main/java"), { recursive: true });
  write("src/main/java/notes.md", "Project notes\n");
  git("add", "src/main/java/notes.md");
  git("commit", "-m", "Describe the project");

  // When the runner opens and edits the flat layout
  const workspace = localWorkspace(repo, image);
  expect(workspace.read()).toEqual({
    "README.md": "Counter demonstration\n",
    "src/Counter.java": source,
    "test/CounterTest.java": example,
  });
  workspace.apply([{ path: "src/Counter.java", content: update }]);

  // Then the notes stay outside the workspace snapshot and edit scope
  expect(workspace.changed()).toEqual(["src/Counter.java"]);
  expect(git("status", "--porcelain")).toBe(" M src/Counter.java\n");
});

test("rejects a checkout mixing flat and nested Java sources", (context) => {
  // Given Wallet and an additional tracked flat Java class
  const { repo, git, write } = javaRepository(context, "nested");
  write("src/Counter.java", source);
  git("add", "src/Counter.java");
  git("commit", "-m", "Add a flat Java source");

  // When the runner opens the checkout
  // Then it rejects the mixed layouts before offering any context
  expect(() => localWorkspace(repo, image)).toThrow(/src\/main\/java/i);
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
// Each opt-in runs real containers with separate compilation or repeated checks.
const javaTimeout = { timeout: 10_000 };
test.runIf(jdk)(
  "fails a Wallet candidate that omits its SubmissionTests source",
  javaTimeout,
  (context) => {
    // Given a Wallet candidate without the required test main
    const { repo } = javaRepository(context, "nested");
    const workspace = localWorkspace(repo, jdk!);
    workspace.apply([
      { path: "README.md", content: "Wallet operator instructions\n" },
    ]);

    // When the candidate is checked, public coverage runs
    const result = workspace.check();

    // Then passing public checks do not satisfy the submission requirement
    expect(result.passed).toBe(false);
    expect(result.output).toContain("CHECKS 2 2");
    expect(result.output).toContain(`Missing ${submission}`);
  },
);

test.runIf(jdk)(
  "runs only the public checks against the clean Wallet baseline",
  javaTimeout,
  (context) => {
    // Given the original Wallet project with no submitted tests
    const { repo, git } = javaRepository(context, "nested");
    const workspace = localWorkspace(repo, jdk!);

    // When the runner checks the baseline
    const result = workspace.check();

    // Then the public probes pass and the checkout remains clean
    expect(result.passed).toBe(true);
    expect(result.output).toContain("CHECKS 2 2");
    expect(result.output).not.toContain("SubmissionTests");
    expect(git("status", "--porcelain", "--ignored")).toBe("");
  },
);

test.runIf(jdk)(
  "keeps the public results when Wallet submitted test compilation fails",
  javaTimeout,
  (context) => {
    // Given a clean Wallet project and an invalid submitted test
    const { repo } = javaRepository(context, "nested");
    const workspace = localWorkspace(repo, jdk!);
    workspace.apply([{ path: submission, content: "not valid Java\n" }]);

    // When the runner checks the candidate
    const failed = workspace.check();

    // Then the candidate fails and still records independent public-check output
    expect(failed.passed).toBe(false);
    expect(failed.output).toContain("CHECKS 2 2");
    expect(failed.output).toContain("error:");
  },
);

test.runIf(jdk)(
  "checks Wallet's separately compiled submission against the Java 21 product",
  javaTimeout,
  (context) => {
    // Given the original Wallet project and a test that uses its public helpers
    const { repo, git } = javaRepository(context, "nested");
    const index = readFileSync(join(repo, ".git/index"));
    const workspace = localWorkspace(repo, jdk!);

    // When a candidate with that test is compiled and checked
    workspace.apply([
      {
        path: submission,
        content: `class SubmissionTests {
  public static void main(String[] args) throws Exception {
    if (!SubmissionTests.class.desiredAssertionStatus()) throw new AssertionError("disabled");
    var file = java.nio.file.Path.of(System.getProperty("product"), "desk", "Main.class");
    assert java.nio.file.Files.readAllBytes(file)[7] == 65;
    PublicChecks.main(args);
    System.out.println("submission passed");
  }
}
`,
      },
    ]);

    // Then both suites pass while the worktree retains only the proposed file
    const result = workspace.check();
    expect(result.passed).toBe(true);
    expect(result.output).toContain("CHECKS 2 2");
    expect(result.output).toContain("submission passed");
    expect(git("status", "--porcelain", "--ignored")).toBe(
      `?? ${submission}\n`,
    );
    expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
  },
);

test.runIf(jdk)(
  "runs Java assertions against a copy, preserving a failed result",
  javaTimeout,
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
