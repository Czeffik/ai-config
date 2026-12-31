import { spawn } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { TaskChoice, TaskTurn } from "../../domain/project-task.js";
import { safeInventory, validateScope } from "../git/files.js";
import { chatGptExecArgs } from "./chatgpt-exec.js";
import { permissionConfig } from "./policy.js";
import { nativeTaskLaunch } from "./project-task-runtime.js";
import { eventSchema, parseUsage } from "./protocol.js";
export { taskLogin } from "./project-task-runtime.js";

const outputBytes = 2 * 1024 * 1024;
const stopGraceMs = 1000;
const unknownExit =
  "Could not confirm Codex exec and its tool processes stopped.";
const leftoverProcessError = "Codex exec left a tool process running.";
const responseSchemaError = "Codex exec response schema was rejected.";

function inlineToml(value: unknown): string {
  if (typeof value !== "object" || !value) return JSON.stringify(value);
  return `{${Object.entries(value)
    .map(([key, child]) => `${JSON.stringify(key)}=${inlineToml(child)}`)
    .join(",")}}`;
}

type LocalLaunch = Readonly<{
  executable: string;
  env: NodeJS.ProcessEnv;
  loopbackResponses?: string;
  authPath?: string;
}>;

function taskArgs(
  cwd: string,
  choice: TaskChoice,
  schemaPath: string,
  catalogPath: string,
  writableFiles: readonly string[],
  loopbackResponses?: string,
) {
  const { features, ...policy } = permissionConfig(cwd, writableFiles);
  return [
    ...chatGptExecArgs(choice),
    "-c",
    `model_catalog_json=${JSON.stringify(catalogPath)}`,
    "-c",
    `log_dir=${JSON.stringify(join(dirname(schemaPath), "logs"))}`,
    "-c",
    `sqlite_home=${JSON.stringify(join(dirname(schemaPath), "state"))}`,
    "-c",
    'cli_auth_credentials_store="file"',
    ...(loopbackResponses === undefined
      ? []
      : [
          "-c",
          'model_provider="runner_fixture"',
          "-c",
          `model_providers.runner_fixture=${inlineToml({
            name: "Synthetic loopback fixture",
            base_url: loopbackResponses,
            wire_api: "responses",
            request_max_retries: 0,
            stream_max_retries: 0,
            supports_websockets: false,
          })}`,
        ]),
    ...Object.entries(policy).flatMap(([key, value]) => [
      "-c",
      `${key}=${inlineToml(value)}`,
    ]),
    "-c",
    "allow_login_shell=false",
    "-c",
    "check_for_update_on_startup=false",
    "-c",
    "analytics.enabled=false",
    "-c",
    "feedback.enabled=false",
    "-c",
    "suppress_unstable_features_warning=true",
    ...[
      ...Object.keys(features),
      "image_generation",
      "shell_snapshot",
      "skill_mcp_dependency_install",
      "shell_tool",
      "view_image",
      "goals",
      "code_mode",
      "code_mode_host",
      "browser_use",
      "daemon_auto_start",
      "daemon_updates",
      "statsig_gates",
      "incremental_tools",
      "incremental_exec_tools",
      "incremental_tools_legacy",
      "defer_async_user_messaging",
      "send_message_to_user_async",
      "default_mode_request_user_input",
    ].flatMap((feature) => ["--disable", feature]),
    "--enable",
    "skip_host_skill_discovery",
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
  { executable, env, authPath }: LocalLaunch,
  cwd: string,
  args: string[],
  prompt: string,
  timeoutSeconds: number,
) {
  const launcher = fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts")
        ? "./project-task-launcher.ts"
        : "./project-task-launcher.js",
      import.meta.url,
    ),
  );
  const child = spawn(
    process.execPath,
    [launcher, authPath ?? "", executable, ...args],
    {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    },
  );
  const input = child.stdin!;
  const output = child.stdout!;
  const diagnostics = child.stderr!;
  return new Promise<StoppedExec>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let total = 0;
    let inputFailed = false;
    let nativeNotStarted = false;
    let nativePid: number | undefined;
    let leftDescendant = false;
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
      input.destroy();
      output.destroy();
      diagnostics.destroy();
      if (child.connected) child.disconnect();
      process.removeListener("SIGTERM", interrupted);
      process.removeListener("SIGINT", interrupted);
      child.unref();
      reject(Error(unknownExit));
    }

    function interrupted() {
      stop("Codex exec was interrupted.");
    }

    function stop(reason: string) {
      if (error) return;
      error = reason;
      try {
        if (child.connected) child.send("stop", () => undefined);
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

    output.on("data", (chunk: Buffer) => receive(chunk, stdout));
    diagnostics.on("data", (chunk: Buffer) => receive(chunk, stderr));
    child.on("message", (message) => {
      if (message === "native-not-started") nativeNotStarted = true;
      if (message === "native-left-descendant") leftDescendant = true;
      if (
        typeof message === "number" &&
        Number.isSafeInteger(message) &&
        message > 0
      )
        nativePid = message;
    });
    child.on("error", () => {
      if (child.pid !== undefined) stop("Codex exec failed.");
    });
    input.on("error", () => {
      inputFailed = true;
    });
    child.once("close", async (code, signal) => {
      if (exitUncertain) return;
      clearTimeout(deadline);
      clearTimeout(stopDeadline);
      process.removeListener("SIGTERM", interrupted);
      process.removeListener("SIGINT", interrupted);
      const pid = child.pid;
      try {
        if (pid !== undefined && (await stopGroup(pid)))
          error ??= leftoverProcessError;
        if (
          (nativePid !== undefined && (await stopGroup(nativePid))) ||
          leftDescendant
        )
          error ??= leftoverProcessError;
        if (pid !== undefined && nativePid === undefined && !nativeNotStarted)
          throw Error(unknownExit);
        if (pid === undefined || nativeNotStarted)
          error ??= "Codex exec could not start.";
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
    process.once("SIGTERM", interrupted);
    process.once("SIGINT", interrupted);
    input.end(prompt);
  });
}

function diagnosticError(raw: string) {
  if (/"code"\s*:\s*"invalid_json_schema"/.test(raw))
    return responseSchemaError;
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

const fileChange = z.object({
  type: z.literal("file_change"),
  changes: z
    .array(
      z.object({
        path: z.string().min(1),
        kind: z.enum(["add", "delete", "update"]),
      }),
    )
    .nonempty(),
  status: z.enum(["in_progress", "completed", "failed"]),
});

function trackFileChanges(directory: string, writableFiles: readonly string[]) {
  const active = new Map<string, string>();
  const finished = new Set<string>();

  function validateFileChange(item: unknown) {
    const change = fileChange.safeParse(item);
    if (!change.success) return null;
    const authorized = change.data.changes.every(({ path }) =>
      writableFiles.includes(isAbsolute(path) ? path : `${directory}/${path}`),
    );
    return authorized ? change.data : null;
  }

  function observe(
    type: "item.started" | "item.updated" | "item.completed",
    id: string,
    item: unknown,
  ) {
    const change = validateFileChange(item);
    if (!change) return false;
    const { changes, status } = change;
    const signature = JSON.stringify(changes);
    if (type === "item.started") {
      if (status !== "in_progress" || active.has(id) || finished.has(id))
        return false;
      active.set(id, signature);
      return true;
    }
    if (
      type !== "item.completed" ||
      status === "in_progress" ||
      active.get(id) !== signature
    )
      return false;
    active.delete(id);
    finished.add(id);
    return status === "completed";
  }

  return { observe, settled: () => active.size === 0 };
}

function decodeTurn(
  { stdout, diagnostic, error }: StoppedExec,
  directory: string,
  writableFiles: readonly string[],
): TaskTurn {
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
  let turnEvents = 0;
  const fileChanges = trackFileChanges(directory, writableFiles);
  let providerError: string | undefined;
  let malformed = false;
  for (const line of stream.trim().split("\n")) {
    try {
      const raw = JSON.parse(line);
      const event = eventSchema.parse(raw);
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
          if (++turnEvents !== 1 || threadEvents !== 1) malformed = true;
          break;
        case "item.started":
        case "item.updated":
        case "item.completed":
          if (turnEvents !== 1) malformed = true;
          if (event.item.type === "agent_message") {
            if (
              event.type === "item.completed" &&
              (event.item.phase === undefined ||
                event.item.phase === "final_answer")
            ) {
              if (message === undefined && typeof event.item.text === "string")
                message = event.item.text;
              else malformed = true;
            }
          } else if (event.item.type === "file_change") {
            if (!fileChanges.observe(event.type, event.item.id, raw.item))
              malformed = true;
          } else if (!["reasoning", "todo_list"].includes(event.item.type)) {
            malformed = true;
          }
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
    turnEvents === 1 &&
    completed === 1 &&
    fileChanges.settled() &&
    message
  ) {
    try {
      return { sessionId, usage, answer: JSON.parse(message) };
    } catch {
      /* Usage is independent of the structured response. */
    }
  }
  const reportedError = providerError ?? diagnosticError(diagnostic);
  let failure =
    error && error !== "Codex exec failed." ? error : (reportedError ?? error);
  if (error === leftoverProcessError && reportedError === responseSchemaError)
    failure = `${reportedError} ${error}`;
  return {
    sessionId,
    usage,
    answer: undefined,
    error: failure ?? "Codex exec returned invalid output.",
  };
}

async function exactWritableFiles(directory: string, paths: readonly string[]) {
  validateScope(paths);
  safeInventory(paths);
  if (
    new Set(paths).size !== paths.length ||
    paths.some((path) => path.endsWith("/"))
  ) {
    throw Error("Expected unique exact writable files.");
  }
  return Promise.all(
    paths.map(async (path) => {
      const file = join(directory, path);
      const parent = dirname(file);
      if (
        relative(directory, file) !== path ||
        (await realpath(parent)) !== parent
      ) {
        throw Error("Unsafe writable path.");
      }
      const entry = await lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (
        entry &&
        (!entry.isFile() ||
          entry.nlink !== 1 ||
          (await realpath(file)) !== file)
      ) {
        throw Error("Unsafe writable file.");
      }
      return file;
    }),
  );
}

function noTurn(error: string): TaskTurn {
  return { sessionId: null, usage: null, answer: undefined, error };
}

async function removePrivateScratch(scratch: string): Promise<void> {
  try {
    await rm(scratch, { recursive: true, force: true });
  } catch {
    throw Error("Could not confirm Codex exec scratch cleanup.");
  }
}

async function isolatedTurn(
  offline: LocalLaunch | undefined,
  cwd: string,
  choice: TaskChoice,
  prompt: string,
  schema: Record<string, unknown>,
  timeoutSeconds: number,
  writablePaths?: readonly string[],
): Promise<TaskTurn> {
  let scratch: string | undefined;
  let args: string[];
  let directory: string;
  let writableFiles: readonly string[];
  let launch: LocalLaunch;
  let setupFailure = "Could not prepare Codex exec.";
  try {
    directory = await realpath(cwd);
    writableFiles =
      writablePaths === undefined
        ? []
        : await exactWritableFiles(directory, writablePaths);
    if (offline) {
      scratch = await mkdtemp(join(tmpdir(), "ai-runner-task-codex-"));
    } else {
      const reservedScratch = `${directory}-codex`;
      await mkdir(reservedScratch, { mode: 0o700 });
      scratch = reservedScratch;
    }
    setupFailure =
      "Pinned Codex isolation or the private ChatGPT file login is unavailable.";
    const prepared = offline ?? (await nativeTaskLaunch(scratch));
    if (!prepared) throw Error(setupFailure);
    launch = prepared;
    setupFailure = "Could not prepare Codex exec.";
    const schemaPath = join(scratch, "answer.json");
    await writeFile(schemaPath, JSON.stringify(schema), {
      flag: "wx",
      mode: 0o600,
    });
    const catalogPath = join(scratch, "catalog.json");
    // The pinned catalogue otherwise routes newer models through a general
    // JavaScript host. Select direct native tools without changing model ID.
    await writeFile(
      catalogPath,
      JSON.stringify({
        models: [
          {
            slug: choice.model,
            display_name: choice.model,
            description: "Project task model",
            support_verbosity: false,
            supports_parallel_tool_calls: false,
            context_window: 128000,
            max_context_window: 128000,
            ...(writableFiles.length > 0
              ? { apply_patch_tool_type: "freeform" }
              : {}),
            truncation_policy: { mode: "tokens", limit: 10000 },
            supported_reasoning_levels: [],
            shell_type: "disabled",
            visibility: "hide",
            minimal_client_version: "0.180.0",
            supported_in_api: true,
            priority: 1,
            base_instructions:
              "Follow the assigned project task and scoped role instructions.",
            experimental_supported_tools: [],
            deferred_message_user_tools: false,
            include_skills_usage_instructions: false,
            include_plugin_usage_instructions: false,
            include_apps_usage_instructions: false,
            node_repl_disabled: true,
            tool_mode: null,
          },
        ],
      }),
      { flag: "wx", mode: 0o600 },
    );
    args = taskArgs(
      directory,
      choice,
      schemaPath,
      catalogPath,
      writableFiles,
      launch.loopbackResponses,
    );
  } catch {
    if (scratch) await removePrivateScratch(scratch);
    return noTurn(setupFailure);
  }
  const stopped = await runTurn(
    launch,
    directory,
    args,
    prompt,
    timeoutSeconds,
  ).catch(async (error: unknown) => {
    if (launch.authPath)
      await rm(launch.authPath, { force: true }).catch(() => undefined);
    throw error;
  });
  await removePrivateScratch(scratch);
  return decodeTurn(stopped, directory, writableFiles);
}

export async function taskTurn(
  cwd: string,
  choice: TaskChoice,
  prompt: string,
  schema: Record<string, unknown>,
  timeoutSeconds: number,
  writablePaths?: readonly string[],
): Promise<TaskTurn> {
  return isolatedTurn(
    undefined,
    cwd,
    choice,
    prompt,
    schema,
    timeoutSeconds,
    writablePaths,
  );
}

/** Test integration only. The public task workflow never selects this transport. */
export function createOfflineTaskTurn(
  executable: string,
  home: string,
  loopbackResponses?: string,
) {
  if (
    !isAbsolute(executable) ||
    !isAbsolute(home) ||
    (loopbackResponses !== undefined &&
      !/^http:\/\/127\.0\.0\.1:[1-9]\d*\/v1$/.test(loopbackResponses))
  ) {
    throw Error(
      "Expected an absolute offline fixture and local Responses endpoint.",
    );
  }
  const launch = {
    executable,
    env: {
      HOME: home,
      CODEX_HOME: join(home, ".codex"),
      PATH: "/usr/bin:/bin",
      TMPDIR: join(home, "tmp"),
      ...(loopbackResponses === undefined
        ? {}
        : {
            HTTP_PROXY: "http://127.0.0.1:0",
            HTTPS_PROXY: "http://127.0.0.1:0",
            ALL_PROXY: "http://127.0.0.1:0",
            NO_PROXY: "127.0.0.1",
          }),
    },
    ...(loopbackResponses === undefined ? {} : { loopbackResponses }),
  };
  return (...args: Parameters<typeof taskTurn>) =>
    isolatedTurn(launch, ...args);
}
