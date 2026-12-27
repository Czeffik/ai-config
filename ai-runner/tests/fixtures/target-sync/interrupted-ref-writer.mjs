import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const { executable, interruption, checkpoint } = JSON.parse(
  readFileSync(new URL("./barrier.json", import.meta.url), "utf8"),
);
const args = process.argv.slice(2);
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
