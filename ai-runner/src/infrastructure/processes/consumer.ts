import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { same } from "../../domain/coordination/identity.js";
import {
  workerMessage,
  type DeliveryJob,
  type Epoch,
  type HandlerBinding,
  type LocalWork,
} from "../../interfaces/workers/protocol.js";

export type ProcessOutcome =
  | { kind: "completed"; work: LocalWork }
  | { kind: "failed" | "uncertain" | "handler-unavailable" };

function validateWorkerMessage(raw: unknown, epoch: Epoch) {
  const decoded = workerMessage.safeParse(raw);
  return decoded.success && same(decoded.data.epoch, epoch)
    ? decoded.data
    : null;
}

export function executeDelivery(
  options: Readonly<{
    home: string;
    epoch: Epoch;
    binding: HandlerBinding;
    job: DeliveryJob;
    execArgv: readonly string[];
    env: Readonly<NodeJS.ProcessEnv>;
    timeoutMs: number;
    graceMs: number;
    signal: AbortSignal;
    current: () => boolean;
  }>,
): Promise<ProcessOutcome> {
  const { epoch, job, signal } = options;
  if (signal.aborted || !options.current())
    return Promise.resolve({ kind: "failed" });

  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = fileURLToPath(
    new URL(`./consumer-entry.${extension}`, import.meta.url),
  );
  return new Promise((resolve) => {
    const child = fork(worker, [], {
      execArgv: [...options.execArgv],
      env: options.env,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let outcome: ProcessOutcome = { kind: "failed" };
    let ready = false;
    let result = false;
    let stopping = false;
    let exited = false;
    let closed = false;
    let escalation: NodeJS.Timeout | undefined;
    let confirmation: NodeJS.Timeout | undefined;

    function settle(value: ProcessOutcome) {
      clearTimeout(deadline);
      clearTimeout(escalation);
      clearTimeout(confirmation);
      signal.removeEventListener("abort", stop);
      resolve(value);
    }

    function stop() {
      if (stopping || closed) return;
      stopping = true;
      if (!exited) child.kill("SIGTERM");
      escalation = setTimeout(() => {
        if (!exited) child.kill("SIGKILL");
        confirmation = setTimeout(
          () => settle({ kind: "uncertain" }),
          options.graceMs,
        );
      }, options.graceMs);
    }
    const deadline = setTimeout(stop, options.timeoutMs);

    child.on("error", stop);
    child.once("exit", () => {
      exited = true;
    });
    child.once("close", (code) => {
      closed = true;
      settle(code === 0 && result && !stopping ? outcome : { kind: "failed" });
    });
    child.on("spawn", () => {
      if (stopping) return;
      child.send(
        {
          kind: "admit",
          epoch,
          home: options.home,
          binding: options.binding,
          environmentKeys: Object.keys(options.env).filter(
            (key) => options.env[key] !== undefined,
          ),
        },
        (error) => {
          if (error) stop();
        },
      );
    });
    child.on("message", (raw) => {
      if (stopping) return;
      const message = validateWorkerMessage(raw, epoch);
      if (!message || !options.current()) {
        stop();
        return;
      }
      if (message.kind === "ready" && !ready) {
        ready = true;
        child.send({ kind: "deliver", epoch, job }, (error) => {
          if (error) stop();
        });
      } else if (
        message.kind === "result" &&
        ready &&
        !result &&
        message.leaseId === job.leaseId
      ) {
        result = true;
        if (message.result.kind === "complete")
          outcome = { kind: "completed", work: message.result.work ?? {} };
        else outcome = { kind: message.result.kind };
      } else stop();
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}
