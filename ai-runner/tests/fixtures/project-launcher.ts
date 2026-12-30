import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectCli } from "./project-cli.js";

const source = fileURLToPath(new URL("../../../", import.meta.url));

export function projectLauncher(cleanup: (dispose: () => void) => void) {
  const f = projectCli();
  cleanup(f.dispose);
  const launcher = join(f.root, "launcher");
  const executable = join(launcher, "bin/ai-runner");
  mkdirSync(join(launcher, "bin"), { recursive: true });
  mkdirSync(join(launcher, "ai-runner"));
  for (const path of [
    "bin/ai-runner",
    "ai-runner/.nvmrc",
    "ai-runner/package.json",
    "ai-runner/dist",
    "config",
    "rules",
    "skills",
  ])
    cpSync(join(source, path), join(launcher, path), { recursive: true });
  symlinkSync(
    join(source, "ai-runner/node_modules"),
    join(launcher, "ai-runner/node_modules"),
  );
  const gitLauncher = (...args: string[]) => f.git("-C", launcher, ...args);
  gitLauncher("init", "-q", "-b", "main");
  gitLauncher("config", "user.name", "Task test");
  gitLauncher("config", "user.email", "task@example.org");
  gitLauncher("add", "config", "rules", "skills");
  gitLauncher("commit", "-qm", "Pin launcher inputs");

  function cli(...args: string[]) {
    const result = spawnSync(executable, ["--json", "task", ...args], {
      cwd: f.repo,
      env: {
        HOME: f.home,
        TMPDIR: f.root,
        PATH: dirname(process.execPath) + ":/usr/bin:/bin",
        NODE_OPTIONS:
          "--import=" + new URL("./project-offline.mjs", import.meta.url).href,
        GIT_CONFIG_NOSYSTEM: "1",
      },
      encoding: "utf8",
      timeout: 20_000,
    });
    if (result.error) throw result.error;
    return {
      status: result.status,
      error: result.stderr,
      data: result.stdout ? JSON.parse(result.stdout) : null,
    };
  }
  function ok(...args: string[]) {
    const result = cli(...args);
    if (result.status !== 0) throw Error(JSON.stringify(result));
    return result.data;
  }
  return { ...f, launcher, gitLauncher, cli, ok };
}
