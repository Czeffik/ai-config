import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { systemGit } from "../../../src/infrastructure/config/system-git.js";
import distributionSources from "../local-context-distribution.json" with { type: "json" };
import { createWorkspace } from "../workspace.js";

const distribution = fileURLToPath(new URL("../../../../", import.meta.url));
export const personalMarker = "PERSONAL_PREVIEW_SETTING_FIXTURE";
const guard = fileURLToPath(
  new URL("./local-context-guard.mjs", import.meta.url),
);

const requestProbe = fileURLToPath(
  new URL("./local-context-request.mjs", import.meta.url),
);

const dispatchProbe = fileURLToPath(
  new URL("./local-context-dispatch.mjs", import.meta.url),
);

export function localContextWorkspace(
  layout: "orders" | "wallet" = "orders",
  requirement?: string,
  initialFiles: Readonly<Record<string, string>> = {},
) {
  return createWorkspace("runner-preview-", (root) => {
    const repository = join(root, "java");
    const home = join(root, "home");
    const tmp = join(root, "tmp");
    const foreign = join(root, "foreign");
    const path = join(root, "bin");
    const store = join(home, "store");
    for (const dir of [repository, home, tmp, foreign, path])
      mkdirSync(dir, { mode: 0o700 });
    symlinkSync(process.execPath, join(path, "node"));
    const put = (absolute: string, value: string) => {
      mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
      writeFileSync(absolute, value, { mode: 0o600 });
    };
    const personal = join(home, ".codex/config.toml");
    put(personal, `model = "${personalMarker}"\n`);
    put(join(home, ".local/bin/codex"), "#!/bin/sh\nexit 113\n");
    const env = {
      HOME: home,
      TMPDIR: tmp,
      PATH: `${path}:/usr/bin:/bin`,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const gitAt = (cwd: string, ...args: string[]) =>
      execFileSync(systemGit(), args, {
        cwd,
        env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 2_000,
      }).trim();
    const init = (cwd: string) => {
      gitAt(cwd, "init", "--initial-branch=main");
      gitAt(cwd, "config", "user.name", "Preview Fixture");
      gitAt(cwd, "config", "user.email", "preview@example.test");
    };
    const git = (...args: string[]) => gitAt(repository, ...args);
    const write = (target: string, value: string) =>
      put(join(repository, target), value);
    const commit = () => {
      git("add", ".");
      git("commit", "-m", "Preview fixture");
      return git("rev-parse", "HEAD");
    };
    const task =
      requirement ??
      (layout === "orders"
        ? "Find an order by number."
        : "Charge and refund purchases.");
    if (layout === "orders") {
      write("src/Orders.java", "class Orders {}\n");
      write("test/OrdersTest.java", "class OrdersTest {}\n");
    } else {
      cpSync(
        join(distribution, "tests/evals/cases/projects/java/project"),
        repository,
        { recursive: true },
      );
    }
    for (const [file, content] of Object.entries(initialFiles))
      write(file, content);
    init(repository);
    const head = commit();
    const config = (content: string) => {
      const file = join(root, "operator.json");
      put(file, content);
      return file;
    };
    const state = () => ({
      refs: git("show-ref", "--head"),
      status: git(
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--ignored=matching",
      ),
      index: readFileSync(join(repository, ".git/index")),
      home: readdirSync(home, { recursive: true }).sort(),
      personal: readFileSync(personal, "utf8"),
      temporary: readdirSync(tmp),
    });
    const cli = (
      extra: string[] = [],
      options: {
        json?: boolean;
        preview?: boolean;
        distribution?: string;
      } = {},
    ) => {
      return launch(
        join(options.distribution ?? distribution, "bin/ai-runner"),
        [
          "--home",
          store,
          ...(options.json === false ? [] : ["--json"]),
          "local",
          ...(options.preview === false ? [] : ["--preview"]),
          "--repo",
          repository,
          "--task",
          task,
          ...extra,
        ],
        options.json !== false,
      );
    };
    function launch(executable: string, args: string[], json: boolean) {
      const result = spawnSync(executable, args, {
        cwd: foreign,
        env: {
          ...env,
          NODE_OPTIONS: `--import=${pathToFileURL(guard).href}`,
          AI_RUNNER_FIXTURE_SYSTEM_GIT: systemGit(),
        },
        encoding: "utf8",
        timeout: 7_000,
      });
      if (result.error) throw result.error;
      return {
        code: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        data: json && result.stdout ? JSON.parse(result.stdout) : undefined,
      };
    }
    const request = (image: string) =>
      launch(
        process.execPath,
        [requestProbe, distribution, repository, task, image],
        true,
      );

    const dispatch = (
      mode: "baseline" | "team",
      scenario = "measurement",
      options: {
        distribution?: string;
        config?: string;
        settings?: string;
        recording?: string;
      } = {},
    ) =>
      launch(
        process.execPath,
        [
          dispatchProbe,
          options.distribution ?? distribution,
          repository,
          task,
          layout,
          mode,
          scenario,
          options.config ?? "",
          options.settings ?? "",
          options.recording ?? "",
        ],
        true,
      );

    const copyDistribution = () => {
      const primary = join(root, "distribution");
      const linked = join(root, "distribution worktree");
      mkdirSync(primary);
      init(primary);
      for (const file of [
        ...distributionSources,
        "config/models.json",
        "bin/ai-runner",
        "ai-runner/.nvmrc",
        "ai-runner/package.json",
      ]) {
        const target = join(primary, file);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(join(distribution, file), target);
      }
      gitAt(primary, "add", ".");
      gitAt(primary, "commit", "-m", "Pin fixture distribution");
      gitAt(primary, "worktree", "add", "--detach", linked);
      cpSync(
        join(distribution, "ai-runner/dist"),
        join(linked, "ai-runner/dist"),
        { recursive: true },
      );
      symlinkSync(
        join(distribution, "ai-runner/node_modules"),
        join(linked, "ai-runner/node_modules"),
      );
      return linked;
    };
    return {
      repository,
      home,
      store,
      head,
      task,
      git,
      write,
      commit,
      config,
      state,
      cli,
      request,
      dispatch,
      copyDistribution,
    };
  });
}
