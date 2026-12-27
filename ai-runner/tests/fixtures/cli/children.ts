import { spawn, type ChildProcess } from "node:child_process";
import type { TestContext } from "vitest";

// A Vitest deadline signals cancellation but can leave the test body running.
// Keep this worker through the body's asynchronous cleanup on that path.
export function joinCleanup({ onTestFinished, task }: TestContext) {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  onTestFinished(() => done);
  return {
    deadline: performance.now() + task.timeout,
    [Symbol.dispose]: finish,
  };
}

// One scope per invocation. A spawn error can precede close. Keep ownership
// until the stdio handles close, even if a different command has already failed.
export function cliChildren(
  signal: AbortSignal,
  timeout: number,
  options: { cwd: string; env: NodeJS.ProcessEnv },
  release?: () => void,
) {
  const active = new Map<ChildProcess, number>();
  let interrupted = false;
  const results: Promise<unknown>[] = [];
  let stopping = false;
  let releaseError: unknown;
  function stop() {
    if (stopping) return;
    stopping = true;
    try {
      release?.();
    } catch (error) {
      releaseError = error;
    }
    for (const [child, grace] of active) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), grace);
      child.once("close", () => clearTimeout(force));
    }
  }
  signal.addEventListener("abort", stop, { once: true });

  return {
    run(args: string[], foreground?: { timeout: number; grace: number }) {
      signal.throwIfAborted();
      if (stopping) throw Error("CLI children are stopping");
      if (foreground && foreground.timeout <= 0)
        throw Error("Insufficient time before the foreground cleanup deadline");
      const child = spawn(process.execPath, args, {
        ...options,
        stdio: ["ignore", "pipe", "pipe"],
        ...(foreground ? {} : { timeout, killSignal: "SIGKILL" as const }),
      });
      active.set(child, foreground?.grace ?? 500);
      const result = new Promise<{
        code: number;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        let stdout = "";
        let stderr = "";
        let error: Error | undefined;
        // A live checker needs its own removal window after SIGTERM.
        const deadline =
          foreground &&
          setTimeout(() => {
            error = Error("CLI foreground exceeded its deadline");
            stop();
          }, foreground.timeout);
        child.on("error", (cause) => {
          error = cause;
        });
        child.once("close", (code, killedBy) => {
          clearTimeout(deadline);
          active.delete(child);
          if (foreground && (stopping || error || code !== 0))
            interrupted = true;
          if (error) reject(error);
          else if (code === null)
            reject(Error(`CLI stopped by ${killedBy}: ${stderr}`));
          else resolve({ code, stdout, stderr });
        });
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
          stderr += chunk;
        });
      });
      // A child can fail while its owner is checking the ledger.
      result.catch(stop);
      results.push(result);
      return result;
    },
    get interrupted() {
      return interrupted;
    },
    get running() {
      return active.size;
    },
    async [Symbol.asyncDispose]() {
      signal.removeEventListener("abort", stop);
      stop();
      await Promise.allSettled(results);
      if (releaseError) throw releaseError;
    },
  };
}
