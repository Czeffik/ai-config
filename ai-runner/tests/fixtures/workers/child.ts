import { fork, type Serializable } from "node:child_process";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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

// Only detached probes own their process group. A supervisor crash must
// still leave its worker alive for the custody checks.
function signalGroup(pid: number, signal: "SIGKILL" | 0) {
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

async function joinGroup(pid: number) {
  // Node's close event covers the wrapper, not Git inside spawnSync.
  const deadline = performance.now() + 400;
  while (signalGroup(pid, 0)) {
    if (performance.now() >= deadline)
      throw Error(`Fixture process group ${pid} did not exit`);
    await delay(5);
  }
}

/** One deadline covers startup, all IPC barriers and exit. Dispose before the home. */
export function forkFixture<Message, Command extends Serializable = never>(
  entry: URL,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    execArgv: string[];
    timeout: number;
  } & (
    | { ownProcessGroup?: false; signal?: AbortSignal }
    | { ownProcessGroup: true; signal?: never }
  ),
) {
  const { env, execArgv, timeout, signal } = options;
  signal?.throwIfAborted();
  const path = fileURLToPath(entry);
  const child = fork(path, args, {
    env,
    execArgv,
    signal,
    detached: options.ownProcessGroup ?? false,
    killSignal: "SIGKILL",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const name = basename(path);
  const group = options.ownProcessGroup ? child.pid : undefined;
  let failure: Error | undefined;
  // A peer can fail after our deadline fires but before Node reports exit.
  let stopping = false;
  const kill = () => {
    if (stopping || child.exitCode !== null || child.signalCode !== null)
      return;
    stopping = true;
    try {
      if (group && signalGroup(group, "SIGKILL")) return;
    } catch (error) {
      failure = error as Error;
    }
    child.kill("SIGKILL");
  };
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
  ).then(async (result) => {
    if (group) {
      try {
        await joinGroup(group);
      } catch (error) {
        failure = error as Error;
      }
    }
    return result;
  });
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
