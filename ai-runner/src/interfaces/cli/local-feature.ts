import { validateLocalFeatureName } from "../../domain/local-feature.js";
import { CliError, required, type Request } from "./cli.js";
import { terminalText } from "./local.js";

export function branchOption(request: Request) {
  if (request.flags.branch === undefined) return;
  const [type = "", description = "", ...extra] = required(
    request,
    "branch",
  ).split("/");
  if (
    extra.length ||
    validateLocalFeatureName({ type, description }).kind === "rejected"
  )
    throw new CliError(
      "usage",
      "Supply --branch TYPE/DESCRIPTION using short lowercase words separated by hyphens.",
      2,
    );
  return { type, description };
}

export type TaskSummary = Readonly<{
  taskId: string;
  directory: string;
  repository: string;
  start: string;
  targetRef: string;
  ref: string;
  worktree: string;
  phase: string;
  version: number;
}>;

export function localTaskText(task: TaskSummary) {
  return terminalText(
    [
      task.taskId + " · " + task.phase + " · v" + task.version,
      task.repository + " · " + task.targetRef + " " + task.start,
      task.ref + " · " + task.worktree,
      "Private state " + task.directory,
    ].join("\n") + "\n",
  );
}
