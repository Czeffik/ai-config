import { readFileSync, writeFileSync } from "node:fs";
import { barrier, runGit } from "./writer-git.mjs";

const { interruption, checkpoint } = barrier;
const args = process.argv.slice(2);
const input = readFileSync(0, "utf8");
if (!input.endsWith("prepare\ncommit\n")) process.exit(2);
const result = runGit(args, {
  input:
    interruption === "after-prepare"
      ? input.replace(/commit\n$/u, "abort\n")
      : input,
  stdio: ["pipe", "inherit", "inherit"],
});
if (result !== 0) process.exit(2);
writeFileSync(checkpoint, interruption);
process.exit(1);
