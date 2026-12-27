import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const {
  executable,
  common,
  before,
  after,
  taskPath,
  changeTask,
  genericFailure,
  afterRejection,
} = FIXTURE;
const args = process.argv.slice(2);
const transaction = args.includes("update-ref") && args.includes("--stdin");
if (transaction) {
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
  if (genericFailure) {
    process.stdout.write("start: ok\n");
    process.stderr.write("fatal: prepare: transaction failure\n");
    process.exit(128);
  }
  if (changeTask)
    writeFileSync(join(taskPath, "unfamiliar"), "keep this edit\n");
}
const result = spawnSync(executable, args, { stdio: "inherit" });
if (transaction && afterRejection && result.status === 128) {
  const moved = spawnSync(
    executable,
    [
      `--git-dir=${common}`,
      "update-ref",
      "--no-deref",
      "refs/heads/main",
      afterRejection,
      after,
    ],
    { stdio: "ignore" },
  );
  if (moved.status !== 0) process.exit(2);
}
process.exit(result.status ?? 1);
