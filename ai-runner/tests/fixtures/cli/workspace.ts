import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validProfile } from "../../fixtures.js";

const runner = fileURLToPath(new URL("../../../", import.meta.url));
const entry = join(runner, "dist/infrastructure/config/main.js");

export function buildCli() {
  execFileSync(
    process.execPath,
    ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"],
    { cwd: runner, stdio: "pipe" },
  );
}

export function cliWorkspace() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "runner-cli-"));
  const repository = join(root, "repo");
  const home = join(root, "home");
  const store = join(home, "v2");
  const backup = join(home, "backup");
  const emptyPath = join(root, "empty-path");
  for (const dir of [repository, home, emptyPath])
    mkdirSync(dir, { mode: 0o700 });
  const env = {
    HOME: home,
    PATH: emptyPath,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
      cwd: repository,
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--initial-branch=main");
  git("config", "user.name", "CLI Fixture");
  git("config", "user.email", "cli@example.test");
  writeFileSync(join(repository, "README.md"), "Fixture\n");
  git("add", "README.md");
  git("commit", "-m", "Fixture baseline");
  const head = git("rev-parse", "HEAD");
  const operator = `uid:${process.getuid!()}`;
  const cli = (
    args: string[],
    input?: string,
    json = true,
    selectedStore = store,
    preload?: URL,
  ) => {
    const result = spawnSync(
      process.execPath,
      [
        ...(preload ? ["--import", fileURLToPath(preload)] : []),
        entry,
        "--home",
        selectedStore,
        ...(json ? ["--json"] : []),
        ...args,
      ],
      { cwd: root, env, encoding: "utf8", input, timeout: 10_000 },
    );
    if (result.error) throw result.error;
    return {
      code: result.status,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
      data: json && result.stdout ? JSON.parse(result.stdout) : undefined,
    };
  };
  const draft = (options: { version?: number; mainTip?: string } = {}) => {
    const base = validProfile();
    return JSON.stringify({
      profile: {
        ...base,
        version: options.version ?? base.version,
        target: {
          repository,
          branch: "codex/cli-fixture",
          mainTip: options.mainTip ?? head,
        },
        identity: { ...base.identity, operator },
      },
      plan: {
        author: operator,
        goal: "Exercise local planning",
        constraints: [],
        acceptance: ["Retain the plan and its receipt"],
        cards: [
          {
            id: "card-1",
            outcome: "Exercise the first card",
            dependsOn: [],
            allowedFiles: ["src/**"],
          },
        ],
      },
    });
  };
  return {
    root,
    repository,
    store,
    backup,
    head,
    operator,
    cli,
    git,
    draft,
    dispose: () => rmSync(root, { force: true, recursive: true }),
  };
}
