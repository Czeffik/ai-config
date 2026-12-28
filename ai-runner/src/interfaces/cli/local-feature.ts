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
  remaining: readonly string[];
  next: string | null;
  writer: string;
  active: { role: string; taskId: string } | null;
  assignment: { taskId: string } | null;
  verified: boolean;
  integrated: boolean;
  pending: readonly string[];
  revisions: readonly {
    taskId: string;
    attempt: number;
    parent: string;
    commit: string | null;
    check: string;
    review: string;
  }[];
  cumulativeReview: string;
  risks: readonly string[];
}>;

export function localTaskText(task: TaskSummary) {
  return terminalText(
    [
      task.taskId + " · " + task.phase + " · v" + task.version,
      task.repository + " · " + task.targetRef + " " + task.start,
      task.ref + " · " + task.worktree,
      "Private state " + task.directory,
      task.integrated
        ? "Integrated into local main"
        : task.verified
          ? "Verified branch"
          : "Unverified work",
      ...(task.active
        ? [
            `${task.writer === "active" ? "Active" : "Unresolved"}: ${task.active.role} ${task.active.taskId}`,
          ]
        : task.assignment
          ? ["Task: " + task.assignment.taskId]
          : []),
      ...task.revisions.map(
        (r) =>
          `${r.taskId} #${r.attempt} · ${r.parent} → ${r.commit ?? "uncommitted"} · checks ${r.check} · review ${r.review}`,
      ),
      "Cumulative review: " + task.cumulativeReview,
      "Pending: " + (task.pending.join(", ") || "none"),
      ...(task.remaining.length
        ? ["Remaining: " + task.remaining.join(", ")]
        : []),
      ...(task.next ? [task.next] : []),
      ...task.risks.map((risk) => "Risk: " + risk),
    ].join("\n") + "\n",
  );
}
