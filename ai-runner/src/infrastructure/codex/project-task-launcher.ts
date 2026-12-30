import { spawn } from "node:child_process";
import { rmSync } from "node:fs";

// The parent holds the IPC pipe for the lifetime of the reserved role turn.
// A crashed runner also closes that pipe. Reap the native group leader before
// exiting so the runner can distinguish a stopped group from uncertain exit.
const [authPath, executable, ...args] = process.argv.slice(2);
if (!process.connected || !executable || args[0] !== "exec") process.exit(1);

function removeScopedAuth() {
  if (!authPath) return;
  try {
    rmSync(authPath, { force: true });
  } catch {
    // Keep group teardown possible even if deleting the scoped token fails.
  }
}

const native = spawn(executable, args, { stdio: "inherit", detached: true });
function killNativeGroup() {
  if (native.pid === undefined) return false;
  try {
    process.kill(-native.pid, "SIGKILL");
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
function send(message: string | number) {
  if (process.connected) process.send?.(message, () => undefined);
}
process.on("disconnect", () => {
  removeScopedAuth();
  killNativeGroup();
});
process.on("message", (message) => {
  if (message === "stop") killNativeGroup();
});
native.once("spawn", () => send(native.pid!));
native.once("error", () => {
  if (native.pid === undefined) send("native-not-started");
});
native.once("close", (code, signal) => {
  if (killNativeGroup()) send("native-left-descendant");
  removeScopedAuth();
  process.exitCode = signal === null ? (code ?? 1) : 1;
  process.removeAllListeners("disconnect");
  if (process.connected) process.disconnect?.();
});
