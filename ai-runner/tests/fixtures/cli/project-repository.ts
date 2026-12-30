import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, matchesGlob, relative } from "node:path";
import type { TestProject } from "vitest/node";
import { createWorkspace } from "../workspace.js";

declare module "vitest" {
  interface ProvidedContext {
    projectRepository: string;
  }
}

const projectCases = [
  "tests/component/delivery/**",
  "tests/integration/cli/project-*.test.ts",
  "tests/integration/cli/retired.test.ts",
];

function prepareRepository() {
  return createWorkspace("project-cli-seed-", (root) => {
    const repo = join(root, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("/usr/bin/git", args, {
        cwd: repo,
        env: { HOME: root, TMPDIR: root, GIT_CONFIG_NOSYSTEM: "1" },
        timeout: 5000,
      });
    git("init", "-q", "-b", "main", "--template=");
    git("config", "user.name", "Task test");
    git("config", "user.email", "task@example.org");
    writeFileSync(
      join(repo, "AGENTS.md"),
      "Read the nested scope and verify edits.",
    );
    writeFileSync(join(repo, "src/AGENTS.md"), "Preserve the nested contract.");
    writeFileSync(join(repo, "src/input.ts"), "old");
    git("add", ".");
    git("commit", "-qm", "Base");
    return { repo };
  });
}

export default function setup(project: TestProject) {
  const { root } = project.config;
  const consumers = [...projectCases];
  if (process.env.AI_RUNNER_CHECKS_DOCKER === "1")
    consumers.push("tests/integration/checks/project-gate.test.ts");
  let seed: ReturnType<typeof prepareRepository> | undefined;
  function prepareFor(paths: string[]) {
    if (
      seed ||
      !paths.some((path) =>
        consumers.some((glob) => matchesGlob(relative(root, path), glob)),
      )
    )
      return;
    seed = prepareRepository();
    project.provide("projectRepository", seed.repo);
  }

  project.onTestsRerun((specs) =>
    prepareFor(specs.map((spec) => spec.moduleId)),
  );
  prepareFor(project.vitest.state.getPaths());
  return () => seed?.dispose();
}
