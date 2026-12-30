import { execFileSync } from "node:child_process";
import { matchesGlob, relative } from "node:path";
import type { TestProject } from "vitest/node";

// The distribution test builds its own source-only checkout.
const cliTests = [
  "tests/component/{delivery,recovery}/**",
  "tests/integration/cli/**",
  "tests/integration/git/renew-integration.test.ts",
  "tests/integration/usage-import/comparison.test.ts",
  "tests/integration/workers/operator-answer.test.ts",
];

export default function setup(project: TestProject) {
  const { root } = project.config;
  function buildFor(paths: string[]) {
    const usesCli = paths.some((path) =>
      cliTests.some((glob) => matchesGlob(relative(root, path), glob)),
    );
    if (!usesCli) return;

    execFileSync(
      process.execPath,
      ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"],
      { cwd: root, stdio: ["ignore", "inherit", "inherit"], timeout: 25_000 },
    );
    if (
      paths.some(
        (path) =>
          relative(root, path) ===
          "tests/integration/cli/project-operator.test.ts",
      )
    )
      execFileSync(
        process.execPath,
        ["scripts/task-helper-build.mjs", "--record"],
        {
          cwd: root,
          stdio: ["ignore", "inherit", "inherit"],
          timeout: 25_000,
        },
      );
  }

  // Vitest collects selected paths before global setup and starts workers afterwards.
  buildFor(project.vitest.state.getPaths());
  project.onTestsRerun((specs) => buildFor(specs.map((spec) => spec.moduleId)));
}
