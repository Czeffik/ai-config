import {
  closeSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isatty } from "node:tty";
import { validInstruction } from "../../domain/project-task.js";
import { CliError, decode } from "../../interfaces/cli/cli.js";
import {
  decodeOperatorRequest,
  operatorContract,
  validateOperatorResponse,
  type OperatorEffect,
  type OperatorInspection,
  type OperatorLaunch,
  type OperatorRequest,
  type OperatorResponse,
} from "../../interfaces/cli/task-operator-contract.js";
import { configuration, projectCommand } from "./project.js";
import {
  assertOperatorInputs,
  assertOperatorTask,
  observeOperatorIdentity,
  type OperatorBinding,
} from "./project-operator-binding.js";
import {
  canonicalProjectHome,
  loadTask,
  projectDirectory,
} from "./project-state.js";
import { projectHead } from "./project-workspace.js";
import { hash, isInside, normalizedHome } from "./repository.js";

function invalidJson(): never {
  throw new CliError(
    "usage",
    "Send one UTF-8 JSON request up to 64 KiB with unique field names.",
    2,
  );
}

function uniqueJsonKeys(input: string) {
  const tokens = input.match(/"(?:[^"\\]|\\.)*"|[{}:]/gsu) ?? [];
  const objects: Set<string>[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (token.startsWith('"') && tokens[index + 1] === ":") {
      const key = JSON.parse(token) as string;
      if (objects.at(-1)?.has(key)) invalidJson();
      objects.at(-1)?.add(key);
    }
  }
}

async function readRequest() {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > 64 * 1024) invalidJson();
    chunks.push(chunk);
  }
  let input: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    input = JSON.parse(text) as unknown;
    uniqueJsonKeys(text);
  } catch {
    invalidJson();
  }
  return decodeOperatorRequest(input);
}

function exactPath(path: string, file: boolean) {
  try {
    const info = lstatSync(path);
    if (
      realpathSync(path) === path &&
      (file ? info.isFile() : info.isDirectory())
    )
      return path;
  } catch {
    // Use the same error for an absent path and an unsafe path.
  }
  throw new CliError(
    "preflight",
    `Use the exact existing canonical ${file ? "recipe file" : "project directory"}.`,
  );
}

function selectTarget(
  request: Exclude<OperatorRequest, { operation: "help" }>,
  launcherRoot: string,
) {
  const project = exactPath(request.project, false);
  if (isInside(project, launcherRoot) || isInside(launcherRoot, project))
    throw new CliError(
      "wrong-project",
      "Keep the target project separate from the trusted launcher checkout.",
    );
  const chosen = request.home ?? join(homedir(), ".ai-runner-projects");
  const home = canonicalProjectHome(normalizedHome(chosen));
  if (
    home !== chosen ||
    isInside(home, launcherRoot) ||
    isInside(launcherRoot, home)
  )
    throw new CliError(
      "store",
      "Use the canonical private task home outside the launcher checkout.",
    );
  const store = projectDirectory(home, false, project);
  const config =
    "config" in request && request.config
      ? exactPath(request.config, true)
      : undefined;
  return { project, home, store, config };
}

function taskArgv(
  request: Exclude<OperatorRequest, { operation: "help" }>,
  home: string,
) {
  const { operation } = request;
  const argv = ["--json", "--home", home, "task", operation];
  if (operation === "preview") argv.push("--recipe");
  if (request.operation !== "preview" && "task" in request)
    argv.push(request.task);
  if ("text" in request) {
    if (!validInstruction(request.text) || request.text.startsWith("-"))
      throw new CliError(
        "usage",
        "Supply a nonempty task description without credentials or a leading option.",
        2,
      );
    argv.push(request.text);
  }
  if ("config" in request && request.config)
    argv.push("--config", request.config);
  if (operation === "revise" || operation === "approve")
    argv.push("--ref", request.expect.ref);
  if (operation === "accept") argv.push("--ref", request.expect.head);
  if (
    operation === "plan" ||
    operation === "revise" ||
    operation === "execute" ||
    operation === "resume"
  )
    argv.push("--live");
  if (operation === "execute" || operation === "resume")
    argv.push("--trust-project");
  return argv;
}

function exactEffect(
  request: OperatorEffect,
  target: ReturnType<typeof selectTarget>,
) {
  const { project, home, config, store } = target;
  const bound = Object.freeze({ ...request, project, home });
  if (bound.operation === "plan") {
    const identity = observeOperatorIdentity(bound, home);
    const base = projectHead(project);
    const settings = configuration(project, config);
    assertOperatorInputs(bound, base, settings);
    return { bound, identity, scope: { base, ...settings } };
  }
  if (!store)
    throw new CliError("not-found", "Task not found in the selected store.");
  const task = loadTask(join(store, bound.task));
  assertOperatorTask(task, bound);
  const identity = observeOperatorIdentity(bound, home);
  if (bound.operation === "revise" && !task.launcher)
    throw new CliError(
      "legacy-only",
      "This task predates pinned launcher guidance. Use its original launcher or start a new task.",
    );
  const recipe =
    bound.operation === "revise"
      ? configuration(project, config, task.launcher)
      : { project: task.project, team: task.team, launcher: task.launcher };
  assertOperatorInputs(bound, task.base, recipe);
  return {
    bound,
    identity,
    scope: {
      phase: task.phase,
      pending: task.pending,
      approval: task.approval,
      plan: task.plan,
      review: task.review,
      base: task.base,
      ...recipe,
    },
  };
}

function safeTerminal(value: unknown) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}]/gu, (char) => {
    const code = char.codePointAt(0)!;
    return code <= 0xffff
      ? `\\u${code.toString(16).padStart(4, "0")}`
      : `[U+${code.toString(16)}]`;
  });
}

function ownerConfirms(effect: ReturnType<typeof exactEffect>) {
  let terminal;
  try {
    terminal = openSync("/dev/tty", "r+");
  } catch {
    return false;
  }
  try {
    if (!isatty(terminal)) return false;
    const scope = safeTerminal(effect);
    const code = `confirm ${hash(scope).slice(0, 20)}`;
    writeSync(
      terminal,
      `\nReview the exact operation and scope in your trusted terminal.\n${scope}\nType ${code} to authorize this operation, or Enter to decline.\n`,
    );
    // Consume a single canonical terminal line without a background reader.
    const response = Buffer.alloc(64);
    const received = readSync(terminal, response, 0, response.length, null);
    return response.toString("utf8", 0, received) === `${code}\n`;
  } catch {
    return false;
  } finally {
    closeSync(terminal);
  }
}

function stripShellNext(data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const { next: _shellCommand, ...value } = data as Record<string, unknown>;
  return value;
}

async function dispatch(
  request: OperatorRequest,
  launcherRoot: string,
  owner: boolean,
  launch: OperatorLaunch,
): Promise<OperatorResponse> {
  const { operation } = request;
  const result = {
    version: 1,
    kind: "result",
    operation,
    launch,
    exit: 0,
  } as const;
  if (operation === "help")
    return { ...result, data: operatorContract(), next: ["doctor", "preview"] };
  const target = selectTarget(request, launcherRoot);
  const { project, home } = target;
  const argv = taskArgv(request, home);
  const cmd = decode(argv);
  let binding: OperatorBinding = { project, home };
  if ("expect" in request) {
    const effect = exactEffect(request, target);
    if (!owner || !ownerConfirms(effect))
      return {
        version: 1,
        kind: "decision-required",
        operation: request.operation,
        launch,
        target: effect.bound,
        next: request.operation === "plan" ? ["preview"] : ["status", "report"],
      };
    binding = {
      project,
      home,
      effect: effect.bound,
      identity: effect.identity,
    };
  }
  process.chdir(project);
  const previewTask =
    request.operation === "preview" ? request.task : undefined;
  const outcome = await projectCommand(cmd, binding, previewTask);
  return {
    ...result,
    exit: "exit" in outcome ? outcome.exit : 0,
    data: stripShellNext(outcome.data),
    taskArgv: argv,
    next:
      operation === "doctor" || operation === "preview" || operation === "list"
        ? ["list"]
        : ["status", "report"],
  };
}

function emit(value: OperatorResponse) {
  process.stdout.write(JSON.stringify(validateOperatorResponse(value)) + "\n");
}

export async function operatorEntry(
  launcherRoot: string,
  mode: string,
  launch: OperatorLaunch,
) {
  let request: OperatorRequest | undefined;
  try {
    request = await readRequest();
    const result = await dispatch(
      request,
      launcherRoot,
      mode === "owner",
      launch,
    );
    emit(result);
    return result.kind === "result" ? result.exit : 1;
  } catch (error) {
    const code =
      error instanceof CliError && error.category !== "untrusted-evidence"
        ? error.category
        : "recovery-required";
    const next: OperatorInspection[] =
      code === "usage" || code === "unsupported"
        ? ["help"]
        : request?.operation === "plan" || code === "preflight"
          ? ["preview"]
          : code === "wrong-project" || code === "not-found"
            ? ["list"]
            : ["status", "report"];
    emit({
      version: 1,
      kind: "error",
      code,
      message:
        error instanceof CliError
          ? error.message
          : "Unable to verify the operation. Inspect the exact task before further work.",
      next,
    });
    return error instanceof CliError ? error.exit : 1;
  }
}
