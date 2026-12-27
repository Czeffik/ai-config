import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const [settingsFile, ...args] = process.argv.slice(2);
const {
  countdown,
  closed,
  ledger,
  docker,
  repository,
  fixtureHome,
  checkPhase,
  taskRef,
} = JSON.parse(readFileSync(settingsFile, "utf8"));

function record(pid, name) {
  appendFileSync(ledger, JSON.stringify({ pid, name }) + "\n");
}

function git(...args) {
  return new Promise((resolve, reject) => {
    // Record the child before releasing Git. EOF without permission is inert.
    const child = spawn(
      "/bin/sh",
      [
        "-c",
        'read -r permit && [ "$permit" = start ] && exec /usr/bin/git "$@"',
        "fixture-git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "maintenance.auto=false",
        ...args,
      ],
      {
        cwd: repository,
        env: {
          HOME: fixtureHome,
          PATH: "/usr/bin:/bin",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
        stdio: ["pipe", "ignore", "inherit"],
        timeout: 5000,
        killSignal: "SIGKILL",
      },
    );
    child.once("error", reject);
    child.once("close", (code, signal) =>
      code === 0
        ? resolve()
        : reject(new Error(`Fixture Git ${args[0]} failed: ${signal ?? code}`)),
    );
    child.stdin.on("error", reject);
    try {
      if (child.pid !== undefined) record(child.pid);
    } catch (error) {
      child.stdin.end();
      throw error;
    }
    child.stdin.end("start\n");
  });
}

record(process.pid);
if (existsSync(closed)) throw new Error("Moving-main fixture is closing");
if (args[4] === "container" && args[5] === "create") {
  const name = args[args.indexOf("--name", 6) + 1];
  if (
    !/^ai-runner-check-[a-f0-9]{40}-(probe|submitted)$/u.test(name) ||
    !args.includes(`ai-runner.check-owner=${name}`)
  )
    throw new Error("Missing check container ownership");
  record(process.pid, name);
  if (
    args.includes(`ai-runner.check-phase=${checkPhase}`) &&
    existsSync(countdown)
  ) {
    const remaining = Number(readFileSync(countdown, "utf8"));
    if (remaining === 2) {
      writeFileSync(countdown, "1");
    } else if (remaining === 1) {
      unlinkSync(countdown);
      writeFileSync(
        join(repository, "later-main.txt"),
        "Second main advance.\n",
      );
      await git("add", "later-main.txt");
      await git("commit", "-m", "Advance main during the offline check");
      if (taskRef) await git("update-ref", taskRef, "refs/heads/main");
    } else {
      throw new Error("Invalid moving-main countdown");
    }
  }
}

// The checker retains the same PID and pipes when Docker takes over.
process.execve(docker, [docker, ...args], process.env);
