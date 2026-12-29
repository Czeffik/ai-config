import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsage, type TokenUsage } from "./protocol.js";

type Choice = Readonly<{ model: string; effort?: string }>;

export function localChatGpt() {
  const home = homedir();
  return {
    executable: join(home, ".local/bin/codex"),
    env: { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: tmpdir() },
    loginArgs: ["-c", 'forced_login_method="chatgpt"', "login", "status"],
  };
}

export function localExecArgs(choice: Choice, sandbox: readonly string[]) {
  return [
    "exec",
    "--ignore-user-config",
    "--ephemeral",
    "--skip-git-repo-check",
    "--json",
    ...sandbox,
    "--model",
    choice.model,
    ...(choice.effort === undefined
      ? []
      : ["-c", `model_reasoning_effort="${choice.effort}"`]),
    "-c",
    'model_provider="openai"',
    "-c",
    'forced_login_method="chatgpt"',
  ];
}

export function localArgs(choice: Choice) {
  return [
    ...localExecArgs(choice, ["--sandbox", "read-only"]),
    "-c",
    'web_search="disabled"',
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    'approval_policy="never"',
    ...[
      "shell_tool",
      "apps",
      "plugins",
      "multi_agent",
      "multi_agent_v2",
      "image_generation",
    ].flatMap((feature) => ["--disable", feature]),
    "--output-schema",
    "answer.json",
    "-",
  ];
}

export function decodeLocalTurn(stream: string) {
  let usage: TokenUsage | null = null;
  let message: string | undefined;
  let completed = 0;
  let failed = false;
  let sessionId: string | null = null;
  for (const line of stream.trim().split("\n")) {
    try {
      const event = JSON.parse(line);
      switch (event.type) {
        case "thread.started":
          sessionId = event.thread_id;
          break;
        case "turn.started":
          break;
        case "item.started":
        case "item.updated":
        case "item.completed":
          if (event.item.type === "agent_message") {
            if (event.type === "item.completed") message = event.item.text;
          } else if (event.item.type !== "reasoning") failed = true;
          break;
        case "turn.completed": {
          completed++;
          const parsed = parseUsage(event.usage);
          usage = parsed.valid && completed === 1 ? parsed.usage : null;
          break;
        }
        default:
          failed = true;
      }
    } catch {
      failed = true;
    }
  }
  let answer: unknown;
  if (!failed && completed === 1 && message) {
    try {
      answer = JSON.parse(message);
    } catch {
      /* Keep the stopped turn's counters. */
    }
  }
  return { usage, sessionId, answer };
}

function exitedCleanly({
  status,
  signal,
  error,
}: Pick<SpawnSyncReturns<string>, "status" | "signal" | "error">) {
  return status === 0 && signal === null && error === undefined;
}

export function decodeLocalExec(result: {
  pid: number;
  error?: Error;
  stdout: string | null;
  status: number | null;
  signal: NodeJS.Signals | null;
}) {
  const code =
    result.error && "code" in result.error ? result.error.code : null;
  if (
    result.pid === 0 &&
    result.status === null &&
    result.signal === null &&
    (code === "ENOENT" || code === "EACCES" || code === "ENOTDIR")
  )
    return {
      kind: "not-started",
      reason: `Codex exec could not create a child process (${code}).`,
    } as const;

  const turn = decodeLocalTurn(result.stdout ?? "");
  return {
    kind: "observed",
    ...turn,
    answer: exitedCleanly(result) ? turn.answer : undefined,
    exit: result.status,
    signal: result.signal,
  } as const;
}

function prepareLocalCodex(
  cwd: string,
  choice: Choice,
  prompt: string,
  schema: Record<string, unknown>,
) {
  const { executable, env, loginArgs } = localChatGpt();
  const options = {
    cwd,
    env,
    encoding: "utf8" as const,
    timeout: 10000,
    killSignal: "SIGKILL" as const,
    maxBuffer: 2 * 1024 * 1024,
  };
  const login = spawnSync(executable, loginArgs, options);
  if (
    !exitedCleanly(login) ||
    !/^Logged in using ChatGPT$/m.test(login.stderr + login.stdout)
  )
    throw Error(
      "ChatGPT login required. Check ~/.local/bin/codex login status.",
    );
  writeFileSync(join(cwd, "answer.json"), JSON.stringify(schema));
  const args = localArgs(choice);
  const execOptions = { ...options, input: prompt, timeout: 240000 };
  return () => decodeLocalExec(spawnSync(executable, args, execOptions));
}

// Preparation can take time. Admission must be the last step before exec.
export function runLocalCodex(
  choice: Choice,
  prompt: string,
  schema: Record<string, unknown>,
  admit: () => boolean,
  prepare = prepareLocalCodex,
) {
  const cwd = mkdtempSync(join(tmpdir(), "ai-runner-codex-"));
  try {
    const launch = prepare(cwd, choice, prompt, schema);
    return admit() ? launch() : null;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
