import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const source = fileURLToPath(new URL("../../../..", import.meta.url));
const launcher = join(source, "bin/ai-runner-demo");

function fixture(
  version: string,
  onTestFinished: (cleanup: () => void) => void,
) {
  const root = mkdtempSync(join(tmpdir(), "runner demo launcher "));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, "checkout with spaces");
  const application = join(checkout, "ai-runner");
  mkdirSync(join(checkout, "bin"), { recursive: true });
  mkdirSync(join(application, "scripts"), { recursive: true });
  cpSync(launcher, join(checkout, "bin/ai-runner-demo"));
  cpSync(
    join(source, "ai-runner/scripts/offline-demo.mjs"),
    join(application, "scripts/offline-demo.mjs"),
  );
  writeFileSync(join(application, ".nvmrc"), `${version}\n`);
  return { root, launcher: join(checkout, "bin/ai-runner-demo") };
}

it("prints the fixed exercise interface before checking prerequisites", () => {
  // when: requesting help from an unrelated directory with no Node on PATH
  const result = spawnSync(launcher, ["--help"], {
    cwd: tmpdir(),
    env: { PATH: "/nonexistent" },
    encoding: "utf8",
    timeout: 2_000,
  });

  // then: help lists the default and both scenarios without preflight
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("[correction|blocked|--doctor|--help]");
  expect(result.stdout).toContain("default");
  expect(result.stderr).toBe("");
});

it.each([
  { args: ["--repository"] },
  { args: ["blocked", "--doctor"] },
  { args: [""] },
])("rejects arguments outside the fixed invocation $args", ({ args }) => {
  // when: passing an unsupported argument or combining commands
  const result = spawnSync(launcher, args, {
    env: { PATH: "/nonexistent" },
    encoding: "utf8",
    timeout: 2_000,
  });

  // then: parse fails before prerequisites or any exercise
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Usage: ai-runner-demo");
  expect(result.stdout).toBe("");
});

it("requires the exact pinned Node patch", ({ onTestFinished }) => {
  // given: a checkout with a different required patch and the current Node on PATH
  const demo = fixture("26.0.0", onTestFinished);

  // when: checking prerequisites from outside that checkout
  const result = spawnSync(demo.launcher, ["--doctor"], {
    cwd: demo.root,
    env: { HOME: demo.root, PATH: dirname(process.execPath) },
    encoding: "utf8",
    timeout: 2_000,
  });

  // then: the diagnostic names the pinned version and fails before package checks
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Node 26.0.0");
  expect(result.stdout).toBe("");
});

it("reports missing dependencies without running inherited shell and Node hooks", ({
  onTestFinished,
}) => {
  // given: a spaced checkout with pinned Node and no package install
  const demo = fixture(process.version.slice(1), onTestFinished);
  const shellRan = join(demo.root, "shell-ran");
  const nodeRan = join(demo.root, "node-ran");
  const bashEnv = join(demo.root, "shell-hook.sh");
  const preload = join(demo.root, "node-hook.mjs");
  writeFileSync(bashEnv, 'printf "ran\\n" > "$RUNNER_DEMO_SHELL_WITNESS"\n');
  writeFileSync(
    preload,
    `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(nodeRan)}, "ran");`,
  );

  // when: running the doctor with inherited startup options and Docker overrides
  const result = spawnSync(demo.launcher, ["--doctor"], {
    cwd: demo.root,
    env: {
      HOME: demo.root,
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      BASH_ENV: bashEnv,
      RUNNER_DEMO_SHELL_WITNESS: shellRan,
      NODE_OPTIONS: `--import=${pathToFileURL(preload)}`,
      DOCKER_HOST: "tcp://unrelated.invalid:2375",
      AI_RUNNER_CHECKS_DOCKER_EXECUTABLE: preload,
    },
    encoding: "utf8",
    timeout: 2_000,
  });

  // then: the diagnostic recommends the local install and no hook ran
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("npm --prefix ai-runner ci");
  expect(result.stderr).not.toContain("unrelated.invalid");
  expect(result.stdout).toBe("");
  expect(existsSync(shellRan)).toBe(false);
  expect(existsSync(nodeRan)).toBe(false);
});
