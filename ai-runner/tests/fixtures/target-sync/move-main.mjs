import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { barrier, runGit } from "./writer-git.mjs";

const {
  common,
  before,
  after,
  taskPath,
  changeTask,
  genericFailure,
  afterRejection,
  checkpoint,
} = barrier;
const args = process.argv.slice(2);
function moveMain(expected, next) {
  const moved = runGit(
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
  if (moved !== 0) process.exit(2);
}

moveMain(before, after);
if (genericFailure) {
  process.stdout.write("start: ok\n");
  process.stderr.write("fatal: prepare: transaction failure\n");
  writeFileSync(checkpoint, "generic-failure");
  process.exit(128);
}
if (changeTask) writeFileSync(join(taskPath, "unfamiliar"), "keep this edit\n");
const result = runGit(args, { stdio: "inherit" });
if (afterRejection && result === 128) moveMain(after, afterRejection);
writeFileSync(checkpoint, "replayed");
process.exit(result);
