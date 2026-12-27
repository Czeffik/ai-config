import { fork, type Serializable } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "vitest";
import { joinCleanup } from "../cli/children.js";

// Start before setup. Reserve three seconds for child escalation, both custody
// checks and workspace disposal, even if readiness already succeeded.
export function workerCase(context: TestContext) {
  const signal = AbortSignal.any([
    context.signal,
    AbortSignal.timeout(context.task.timeout - 3_000),
  ]);
  return {
    ...joinCleanup(context),
    signal,
    within(ms: number) {
      return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
    },
  };
}

/** One deadline covers startup, all IPC barriers and exit. Dispose before the home. */
export function forkFixture<Message, Command extends Serializable = never>(
  entry: URL,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    execArgv: string[];
    timeout: number;
    signal?: AbortSignal;
  },
) {
  const { env, execArgv, timeout, signal } = options;
  signal?.throwIfAborted();
  const path = fileURLToPath(entry);
  const child = fork(path, args, {
    env,
    execArgv,
    signal,
    killSignal: "SIGKILL",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const name = basename(path);
  const kill = () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  };
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure ??= error;
  });
  const timer = setTimeout(() => {
    failure ??= Error(`${name} exceeded ${timeout} ms`);
    kill();
  }, timeout);
  const closed = new Promise<[number | null, NodeJS.Signals | null]>(
    (resolve) =>
      child.once("close", (code, killedBy) => {
        clearTimeout(timer);
        resolve([code, killedBy]);
      }),
  );
  // Report timer and spawn errors once, even when disposal follows a failed wait.
  function checkFailure() {
    if (!failure) return;
    const error = failure;
    failure = undefined;
    throw error;
  }
  async function stop() {
    kill();
    await closed;
    checkFailure();
  }
  return {
    pid: child.pid,
    closed,
    stop,
    [Symbol.asyncDispose]: stop,
    send(command: Command) {
      child.send(command);
    },
    async receive(command?: Command) {
      const result = await new Promise<
        { message: Message } | { exit: string | number | null }
      >((resolve) => {
        const reply = (message: Message) => resolve({ message });
        child.once("message", reply);
        void closed.then(([code, signal]) => {
          child.off("message", reply);
          resolve({ exit: signal ?? code });
        });
        if (command !== undefined) child.send(command);
      });
      if ("message" in result) return result.message;
      checkFailure();
      throw Error(`${name} closed before IPC response (${result.exit})`);
    },
  };
}
