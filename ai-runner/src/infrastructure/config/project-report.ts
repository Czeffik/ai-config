import { join } from "node:path";
import { checkSummary } from "../../domain/project-evidence.js";
import type { GateResult } from "../../domain/project-gates.js";
import type { ProjectTask, TaskRole } from "../../domain/project-task.js";
import { estimateLocalUsage } from "../../domain/usage/api-equivalent.js";
import { turnTotals } from "../../domain/usage/turn-totals.js";
import {
  failedDetailSteps,
  nextCommand,
  taskText,
} from "../../interfaces/cli/project.js";
import { bundledRates } from "./api-pricing.js";

export function taskTarget(t: ProjectTask, directory: string) {
  return {
    repo: t.repo,
    cwd: join(directory, "worktree"),
    branch: "ai-runner/task-" + t.id,
    base: t.base,
    head: t.head,
  };
}

const stages = ["planning", "detailing", "plan-review", "execution"] as const;

function usageStage(role: TaskRole): (typeof stages)[number] {
  switch (role) {
    case "planner":
      return "planning";
    case "detailPlanner":
      return "detailing";
    case "planReviewer":
      return "plan-review";
    default:
      return "execution";
  }
}

function usageTotals(
  calls: Parameters<typeof turnTotals>[0],
  pending: boolean,
) {
  return turnTotals(
    pending ? [...calls, { usage: null, apiEquivalent: null }] : calls,
  );
}

export function projectReport(
  t: ProjectTask,
  directory: string,
  full: boolean,
  home?: string,
) {
  const calls = t.calls.map((call) => ({
    ...call,
    actualModel: null,
    actualEffort: null,
    usage: call.usage && { cacheWriteInputTokens: null, ...call.usage },
    apiEquivalent: estimateLocalUsage(
      {
        segment: {
          input: call.usage?.inputTokens ?? null,
          cachedInput: call.usage?.cachedInputTokens ?? null,
          output: call.usage?.outputTokens ?? null,
        },
        attemptStartedAt: new Date(call.started).toISOString(),
        observedModel: null,
        requestedModel: call.requested.model,
      },
      bundledRates,
    ),
  }));
  const target = taskTarget(t, directory);
  const pendingStage =
    t.pending && Object.hasOwn(t.team, t.pending)
      ? usageStage(t.pending as TaskRole)
      : null;
  const stageUsage = Object.fromEntries(
    stages.map((stage) => {
      const observed = calls.filter((call) => usageStage(call.role) === stage);
      const pending = stage === pendingStage;
      return [
        stage,
        {
          callCount: observed.length,
          pending,
          ...usageTotals(observed, pending),
        },
      ];
    }),
  );
  const data = {
    version: t.version,
    generation: t.history.length,
    id: t.id,
    phase: t.phase,
    pending: t.pending,
    stop: t.stop,
    failedDetailSteps: failedDetailSteps(t),
    request: t.request,
    instructions: t.instructions,
    repo: t.repo,
    base: t.base,
    launcher: t.launcher,
    guidanceDigest: t.guidanceDigest ?? null,
    source: "Committed Git snapshot only. Local changes excluded.",
    ref: t.ref,
    revision: t.revision,
    plan: t.plan,
    review: t.review,
    project: t.project,
    team: t.team,
    approval: t.approval,
    head: t.head,
    branch: target.branch,
    worktree: target.cwd,
    committedSteps: t.cursor,
    created: new Date(t.created).toISOString(),
    elapsedMs: (t.history.at(-1)?.at ?? t.created) - t.created,
    callCount: calls.length,
    reservedCalls: t.history.reduce((total, row) => {
      if (row.event !== "reserved") return total;
      const roles = (row.evidence as { roles?: unknown })?.roles;
      return total + (Array.isArray(roles) ? roles.length : 0);
    }, 0),
    modelMs: calls.reduce((sum, c) => sum + c.durationMs, 0),
    commandMs: t.history
      .filter((h) => h.event === "checking" || h.event === "setup")
      .reduce(
        (sum, h) => sum + (h.evidence as { durationMs: number }).durationMs,
        0,
      ),
    totals: usageTotals(calls, t.pending !== null),
    stageUsage,
    chargedUsd: null,
    changes: t.history
      .filter((h) => h.event === "committing")
      .map((h) => h.evidence),
    verification: t.history
      .filter((h) => h.event === "checking" || h.event === "setup")
      .map((h) => {
        const { output: _output, ...summary } = checkSummary(
          h.evidence as GateResult,
        );
        return summary;
      }),
    codeReviews: t.history
      .filter((h) => h.event === "codeReviewer" || h.event === "finalReviewer")
      .flatMap((h) => h.evidence),
    ...(full
      ? { calls, history: t.history, detailSessions: t.detailSessions }
      : {}),
    next: nextCommand(t, home),
  };
  return full ? { data } : { data, text: taskText(t, data) };
}
