import { spawn } from "node:child_process";

export type Interruption = "timeout" | "cancelled" | "output-limit";
export type ProcessResult =
  | {
      kind: "exited";
      code: number;
      stdout: Buffer;
      stderr: Buffer;
      bytes: number;
    }
  | { kind: Interruption | "process-error"; bytes: number };

export function interruption(deadline: number, signal?: AbortSignal) {
  if (signal?.aborted) return "cancelled";
  if (performance.now() >= deadline) return "timeout";
  return null;
}

export function runProcess(
  executable: string,
  argv: readonly string[],
  environment: NodeJS.ProcessEnv,
  options: Readonly<{
    deadline: number;
    outputBytes: number;
    signal?: AbortSignal;
    input?: Buffer;
  }>,
): Promise<ProcessResult> {
  const { deadline, outputBytes, signal, input } = options;
  const before = interruption(deadline, signal);
  if (before) return Promise.resolve({ kind: before, bytes: 0 });
  return new Promise((resolve) => {
    let problem: Interruption | "process-error" | null = null;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    const child = spawn(executable, argv, {
      env: environment,
      cwd: environment.HOME,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stop = (reason: NonNullable<typeof problem>) => {
      if (problem) return;
      problem = reason;
      child.kill("SIGKILL");
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const cancel = () => stop("cancelled");
    const timer = setTimeout(
      () => stop("timeout"),
      deadline - performance.now(),
    );
    signal?.addEventListener("abort", cancel, { once: true });
    const count = (content: Buffer, chunks: Buffer[]) => {
      if (problem) return;
      bytes += content.length;
      if (bytes > outputBytes) {
        stop("output-limit");
      } else {
        chunks.push(content);
      }
    };
    child.stdout.on("data", (chunk: Buffer) => count(chunk, stdout));
    child.stderr.on("data", (chunk: Buffer) => count(chunk, stderr));
    child.stdin.on("error", () => stop("process-error"));
    child.on("error", () => stop("process-error"));
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      const reason = problem ?? interruption(deadline, signal);
      resolve(
        reason || code === null
          ? { kind: reason ?? "process-error", bytes }
          : {
              kind: "exited",
              code,
              stdout: Buffer.concat(stdout),
              stderr: Buffer.concat(stderr),
              bytes,
            },
      );
    });
    child.stdin.end(input);
  });
}
