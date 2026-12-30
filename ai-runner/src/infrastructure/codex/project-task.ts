import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TaskChoice, TaskTurn } from "../../domain/project-task.js";
import { chatGptExecutable, chatGptExecArgs } from "./chatgpt-exec.js";
import { permissionConfig } from "./policy.js";
import { eventSchema, parseUsage } from "./protocol.js";

const outputBytes = 2 * 1024 * 1024;
const stopGraceMs = 1000;
const unknownExit =
  "Could not confirm Codex exec and its tool processes stopped.";

export function taskLogin(): boolean {
  const { executable, env, loginArgs } = chatGptExecutable();
  const result = spawnSync(executable, loginArgs, {
    env,
    encoding: "utf8",
    timeout: 5000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024,
  });
  return (
    result.status === 0 &&
    result.signal === null &&
    result.error === undefined &&
    [result.stdout, result.stderr].some((stream) =>
      /^Logged in using ChatGPT\r?$/m.test(stream ?? ""),
    )
  );
}

function inlineToml(value: unknown): string {
  if (typeof value !== "object" || !value) return JSON.stringify(value);
  return `{${Object.entries(value)
    .map(([key, child]) => `${JSON.stringify(key)}=${inlineToml(child)}`)
    .join(",")}}`;
}

function taskArgs(cwd: string, choice: TaskChoice, schemaPath: string) {
  // The legacy sandbox flag would override the named read-only profile.
  const { features, ...policy } = permissionConfig(cwd, "read");
  return [
    ...chatGptExecArgs(choice, []),
    ...Object.entries(policy).flatMap(([key, value]) => [
      "-c",
      `${key}=${inlineToml(value)}`,
    ]),
    "-c",
    "allow_login_shell=false",
    ...[
      ...Object.keys(features),
      "image_generation",
      "shell_snapshot",
      "skill_mcp_dependency_install",
    ].flatMap((feature) => ["--disable", feature]),
    "--enable",
    "shell_tool",
    "--output-schema",
    schemaPath,
    "-",
  ];
}

function signalGroup(pid: number, signal: 0 | "SIGKILL") {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw Error(unknownExit);
  }
}

async function stopGroup(pid: number) {
  if (!signalGroup(pid, "SIGKILL")) return false;
  const deadline = performance.now() + stopGraceMs;
  while (signalGroup(pid, 0)) {
    if (performance.now() >= deadline) throw Error(unknownExit);
    await delay(20);
  }
  return true;
}

type StoppedExec = Readonly<{
  stdout: Buffer;
  diagnostic: string;
  error?: string;
}>;

function runTurn(
  cwd: string,
  args: string[],
  prompt: string,
  timeoutSeconds: number,
) {
  const { executable, env } = chatGptExecutable();
  const child = spawn(executable, args, { cwd, env, detached: true });
  return new Promise<StoppedExec>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let total = 0;
    let inputFailed = false;
    let exitUncertain = false;
    let error: string | undefined;
    let stopDeadline: NodeJS.Timeout | undefined;
    const deadline = setTimeout(
      () => stop("Codex exec timed out."),
      timeoutSeconds * 1000,
    );

    function uncertain() {
      exitUncertain = true;
      clearTimeout(deadline);
      clearTimeout(stopDeadline);
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      reject(Error(unknownExit));
    }

    function stop(reason: string) {
      if (error) return;
      error = reason;
      try {
        if (child.pid !== undefined) signalGroup(child.pid, "SIGKILL");
        stopDeadline = setTimeout(uncertain, stopGraceMs);
      } catch {
        uncertain();
      }
    }

    function receive(chunk: Buffer, stream: Buffer[]) {
      const remaining = outputBytes - total;
      if (remaining === 0 && error) return;
      if (remaining > 0) stream.push(chunk.subarray(0, remaining));
      total = Math.min(outputBytes, total + chunk.length);
      if (chunk.length > remaining)
        stop("Codex exec exceeded its output limit.");
    }

    child.stdout.on("data", (chunk: Buffer) => receive(chunk, stdout));
    child.stderr.on("data", (chunk: Buffer) => receive(chunk, stderr));
    child.on("error", () => {
      if (child.pid !== undefined) stop("Codex exec failed.");
    });
    child.stdin.on("error", () => {
      inputFailed = true;
    });
    child.once("close", async (code, signal) => {
      if (exitUncertain) return;
      clearTimeout(deadline);
      clearTimeout(stopDeadline);
      const pid = child.pid;
      try {
        if (pid === undefined) error = "Codex exec could not start.";
        else if (await stopGroup(pid))
          error ??= "Codex exec left a tool process running.";
        if (code !== 0 || signal !== null) error ??= "Codex exec failed.";
        if (inputFailed) error ??= "Codex exec did not receive its input.";
        resolve({
          stdout: Buffer.concat(stdout),
          diagnostic: Buffer.concat(stderr).toString("utf8"),
          ...(error ? { error } : {}),
        });
      } catch {
        uncertain();
      }
    });
    child.stdin.end(prompt);
  });
}

function diagnosticError(raw: string) {
  if (
    /unknown configuration field|invalid configuration|unexpected argument|unknown feature/i.test(
      raw,
    )
  ) {
    return "Codex exec rejected its arguments or isolation configuration.";
  }
  if (
    /\bmodel\b[^.\r\n]{0,160}\b(?:not supported|unsupported|not available|does not exist)\b|\binvalid (?:model|reasoning[_ -]effort)\b/i.test(
      raw,
    )
  ) {
    return "Codex exec rejected the selected model or reasoning effort.";
  }
  if (
    /\b(?:log in|login required|not logged in|authentication failed|unauthorized)\b/i.test(
      raw,
    )
  ) {
    return "Codex exec could not use the ChatGPT login.";
  }
  return undefined;
}

function decodeTurn({ stdout, diagnostic, error }: StoppedExec): TaskTurn {
  let stream: string;
  try {
    stream = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
  } catch {
    return {
      sessionId: null,
      usage: null,
      answer: undefined,
      error: error ?? "Codex exec returned invalid output.",
    };
  }
  let sessionId: string | null = null;
  let usage: TaskTurn["usage"] = null;
  let message: string | undefined;
  let completed = 0;
  let threadEvents = 0;
  let providerError: string | undefined;
  let malformed = false;
  for (const line of stream.trim().split("\n")) {
    try {
      const event = eventSchema.parse(JSON.parse(line));
      if (completed) malformed = true;
      switch (event.type) {
        case "thread.started":
          if (
            ++threadEvents === 1 &&
            /^[A-Za-z0-9_-]{1,128}$/.test(event.thread_id)
          ) {
            sessionId = event.thread_id;
          } else {
            malformed = true;
            sessionId = null;
          }
          break;
        case "turn.started":
          break;
        case "item.started":
        case "item.updated":
        case "item.completed":
          if (event.item.type === "agent_message") {
            if (
              event.type === "item.completed" &&
              (event.item.phase === undefined ||
                event.item.phase === "final_answer")
            ) {
              if (typeof event.item.text === "string")
                message = event.item.text;
              else malformed = true;
            }
          } else if (
            !["reasoning", "command_execution", "todo_list"].includes(
              event.item.type,
            )
          )
            malformed = true;
          break;
        case "turn.completed": {
          completed++;
          const parsed = parseUsage(event.usage);
          if (!parsed.valid) malformed = true;
          const counts = parsed.valid && completed === 1 ? parsed.usage : null;
          usage = counts && {
            inputTokens: counts.inputTokens,
            cachedInputTokens: counts.cachedInputTokens,
            outputTokens: counts.outputTokens,
            reasoningOutputTokens: counts.reasoningOutputTokens,
          };
          break;
        }
        case "turn.failed":
        case "error":
          providerError ??= diagnosticError(
            event.type === "turn.failed" ? event.error.message : event.message,
          );
          malformed = true;
      }
    } catch {
      malformed = true;
    }
  }
  if (
    !error &&
    !malformed &&
    sessionId !== null &&
    completed === 1 &&
    message
  ) {
    try {
      return { sessionId, usage, answer: JSON.parse(message) };
    } catch {
      /* Usage is independent of the structured response. */
    }
  }
  const failure =
    error && error !== "Codex exec failed."
      ? error
      : (providerError ?? diagnosticError(diagnostic) ?? error);
  return {
    sessionId,
    usage,
    answer: undefined,
    error: failure ?? "Codex exec returned invalid output.",
  };
}

export async function taskTurn(
  cwd: string,
  choice: TaskChoice,
  prompt: string,
  schema: Record<string, unknown>,
  timeoutSeconds: number,
): Promise<TaskTurn> {
  let scratch: string | undefined;
  let args: string[];
  let directory: string;
  try {
    directory = await realpath(cwd);
    scratch = await mkdtemp(join(tmpdir(), "ai-runner-task-codex-"));
    const schemaPath = join(scratch, "answer.json");
    await writeFile(schemaPath, JSON.stringify(schema), {
      flag: "wx",
      mode: 0o600,
    });
    args = taskArgs(directory, choice, schemaPath);
  } catch {
    if (scratch)
      await rm(scratch, { recursive: true, force: true }).catch(
        () => undefined,
      );
    return {
      sessionId: null,
      usage: null,
      answer: undefined,
      error: "Could not prepare Codex exec.",
    };
  }
  const stopped = await runTurn(directory, args, prompt, timeoutSeconds);
  const result = decodeTurn(stopped);
  try {
    await rm(scratch, { recursive: true, force: true });
  } catch {
    return {
      ...result,
      answer: undefined,
      error: "Could not remove the private Codex schema.",
    };
  }
  return result;
}
