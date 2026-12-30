import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  driveTask,
  isPlanning,
  planReference,
  recordTask,
  type TaskPorts,
} from "../../domain/project-flow.js";
import {
  startTask,
  validateProject,
  validInstruction,
  decideTask,
  type Decision,
  type TaskOutcome,
  type ProjectTask,
} from "../../domain/project-task.js";
import { CliError, type Request } from "../../interfaces/cli/cli.js";
import {
  decodeTask,
  planPrompt,
  projectProgress,
} from "../../interfaces/cli/project.js";
import { taskLogin } from "../codex/project-task.js";
import { hash, normalizedHome } from "./repository.js";
import {
  resolveProject,
  taskPorts,
  executionPolicy,
} from "./project-direct.js";
import { projectReport } from "./project-report.js";
import {
  projectDirectory,
  canonicalProjectHome,
  projectAdmission,
  createTaskDirectory,
  listTasks,
  taskWriter,
  loadTask,
} from "./project-state.js";
import { projectHead } from "./project-workspace.js";
import {
  assertOperatorIdentity,
  assertOperatorInputs,
  assertOperatorProject,
  assertOperatorTarget,
  assertOperatorTask,
  projectSettingsReference,
  type OperatorBinding,
} from "./project-operator-binding.js";

const filename = ".ai-runner.json";
function recipe(repo: string, config: string | undefined) {
  const path = config ? resolve(config) : join(repo, filename);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (config && !entry)
    throw new CliError("preflight", "Configuration file not found.");
  let input: unknown = {};
  if (entry) {
    try {
      if (!entry.isFile() || entry.nlink !== 1 || entry.size > 65536)
        throw Error();
      input = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new CliError(
        "preflight",
        "Use a regular JSON configuration file up to 64 KiB.",
      );
    }
  }
  const project = validateProject(input);
  if (!project)
    throw new CliError(
      "preflight",
      "Invalid project recipe or model settings. See documentation/project-tasks.md.",
    );
  return { project, path: entry ? realpathSync(path) : path };
}
export function configuration(
  repo: string,
  config: string | undefined,
  pin?: ProjectTask["launcher"],
) {
  const { path, project } = recipe(repo, config);
  return resolveProject(repo, path, project, pin);
}
async function preflight(
  action: "init" | "doctor" | "preview",
  config: string | undefined,
  offline: boolean,
  pinned?: ProjectTask,
) {
  const repo = realpathSync(".");
  const base = pinned?.base ?? projectHead(repo);
  if (action === "init") {
    const path = join(repo, filename);
    try {
      writeFileSync(
        path,
        JSON.stringify({ setup: [], checks: [] }, null, 2) + "\n",
        { flag: "wx", mode: 0o600 },
      );
    } catch {
      throw new CliError(
        "preflight",
        "Could not create .ai-runner.json. Existing files are never overwritten.",
      );
    }
    return {
      data: {
        path,
        next: "Pin mandatory checks, a local image and independent suite assertions before approval.",
      },
    };
  }
  const resolved = configuration(repo, config, pinned?.launcher);
  const { project, team, launcher } = resolved;
  const settings = projectSettingsReference(resolved);
  if (action === "preview")
    return {
      data: {
        repo,
        base,
        project,
        team,
        launcher,
        settings,
        ...(pinned ? { task: pinned.id } : {}),
      },
    };
  const login = offline ? null : await taskLogin();
  return {
    data: {
      repo,
      base,
      login,
      launcher,
      project,
      team,
      planning: login,
      checksConfigured: !!project.environment && project.checks.length > 0,
      checkExecution:
        "Only with explicit project trust. Doctor inspects the recipe without starting checks.",
    },
    exit: login === false ? 1 : 0,
  };
}
function requireChange(outcome: TaskOutcome) {
  if (outcome.kind === "rejected")
    throw new CliError("conflict", outcome.reason);
  return outcome.task;
}
function decide(t: ProjectTask, decision: Decision, ports: TaskPorts) {
  const updated = requireChange(decideTask(t, decision));
  if (decision.action === "approve") {
    const verified = ports.guidance(t);
    if (verified.kind === "rejected")
      throw new CliError("preflight", verified.reason);
    if (
      t.guidanceDigest !== verified.digest ||
      t.ref !== planReference(t, ports.digest)
    )
      throw new CliError(
        "conflict",
        "Pinned guidance or the reviewed plan changed. Revise before approval.",
      );
  }
  const next =
    decision.action === "revise"
      ? { ...updated, ref: planReference(updated, ports.digest) }
      : updated;
  const result = recordTask(next, ports.now(), decision.action, decision);
  ports.save(result);
  return result;
}
async function runInteractive(start: ProjectTask, ports: TaskPorts) {
  let task = start;
  while (
    task.phase === "questions" ||
    (task.phase === "reviewed" &&
      task.project.environment &&
      task.project.checks.length)
  ) {
    const answer = await planPrompt(task);
    if (!answer) break;
    const decision: Decision =
      task.phase === "questions"
        ? {
            action: "revise",
            ref: task.ref,
            text: answer,
            team: task.team,
            project: task.project,
          }
        : { action: "approve", ref: task.ref, actor: "operator" };
    task = decide(task, decision, ports);
    task = requireChange(await driveTask(task, ports));
  }
  return task;
}

async function requireLogin() {
  if (!(await taskLogin()))
    throw new CliError(
      "preflight",
      "The pinned native runtime and a private ChatGPT login file are required.",
    );
}
type Command = ReturnType<typeof decodeTask>;
async function mutate(
  task: ProjectTask,
  command: Command,
  ports: TaskPorts,
  directory: string,
  binding?: OperatorBinding,
) {
  const { action, ref } = command;
  if (task.version !== 2)
    throw new CliError(
      "recovery-required",
      "Legacy replacement queue. Inspect status or report and use the original pinned launcher.",
    );
  if (task.repo !== realpathSync("."))
    throw new CliError("conflict", "Wrong project for this task.");
  if (
    action !== "revise" &&
    action !== "accept" &&
    task.project.policy !== executionPolicy()
  )
    throw new CliError(
      "conflict",
      "Execution policy changed. Use the pinned launcher or revise before approval.",
    );
  if (task.pending)
    throw new CliError(
      "recovery-required",
      "Unsettled task effect. Inspect the report and worktree.",
    );
  if (action !== "accept" && !task.launcher)
    throw new CliError(
      "conflict",
      "This task predates pinned launcher guidance. Use its original launcher or start a new task.",
    );
  if (action === "approve") {
    if (task.ref !== planReference(task, hash))
      throw new CliError(
        "conflict",
        "The plan no longer matches its reference.",
      );
    return decide(task, { action, ref, actor: command.actor }, ports);
  }
  if (action === "accept") {
    if (task.phase !== "ready" || task.head !== ref)
      throw new CliError("conflict", "Supply the verified ready HEAD.");
    const observed = ports.inspect(task);
    return decide(
      task,
      {
        action,
        ref,
        verifiedHead:
          observed.tree === task.tree && !observed.diff ? task.head : "",
      },
      ports,
    );
  }
  if (action === "execute" && task.phase !== "approved")
    throw new CliError(
      "conflict",
      "Execution requires approval. Use task resume for started work.",
    );
  if (action === "revise") {
    const settings = configuration(task.repo, command.config, task.launcher);
    if (binding?.effect)
      assertOperatorInputs(binding.effect, task.base, settings);
    const { team, project } = settings;
    task = decide(
      task,
      { action, ref, text: command.text, team, project },
      ports,
    );
  }
  if (!isPlanning(task)) {
    if (!command.trusted)
      throw new CliError("unauthorized", "Execution requires --trust-project.");
    if (task.phase === "approved" && projectHead(task.repo) !== task.base)
      throw new CliError(
        "git-state",
        "Source HEAD moved. Start a fresh plan at the new base.",
      );
  }
  await requireLogin();
  // Runtime verification yields to other processes. Recheck the locked target
  // and the precise checkpoint we are about to drive, including our own revision.
  if (binding?.effect) {
    assertOperatorIdentity(binding);
    const current = loadTask(directory);
    if (JSON.stringify(current) !== JSON.stringify(task))
      throw new CliError(
        "stale-state",
        "The selected checkpoint changed during preflight.",
      );
    if (action === "plan" || action === "revise")
      assertOperatorInputs(
        binding.effect,
        action === "plan" ? projectHead(task.repo) : task.base,
        configuration(
          task.repo,
          command.config,
          action === "revise" ? task.launcher : undefined,
        ),
      );
  }
  if (task.phase === "approved" && projectHead(task.repo) !== task.base)
    throw new CliError("git-state", "Source HEAD moved during preflight.");
  const result = requireChange(await driveTask(task, ports));
  return action === "run" ? runInteractive(result, ports) : result;
}

export async function projectCommand(
  request: Request,
  binding?: OperatorBinding,
  previewTask?: string,
) {
  const command = decodeTask(request);
  const { action } = command;
  if (action === "preview" && command.text) {
    const { projectPreview } = await import("./project-preview.js");
    const repo = realpathSync(".");
    return projectPreview(
      repo,
      command.text,
      recipe(repo, command.config).project.models,
    );
  }
  if (
    binding &&
    !binding.effect &&
    !["doctor", "preview", "list", "status", "report"].includes(action)
  )
    throw new CliError(
      "unauthorized",
      "An owner must confirm the exact operation in a separate trusted terminal.",
    );
  if (
    action === "init" ||
    action === "doctor" ||
    (action === "preview" && !previewTask)
  )
    return preflight(action, command.config, !!binding);
  const create = action === "plan" || action === "run";
  if (create && !validInstruction(command.text))
    throw new CliError(
      "usage",
      "Supply a task up to 16,000 characters without credentials.",
      2,
    );
  const repo = realpathSync(".");
  const home = canonicalProjectHome(
    normalizedHome(
      typeof request.flags.home === "string"
        ? request.flags.home
        : join(homedir(), ".ai-runner-projects"),
    ),
  );
  const customHome = request.flags.home ? home : undefined;
  if (binding)
    assertOperatorTarget(
      binding,
      action,
      repo,
      home,
      command.config,
      command.text,
    );
  function readStart() {
    const base = projectHead(repo);
    const settings = configuration(repo, command.config);
    if (binding?.effect) assertOperatorInputs(binding.effect, base, settings);
    return { repo, base, request: command.text, ...settings };
  }
  // Check creation inputs before initializing the store, and again while holding
  // the store admission lock before allocating or recording a task.
  if (binding?.effect) assertOperatorIdentity(binding);
  if (create && binding) readStart();
  const original = binding?.identity;
  const root = projectDirectory(
    home,
    create,
    create || binding ? repo : undefined,
    create && original
      ? { home: original.home === null, store: original.store === null }
      : undefined,
  );
  if (create && binding) binding = assertOperatorIdentity(binding, true);
  if (action === "list") {
    const tasks = root ? listTasks(root) : [];
    return {
      data: binding
        ? tasks.filter((task) => "repo" in task && task.repo === repo)
        : tasks,
    };
  }
  if (!root) throw new CliError("not-found", "Task not found.");
  if (action === "preview") {
    if (!binding || !previewTask || !/^[a-f0-9]{12}$/.test(previewTask))
      throw new CliError(
        "usage",
        "Select an exact task for recipe preview.",
        2,
      );
    const task = loadTask(join(root, previewTask));
    assertOperatorProject(task, repo);
    if (task.id !== previewTask || task.version !== 2 || !task.launcher)
      throw new CliError(
        "legacy-only",
        "Use the original pinned launcher to inspect this task.",
      );
    return preflight(action, command.config, true, task);
  }
  function allocate(store: string) {
    using _admission = projectAdmission(store);
    if (binding?.effect) assertOperatorIdentity(binding);
    const start = readStart();
    const id = createTaskDirectory(store);
    return { id, start };
  }
  const { id, start } = create
    ? allocate(root)
    : { id: command.id, start: null };
  const directory = join(root, id);
  if (action === "status" || action === "report") {
    const task = loadTask(directory);
    if (binding) assertOperatorProject(task, binding.project);
    return projectReport(task, directory, action === "report", customHome);
  }
  using writer = taskWriter(directory, create);
  if (binding?.effect) assertOperatorIdentity(binding);
  const ports = taskPorts(directory, (t) => {
    if (binding?.effect && t.pending) assertOperatorIdentity(binding);
    writer.save(t);
    if (t.pending) projectProgress(t);
  });
  let task: ProjectTask;
  if (start) {
    const fresh = binding?.effect ? readStart() : start;
    task = startTask({ ...fresh, id, created: ports.now() });
    task = recordTask(
      { ...task, ref: planReference(task, hash) },
      task.created,
      "started",
      fresh,
    );
    ports.save(task);
    projectProgress(task);
  } else {
    task = loadTask(directory);
    if (binding?.effect) assertOperatorTask(task, binding.effect);
  }
  try {
    const updated = await mutate(task, command, ports, directory, binding);
    return {
      ...projectReport(updated, directory, false, customHome),
      exit: updated.stop ? 1 : 0,
    };
  } catch (error) {
    if (error instanceof CliError) throw error;
    const saved = loadTask(directory);
    const { pending } = saved;
    // Report only adapter-owned diagnostics. Raw tool and OS errors may contain secrets.
    const reason =
      error instanceof Error &&
      /^(?:Project check (?:requires|image identity|could not|stopped|cleanup|execution|create is uncertain)|Could not confirm Codex exec|Candidate changed\.|New task worktree is dirty|Stale or invalid projection)/u.test(
        error.message,
      ) &&
      /^[a-zA-Z0-9 .()_-]{1,250}$/u.test(error.message)
        ? error.message
        : "The effect could not be verified.";
    const stop = `Task ${id} stopped${pending ? " during " + pending : ""}. ${reason} Inspect task report and Git state before any further work.`;
    if (pending)
      writer.save(
        recordTask({ ...saved, stop }, ports.now(), "unsettled", {
          pending,
          reason,
        }),
      );
    throw new CliError("recovery-required", stop);
  }
}
