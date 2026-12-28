import { fileURLToPath } from "node:url";
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";

// An isolated test process grants only the two supplied disposable refs.
// Terminate after the real transaction and before its outcome can be saved.
const root = process.cwd();
const expected = JSON.parse(readFileSync(0, "utf8"));
if (
  !basename(root).startsWith("runner-cli-") ||
  expected.repository !== join(root, "repo")
)
  throw Error("Disposable repository required.");
const spawn = childProcess.spawnSync;
childProcess.spawnSync = (command, args, options) => {
  const updating = basename(command) === "git" && args.includes("update-ref");
  if (updating && !args.includes("--git-dir=" + join(root, "repo", ".git")))
    throw Error("Unexpected repository.");
  if (updating) {
    const path = fileURLToPath(
      new URL("./local-feature-guard-probe.mjs", import.meta.url),
    );
    const other = spawn(process.execPath, [path], {
      cwd: root,
      timeout: 5000,
      encoding: "utf8",
    });
    if (other.status !== 0 || other.stdout !== "exclusive")
      throw Error("Writer exclusion failed. " + other.stderr);
  }
  const result = spawn(command, args, options);
  if (updating && result.status === 0) process.kill(process.pid, "SIGKILL");
  return result;
};
syncBuiltinESMExports();
const { integrateFeature } =
  await import("../../../dist/infrastructure/config/local-feature-integration.js");
await integrateFeature(join(root, "home", "v2"), expected.taskId, {
  show: () => {},
  exclusive: async () => true,
  confirm: async (pair) => {
    for (const [key, value] of Object.entries(expected))
      if (pair[key] !== value) throw Error("Unexpected integration pair.");
    return pair;
  },
});
