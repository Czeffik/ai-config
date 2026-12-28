import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspace } from "../workspace.js";

const launcher = fileURLToPath(
  new URL("../../../../bin/ai-runner", import.meta.url),
);
export const combinedLimits = {
  planRevisions: 2,
  codeCorrections: 0,
  maxCalls: 9,
  maxElapsedSeconds: 900,
};
export const roleOverride = { model: "fixture-model", effort: "medium" };

export function budgetWorkspace() {
  return createWorkspace("runner-local-budget-", (root) => {
    const home = join(root, "home");
    const directory = join(root, "report");
    const settings = join(root, "settings.json");
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(directory, { mode: 0o700 });
    return {
      home,
      directory,
      settings,
      configure(value: unknown) {
        writeFileSync(settings, JSON.stringify(value));
      },
      cli(...args: string[]) {
        const result = spawnSync(launcher, args, {
          cwd: root,
          env: {
            HOME: home,
            TMPDIR: home,
            PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          },
          encoding: "utf8",
          timeout: 3_000,
        });
        if (result.error) throw result.error;
        return {
          code: result.status,
          stdout: result.stdout,
          stderr: result.stderr,
        };
      },
    };
  });
}
