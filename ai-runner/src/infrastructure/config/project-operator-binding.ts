import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../../interfaces/cli/cli.js";
import type { ProjectTask } from "../../domain/project-task.js";
import type { OperatorEffect } from "../../interfaces/cli/task-operator-contract.js";
import { projectRepositoryPaths } from "./project-git.js";
import { hash } from "./repository.js";

export type OperatorBinding = Readonly<{
  project: string;
  home: string;
  effect?: OperatorEffect;
  identity?: OperatorIdentity;
}>;

type PhysicalEntry = Readonly<{
  path: string;
  device: string;
  inode: string;
  owner: string;
  mode: string;
}>;

function observeEntry(
  path: string,
  type: "file" | "directory" | "either",
  optional = false,
): PhysicalEntry | null {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info && optional) return null;
  if (
    !info ||
    realpathSync(path) !== path ||
    !(
      (type !== "directory" && info.isFile()) ||
      (type !== "file" && info.isDirectory())
    )
  )
    throw new CliError(
      "stale-state",
      "Cannot verify the physical project, Git metadata or private store.",
    );
  return {
    path,
    device: info.dev.toString(),
    inode: info.ino.toString(),
    owner: info.uid.toString(),
    mode: info.mode.toString(),
  };
}

export function observeOperatorIdentity(effect: OperatorEffect, home: string) {
  const paths = projectRepositoryPaths(effect.project);
  const store = join(home, "project-tasks");
  const task =
    effect.operation === "plan" ? undefined : join(store, effect.task);
  return {
    project: observeEntry(paths.repo, "directory"),
    marker: observeEntry(join(paths.repo, ".git"), "either"),
    git: observeEntry(paths.git, "directory"),
    common: observeEntry(paths.common, "directory"),
    homeParent: observeEntry(dirname(home), "directory"),
    home: observeEntry(home, "directory", effect.operation === "plan"),
    store: observeEntry(store, "directory", effect.operation === "plan"),
    task: task ? observeEntry(task, "directory") : null,
    checkpoint: task ? observeEntry(join(task, "task.sqlite"), "file") : null,
    writer: task ? observeEntry(join(task, "writer.sqlite"), "file") : null,
  };
}

type OperatorIdentity = Readonly<ReturnType<typeof observeOperatorIdentity>>;

export function assertOperatorIdentity(
  binding: OperatorBinding,
  createdStore = false,
): OperatorBinding {
  const { effect, identity } = binding;
  if (!effect) return binding;
  if (!identity)
    throw new CliError(
      "unauthorized",
      "The owner decision has no verified physical target.",
    );
  const current = observeOperatorIdentity(effect, binding.home);
  const expect = createdStore
    ? {
        ...identity,
        home: identity.home ?? current.home,
        store: identity.store ?? current.store,
      }
    : identity;
  if (JSON.stringify(expect) !== JSON.stringify(current))
    throw new CliError(
      "stale-state",
      "The physical project, Git metadata or private store changed. Inspect again before confirming.",
    );
  return { ...binding, identity: current };
}

export function projectSettingsReference(settings: unknown) {
  return hash(JSON.stringify(settings));
}

export function assertOperatorTarget(
  binding: OperatorBinding,
  operation: string,
  project: string,
  home: string,
  config: string | undefined,
  text: string,
) {
  const { effect } = binding;
  if (effect && config) {
    try {
      if (realpathSync(config) !== config) throw Error();
    } catch {
      throw new CliError(
        "stale-state",
        "The exact recipe path changed. Preview the inputs again.",
      );
    }
  }
  if (binding.project !== project || binding.home !== home)
    throw new CliError(
      "wrong-project",
      "The selected project or private store changed.",
    );
  if (
    effect &&
    (effect.operation !== operation ||
      ("config" in effect ? effect.config : undefined) !== config ||
      ("text" in effect ? effect.text : "") !== text)
  )
    throw new CliError(
      "stale-state",
      "The exact authorized operation or proposed inputs changed.",
    );
}

export function assertOperatorProject(task: ProjectTask, project: string) {
  if (task.repo !== project)
    throw new CliError(
      "wrong-project",
      "The task does not belong to the selected project and private store.",
    );
}

export function assertOperatorTask(task: ProjectTask, request: OperatorEffect) {
  assertOperatorProject(task, request.project);
  if (Number(task.version) !== 2)
    throw new CliError(
      "legacy-only",
      "Inspect this task or use its pinned legacy launcher for recovery.",
    );
  if (
    request.operation === "plan" ||
    task.id !== request.task ||
    Number(task.version) !== request.expect.version ||
    task.history.length !== request.expect.generation ||
    task.ref !== request.expect.ref ||
    task.head !== request.expect.head
  )
    throw new CliError(
      "stale-state",
      "The exact task checkpoint changed. Read status or report and obtain a fresh owner decision.",
    );
  if (task.pending)
    throw new CliError(
      "recovery-required",
      "An effect is pending. Inspect the report and preserve the reservation.",
    );
}

export function assertOperatorInputs(
  request: OperatorEffect,
  base: string,
  settings: unknown,
) {
  if (
    (request.operation === "plan" || request.operation === "revise") &&
    (request.expect.base !== base ||
      request.expect.settings !== projectSettingsReference(settings))
  )
    throw new CliError(
      "stale-state",
      "The proposed base or resolved recipe and roles changed. Preview the exact inputs again.",
    );
}
