import { spawn } from "node:child_process";
import { openSync } from "node:fs";

// The test holds the FIFO writer, so losing this wrapper cannot release Git.
const [git, fifo] = process.argv.slice(2);
const reader = spawn(git, ["hash-object", "--stdin"], {
  stdio: [openSync(fifo, "r"), "ignore", "inherit"],
});
reader.once("spawn", () => process.send(reader.pid));
