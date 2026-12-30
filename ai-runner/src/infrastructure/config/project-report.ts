import { join } from "node:path";
import type { ProjectTask } from "../../domain/project-task.js";
import { estimateLocalUsage } from "../../domain/usage/api-equivalent.js";
import { turnTotals } from "../../domain/usage/turn-totals.js";
import { nextCommand, taskText } from "../../interfaces/cli/project.js";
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
  const totals = turnTotals(calls);
  const complete = t.pending
    ? {
        ...totals,
        inputTokens: null,
        cachedInputTokens: null,
        outputTokens: null,
        reasoningOutputTokens: null,
        totalUsd: null,
      }
    : totals;
  const data = {
    version: t.version,
    generation: t.history.length,
    ...(t.version === 1 && full ? { legacyQueue: t.queue } : {}),
    id: t.id,
    phase: t.phase,
    pending: t.pending,
    stop: t.stop,
    request: t.request,
    instructions: t.instructions,
    repo: t.repo,
    base: t.base,
    launcher: t.launcher ?? null,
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
    totals: complete,
    chargedUsd: null,
    changes: t.history
      .filter((h) => h.event === "committing")
      .map((h) => h.evidence),
    verification: t.history
      .filter((h) => h.event === "checking" || h.event === "setup")
      .map((h) => {
        const check = h.evidence as {
          argv: string[];
          passed: boolean;
          durationMs: number;
        };
        return {
          argv: check.argv,
          passed: check.passed,
          durationMs: check.durationMs,
        };
      }),
    codeReviews: t.history
      .filter((h) => h.event === "codeReviewer" || h.event === "finalReviewer")
      .flatMap((h) => h.evidence),
    ...(full ? { calls, history: t.history } : {}),
    next:
      t.version === 1
        ? "Use the pinned version 1 launcher for any recovery."
        : nextCommand(t, home),
  };
  return full ? { data } : { data, text: taskText(t, data) };
}
