import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const source = fileURLToPath(new URL("../../../..", import.meta.url));

it("builds from the lockfile and runs the local package without Python or a legacy volume", () => {
  // given: a source-only checkout, disposable home and unrelated working directory
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), "runner distribution "),
  );
  try {
    const checkout = join(root, "checkout with spaces");
    const runner = join(checkout, "ai-runner");
    const outside = join(root, "outside checkout");
    const project = join(root, "target project");
    const home = join(root, "user home");
    const commands = join(root, "commands");
    const store = join(home, "private runner store");
    for (const dir of [
      join(checkout, "bin"),
      join(checkout, "config"),
      join(checkout, "rules"),
      join(runner, "scripts"),
      runner,
      outside,
      project,
      home,
      commands,
    ])
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const name of [
      ".nvmrc",
      "package.json",
      "package-lock.json",
      "tsconfig.build.json",
      "tsconfig.json",
    ])
      copyFileSync(join(source, "ai-runner", name), join(runner, name));
    cpSync(join(source, "ai-runner/src"), join(runner, "src"), {
      recursive: true,
    });
    for (const name of [
      "config/models.json",
      "config/agent-tiers.md",
      "rules/commits.md",
      "ai-runner/scripts/task-helper-build.mjs",
    ])
      copyFileSync(join(source, name), join(checkout, name));
    const launcher = join(checkout, "bin/ai-runner");
    cpSync(join(source, "bin/ai-runner"), launcher);
    const helper = join(checkout, "bin/ai-runner-task");
    cpSync(join(source, "bin/ai-runner-task"), helper);
    const linkedLauncher = join(commands, "ai-runner");
    symlinkSync("../checkout with spaces/bin/ai-runner", linkedLauncher);
    symlinkSync(process.execPath, join(commands, "node"));
    symlinkSync("/usr/bin/readlink", join(commands, "readlink"));
    symlinkSync("/bin/sh", join(commands, "sh"));
    const env = {
      HOME: home,
      TMPDIR: root,
      PATH: commands,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      AI_DELIVERY_VOLUME: "nonexistent-distribution-fixture",
      DOCKER_HOST: `unix://${join(root, "missing docker.sock")}`,
    };
    const entry = join(runner, "dist/infrastructure/config/main.js");
    const lock = join(runner, "package-lock.json");
    const originalLock = readFileSync(lock);
    expect(process.version.slice(1)).toBe(
      readFileSync(join(runner, ".nvmrc"), "utf8").trim(),
    );
    expect(existsSync(entry)).toBe(false);
    expect(existsSync(join(runner, "node_modules"))).toBe(false);
    for (const name of ["python", "python3", "docker", "codex", "claude"]) {
      expect(spawnSync(name, ["--version"], { env }).error).toMatchObject({
        code: "ENOENT",
      });
    }

    // when: the public launcher is used before the local build exists
    const unbuilt = spawnSync(linkedLauncher, ["--help"], {
      cwd: outside,
      env,
      encoding: "utf8",
    });

    // then: it supplies local installation and build instructions
    expect(unbuilt.status).toBe(2);
    expect(unbuilt.stderr).toContain("npm --prefix ai-runner ci");
    expect(unbuilt.stderr).toContain("npm --prefix ai-runner run build");
    expect(existsSync(store)).toBe(false);

    // when: npm installs the locked dependencies and builds from the unrelated directory
    const npm =
      process.env.npm_execpath ?? join(dirname(process.execPath), "npm");
    const npmEnv = {
      ...env,
      NPM_CONFIG_CACHE: process.env.NPM_CONFIG_CACHE ?? join(root, "npm cache"),
      NPM_CONFIG_OFFLINE: process.env.NPM_CONFIG_OFFLINE ?? "false",
      NPM_CONFIG_AUDIT: "false",
      NPM_CONFIG_FUND: "false",
      NPM_CONFIG_UPDATE_NOTIFIER: "false",
      NPM_CONFIG_USERCONFIG: join(root, "user npmrc"),
      NPM_CONFIG_GLOBALCONFIG: join(root, "global npmrc"),
    };
    execFileSync(process.execPath, [npm, "--prefix", runner, "ci"], {
      cwd: outside,
      env: npmEnv,
      stdio: "pipe",
      timeout: 40_000,
    });
    function build() {
      execFileSync(
        process.execPath,
        [npm, "--prefix", runner, "run", "build"],
        {
          cwd: outside,
          env: npmEnv,
          stdio: "pipe",
          timeout: 30_000,
        },
      );
    }
    build();

    // given: a prior build left a module no longer present in the source
    const obsolete = join(
      runner,
      "dist/infrastructure/config/retired-module.js",
    );
    const sibling = join(runner, "operator-note");
    writeFileSync(obsolete, "throw Error('obsolete build');");
    writeFileSync(sibling, "keep");

    // when: rebuilding with the documented command
    build();

    // then: stale output cannot enter the new helper inventory
    expect(existsSync(obsolete)).toBe(false);
    expect(readFileSync(sibling, "utf8")).toBe("keep");

    // then: the public launcher and both model previews work before any store exists
    expect(readFileSync(lock).equals(originalLock)).toBe(true);
    const cli = (args: string[], cwd = outside) =>
      execFileSync(linkedLauncher, ["--home", store, ...args], {
        cwd,
        env,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 10_000,
      });
    expect(cli(["--help"])).toContain("models");
    const helperHelp = execFileSync(helper, [], {
      cwd: outside,
      env,
      input: JSON.stringify({ version: 1, operation: "help" }),
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(JSON.parse(helperHelp)).toMatchObject({
      kind: "result",
      operation: "help",
      launch: {
        launcher: realpathSync(launcher),
        node: realpathSync(process.execPath),
      },
    });
    for (const [provider, client] of [
      ["openai", "codex"],
      ["anthropic", "claude"],
    ] as const) {
      expect(
        JSON.parse(
          cli(["--json", "models", "deliver-task", "--provider", provider]),
        ),
      ).toMatchObject({
        skill: "deliver-task",
        provider,
        client,
        roles: expect.arrayContaining([
          expect.objectContaining({ role: "implementer" }),
        ]),
      });
    }
    expect(existsSync(store)).toBe(false);

    // when: the built launcher runs with no Node on PATH
    const missingNode = spawnSync(launcher, ["--help"], {
      cwd: outside,
      env: { ...env, PATH: outside },
      encoding: "utf8",
    });

    // then: it asks for the pinned Node rather than attempting a different runtime
    expect(missingNode.status).toBe(2);
    expect(missingNode.stderr).toContain("Node 26.15.1");

    // given: a clean Git project independent of the checkout and store
    const git = (...args: string[]) =>
      execFileSync("/usr/bin/git", args, {
        cwd: project,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      }).trim();
    git("init", "--initial-branch=main", "--template=");
    writeFileSync(join(project, "README.md"), "Distribution fixture\n");
    git("add", "README.md");
    git(
      "-c",
      "user.name=Distribution Fixture",
      "-c",
      "user.email=distribution@example.invalid",
      "commit",
      "-m",
      "Fixture baseline",
    );
    git("-C", checkout, "init", "--initial-branch=main", "--template=");
    git("-C", checkout, "add", "config/models.json");
    git(
      "-C",
      checkout,
      "-c",
      "user.name=Distribution Fixture",
      "-c",
      "user.email=distribution@example.invalid",
      "commit",
      "-m",
      "Pin settings",
    );
    const revision = git("-C", checkout, "rev-parse", "HEAD");
    const task = (...args: string[]) =>
      JSON.parse(cli(["--json", "task", ...args], project)) as unknown;

    // when: fresh processes initialize and preview the target recipe offline
    expect(task("init")).toMatchObject({
      path: join(project, ".ai-runner.json"),
    });
    git("add", ".ai-runner.json");
    git(
      "-c",
      "user.name=Distribution Fixture",
      "-c",
      "user.email=distribution@example.invalid",
      "commit",
      "-m",
      "Save planning recipe",
    );
    const head = git("rev-parse", "HEAD");
    const preview = task("preview", "--recipe");

    // then: the launcher settings and project come from their own Git revisions
    expect(preview).toMatchObject({
      repo: project,
      base: head,
      launcher: { revision, path: "config/models.json" },
      project: { checks: [] },
    });
    expect(task("list")).toEqual([]);
    expect(existsSync(store)).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("rev-parse", "HEAD")).toBe(head);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}, 90_000);
