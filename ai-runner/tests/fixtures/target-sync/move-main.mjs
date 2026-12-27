import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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
} = JSON.parse(
  readFileSync(new URL("./barrier.json", import.meta.url), "utf8"),
);
const args = process.argv.slice(2);
function moveMain(expected, next) {
  const moved = spawnSync(
    executable,
    [
      `--git-dir=${common}`,
      "update-ref",
      "--no-deref",
      "refs/heads/main",
      next,
      expected,
    ],
    { stdio: "ignore" },
  );
  if (moved.status !== 0) process.exit(2);
}

moveMain(before, after);
if (genericFailure) {
  process.stdout.write("start: ok\n");
  process.stderr.write("fatal: prepare: transaction failure\n");
  process.exit(128);
}
if (changeTask) writeFileSync(join(taskPath, "unfamiliar"), "keep this edit\n");
const result = spawnSync(executable, args, { stdio: "inherit" });
if (afterRejection && result.status === 128) moveMain(after, afterRejection);
process.exit(result.status ?? 1);
