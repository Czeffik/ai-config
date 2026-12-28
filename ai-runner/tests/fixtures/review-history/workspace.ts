import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "vitest";
import type { SnapshotInput } from "../../../src/domain/review/history/snapshots.js";
import { localWorkspace } from "../../../src/infrastructure/config/local-workspace.js";
import { systemGit } from "../../../src/infrastructure/config/system-git.js";
import { createWorkspace } from "../workspace.js";

export const javaImage = `sha256:${"a".repeat(64)}`;
export const runId = "fixture-run";
export const utc = "2026-03-01T10:00:00.000Z";
export const source = "class Counter {\n  int value() { return 1; }\n}\n";

export function historyFixture(
  context: TestContext,
  layout = "flat",
  options: { image?: string; testSource?: string } = {},
) {
  const fixture = createWorkspace("runner-review-history-", (root) => {
    const repo = join(root, "repo");
    const report = join(root, "report");
    mkdirSync(repo);
    mkdirSync(report, { mode: 0o700 });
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
    const write = (path: string, value: string | Buffer) => {
      const target = join(repo, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, value);
    };
    const production =
      layout === "nested" ? "src/main/java/Counter.java" : "src/Counter.java";
    const checks =
      layout === "nested"
        ? "src/test/java/PublicChecks.java"
        : "test/CounterTest.java";
    git("init", "--initial-branch=main");
    git("config", "user.name", "Review History Fixture");
    git("config", "user.email", "fixture@example.test");
    write(production, source);
    write(checks, options.testSource ?? "class Checks {}\n");
    write("README.md", "Counter demonstration\n");
    write(".gitignore", "ignored.txt\n");
    git("add", ".");
    git("commit", "-m", "Fixture baseline");
    const workspace = localWorkspace(repo, options.image ?? javaImage);
    return { repo, workspace, git, write, report, production, checks };
  });
  context.onTestFinished(fixture.dispose);
  return fixture;
}

export function snapshotInput(
  pin: SnapshotInput["pin"],
  files: SnapshotInput["files"],
): SnapshotInput {
  return {
    scope: {
      runId,
      milestone: "planning",
      artifact: "plan",
      requirement: "Explain Counter",
      criteria: ["Keep the assertion"],
    },
    pin,
    baselineRef: null,
    parentRef: null,
    approvedPlanRef: null,
    recipe: javaImage,
    files,
    plan: null,
  };
}
