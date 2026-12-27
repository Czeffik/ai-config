import { spawn } from "node:child_process";
import { openSync } from "node:fs";

// The test holds the FIFO writer, so losing this wrapper cannot release Git.
const [git, fifo] = process.argv.slice(2);
const reader = spawn(git, ["hash-object", "--stdin"], {
  stdio: [openSync(fifo, "r"), "ignore", "inherit"],
});
reader.once("spawn", () => process.send(reader.pid));

// Simulate the wrapper ending independently of its owner and the Git reader.
process.once("message", (command) => {
  if (command === "exit") process.exit(0);
  process.kill(process.pid, "SIGKILL");
});
