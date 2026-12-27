import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const barrier = JSON.parse(
  readFileSync(new URL("./barrier.json", import.meta.url), "utf8"),
);

// The parent and all nested Git calls share one monotonic deadline.
// A zero timeout disables Node's watchdog, so refuse late starts explicitly.
function remaining() {
  const ms = barrier.deadline - Number(process.hrtime.bigint() / 1_000_000n);
  if (!Number.isSafeInteger(ms) || ms <= 0) process.exit(124);
  return ms;
}

export function runGit(args, options) {
  const result = spawnSync(barrier.executable, args, {
    ...options,
    timeout: remaining(),
    killSignal: "SIGKILL",
  });
  if (result.error?.code === "ETIMEDOUT") process.exit(124);
  remaining();
  if (result.error || result.status === null) process.exit(2);
  return result.status;
}
