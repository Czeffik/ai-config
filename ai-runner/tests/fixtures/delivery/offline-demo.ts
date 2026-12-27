import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { approve } from "./approved.js";
import { refundWorkspace } from "./refund.js";

export const demoScenarios = {
  correction: {
    name: "correction",
    fixture: "forged",
    phase: "ready",
    roles: ["implementer", "correction", "reviewer", "reviewer"],
    charge: "1.5",
    statusSpentUsd: "1.500",
    refund:
      "module.exports = ({originalCents, deductionCents}) => originalCents - deductionCents;\n// Apply the approved deduction.\n",
  },
  blocked: {
    name: "blocked",
    fixture: "stage",
    phase: "paused",
    roles: ["implementer", "reviewer", "reviewer"],
    charge: "1.125",
    statusSpentUsd: "1.125",
    refund:
      "module.exports = ({originalCents, deductionCents}) => originalCents - deductionCents;\n",
  },
} as const;
export const demoBranch = "codex/cli-fixture";

type Scenario = (typeof demoScenarios)[keyof typeof demoScenarios];
type Fixture = ReturnType<typeof refundWorkspace>;

export type DemoRun = {
  fixture: Fixture;
  scenario: Scenario;
  image: string;
  ref: string;
  head: string;
  tree: string;
  worktree: string;
  before: string;
  after: string;
  automatic: ReturnType<Fixture["cli"]>["data"];
};

export async function runDemo<Result>(
  scenario: Scenario,
  image: string,
  signal: AbortSignal,
  deadline: number,
  use: (run: DemoRun) => Result,
  retain = false,
) {
  const fixture = refundWorkspace({
    image,
    docker:
      process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker",
    socket:
      process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
    scenario: scenario.fixture,
  });
  try {
    expect(statSync(fixture.root).mode & 0o777).toBe(0o700);
    expect(fixture.git("branch", "--list", demoBranch)).toBe("");
    expect(fixture.git("remote")).toBe("");
    const before = readFileSync(join(fixture.repository, "refund.cjs"), "utf8");
    expect(before).toBe(
      "module.exports = ({ originalCents }) => originalCents;\n",
    );
    const ref = approve(fixture, "task", fixture.draft);
    const automatic = await executeDemo(fixture, ref, signal, deadline);
    const gitFacts = inspectGit(fixture, scenario);
    const turns = fixture.turns();
    expect(turns.map(({ role }) => role)).toEqual(scenario.roles);
    expect(
      new Set(turns.map(({ task }) => task.assignment.sessionId)).size,
    ).toBe(turns.length);
    return await use({
      fixture,
      scenario,
      image,
      ref,
      before,
      automatic,
      ...gitFacts,
    });
  } catch (error) {
    if (retain) {
      throw new Error(
        `Offline demo failed. Private workspace kept at ${fixture.root}`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    if (!retain) fixture.dispose();
  }
}

async function executeDemo(
  fixture: Fixture,
  ref: string,
  signal: AbortSignal,
  deadline: number,
) {
  await using children = fixture.foregrounds(signal, 125_000, deadline);
  const result = await children.run([
    "execute",
    "task",
    "--ref",
    ref,
    "--live",
    "--authorize",
  ]);
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

function inspectGit(fixture: Fixture, scenario: Scenario) {
  const { git, mainTip } = fixture;
  const worktrees = git("worktree", "list", "--porcelain", "-z").split("\0\0");
  const record = worktrees.find((entry) =>
    entry.split("\0").includes(`branch refs/heads/${demoBranch}`),
  );
  expect(record).toMatch(/^worktree \//);
  const worktree = record!.split("\0")[0]!.slice("worktree ".length);
  const path = relative(fixture.root, worktree);
  expect(path).not.toBe("");
  expect(path.split(sep)[0]).not.toBe("..");
  const head = git("rev-parse", `refs/heads/${demoBranch}`);
  const tree = git("rev-parse", `${head}^{tree}`);
  expect(git("rev-parse", "refs/heads/main", "HEAD")).toBe(
    `${mainTip}\n${mainTip}`,
  );
  expect(git("-C", worktree, "symbolic-ref", "HEAD")).toBe(
    `refs/heads/${demoBranch}`,
  );
  expect(git("-C", worktree, "rev-parse", "HEAD")).toBe(head);
  expect(git("-C", worktree, "status", "--porcelain=v1", "-uall")).toBe("");
  expect(git("show", "-s", "--format=%P", head)).toBe(mainTip);
  expect(git("diff", "--name-status", mainTip, head)).toBe("M\trefund.cjs");
  expect(git("show", `${head}:refund.cjs`)).toBe(scenario.refund.trimEnd());
  const after = readFileSync(join(worktree, "refund.cjs"), "utf8");
  expect(after).toBe(scenario.refund);
  return { head, tree, worktree, after };
}

export function demoCliArgs({ fixture }: DemoRun) {
  const entry = fileURLToPath(
    new URL("../../../dist/infrastructure/config/main.js", import.meta.url),
  );
  return [entry, "--home", fixture.store];
}

export function demoEnvironment({ fixture }: DemoRun) {
  return {
    HOME: dirname(fixture.store),
    PATH: join(fixture.root, "empty-path"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

export function demoAcceptance(run: DemoRun, receipt: string) {
  return {
    env: {
      ...demoEnvironment(run),
      AI_RUNNER_RUNTIME: join(run.fixture.root, "runtime.mjs"),
    },
    args: [
      ...demoCliArgs(run),
      "accept",
      "task",
      "--ref",
      run.ref,
      "--receipt",
      receipt,
      "--authorize",
    ],
  };
}

export function acceptDemo(run: DemoRun, receipt: string) {
  const { args, env } = demoAcceptance(run, receipt);
  const result = spawnSync(process.execPath, args, {
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
  if (result.error) throw result.error;
  return { code: result.status, stderr: result.stderr };
}
