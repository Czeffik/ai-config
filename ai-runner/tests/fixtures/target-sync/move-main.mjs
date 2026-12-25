import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const { executable, common, before, after, taskPath, changeTask } = FIXTURE;
const args = process.argv.slice(2);
if (args.includes("update-ref") && args.includes("--stdin")) {
  const moved = spawnSync(
    executable,
    [
      `--git-dir=${common}`,
      "update-ref",
      "--no-deref",
      "refs/heads/main",
      after,
      before,
    ],
    { stdio: "ignore" },
  );
  if (moved.status !== 0) process.exit(2);
  if (changeTask)
    writeFileSync(join(taskPath, "unfamiliar"), "keep this edit\n");
}
const result = spawnSync(executable, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
