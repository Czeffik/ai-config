import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TaskTarget } from "../../src/domain/project-task.js";
import { systemGit } from "../../src/infrastructure/config/system-git.js";
import { createWorkspace } from "./workspace.js";

export function projectWorkspace(
  extraFiles: Readonly<
    Record<string, { content: string | Buffer; mode?: number }>
  > = {},
) {
  return createWorkspace("runner-project-workspace-", (root) => {
    const home = join(root, "home");
    const original = join(root, "repository");
    const repo = join(root, "source");
    const owned = join(root, "owned");
    for (const path of [home, original, owned])
      mkdirSync(path, { mode: 0o700 });
    const gitAt = (cwd: string, ...args: string[]) =>
      execFileSync(systemGit(), args, {
        cwd,
        env: {
          HOME: home,
          PATH: "/usr/bin:/bin",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: 2_000,
      });
    const git = (...args: string[]) => gitAt(original, ...args);
    git("init", "--initial-branch=main");
    mkdirSync(join(original, "src"));
    writeFileSync(join(original, "src/file.txt"), "one two\n");
    writeFileSync(join(original, "src/repeated.txt"), "one one\n");
    writeFileSync(join(original, ".gitignore"), "node_modules/\n*.ignored\n");
    for (const [path, { content, mode }] of Object.entries(extraFiles)) {
      const file = join(original, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content, { mode, flag: "wx" });
    }
    git("add", ".");
    git(
      "-c",
      "user.name=Project Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-m",
      "Project baseline",
    );
    git("worktree", "add", "-b", "source", repo);
    const base = gitAt(repo, "rev-parse", "HEAD").trim();
    const target: TaskTarget = {
      repo,
      cwd: join(owned, "worktree"),
      branch: "ai-runner/task-012345abcdef",
      head: base,
      base,
    };
    return { git, gitAt, original, target };
  });
}
