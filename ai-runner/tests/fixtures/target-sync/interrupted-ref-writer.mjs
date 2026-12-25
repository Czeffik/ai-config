import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const { executable, interruption, checkpoint } = FIXTURE;
const args = process.argv.slice(2);
if (!args.includes("update-ref") || !args.includes("--stdin")) {
  const result = spawnSync(executable, args, { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

const input = readFileSync(0, "utf8");
if (!input.endsWith("prepare\ncommit\n")) process.exit(2);
const result = spawnSync(executable, args, {
  input:
    interruption === "after-prepare"
      ? input.replace(/commit\n$/u, "abort\n")
      : input,
  stdio: ["pipe", "inherit", "inherit"],
});
if (result.status !== 0) process.exit(2);
writeFileSync(checkpoint, interruption);
process.exit(1);
