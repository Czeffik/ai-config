import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsage, type TokenUsage } from "./protocol.js";

type Choice = Readonly<{ model: string; effort: string }>;

export function localArgs(choice: Choice) {
  return [
    "exec",
    "--ignore-user-config",
    "--ephemeral",
    "--skip-git-repo-check",
    "--json",
    "--sandbox",
    "read-only",
    "--model",
    choice.model,
    "-c",
    `model_reasoning_effort="${choice.effort}"`,
    "-c",
    'model_provider="openai"',
    "-c",
    'forced_login_method="chatgpt"',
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

// Local experiments never create production credentials, reservations or receipts.
export function runLocalCodex(
  choice: Choice,
  prompt: string,
  schema: Record<string, unknown>,
) {
  const cwd = mkdtempSync(join(tmpdir(), "ai-runner-codex-"));
  try {
    const env = { HOME: homedir(), PATH: "/usr/bin:/bin", TMPDIR: tmpdir() };
    const codex = join(homedir(), ".local/bin/codex");
    const options = {
      cwd,
      env,
      encoding: "utf8" as const,
      timeout: 10000,
      killSignal: "SIGKILL" as const,
      maxBuffer: 2 * 1024 * 1024,
    };
    const login = spawnSync(
      codex,
      ["-c", 'forced_login_method="chatgpt"', "login", "status"],
      options,
    );
    if (
      login.status !== 0 ||
      !/^Logged in using ChatGPT$/m.test(login.stderr + login.stdout)
    )
      throw Error(
        "ChatGPT login required. Check ~/.local/bin/codex login status.",
      );
    writeFileSync(join(cwd, "answer.json"), JSON.stringify(schema));
    const result = spawnSync(codex, localArgs(choice), {
      ...options,
      input: prompt,
      timeout: 240000,
    });
    const turn = decodeLocalTurn(result.stdout ?? "");
    return {
      ...turn,
      answer: result.status === 0 ? turn.answer : undefined,
      exit: result.status,
      signal: result.signal,
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
