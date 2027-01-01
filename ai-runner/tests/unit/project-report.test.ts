import { expect, it } from "vitest";
import type { TaskCall } from "../../src/domain/project-task.js";
import { projectReport } from "../../src/infrastructure/config/project-report.js";
import { plannedTask } from "../fixtures/project-task.js";

it("keeps measured zero and estimated subtotals after a failed turn with missing usage", () => {
  // given: an earlier detail failed without usage, and the replacement completed
  const completed: TaskCall = {
    role: "detailPlanner",
    requested: { model: "gpt-6.2-sol", effort: "medium" },
    step: "A",
    sessionId: "replacement",
    started: Date.parse("2026-12-27T23:59:59Z"),
    durationMs: 1,
    error: null,
    usage: {
      inputTokens: 1000,
      cachedInputTokens: 0,
      outputTokens: 200,
      reasoningOutputTokens: 20,
    },
  };
  const task = plannedTask({
    calls: [
      {
        ...completed,
        sessionId: "earlier",
        error: "The role could not complete its assignment.",
        usage: null,
      },
      completed,
    ],
  });

  // when: reporting the reviewed task
  const { data } = projectReport(task, "/task", true);

  // then: count both calls and preserve the incomplete usage and price totals
  expect(data.stageUsage.detailing).toMatchObject({
    callCount: 2,
    pending: false,
    inputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    known: { inputTokens: 1000, cachedInputTokens: 0 },
    knownUsd: "0.004",
    totalUsd: null,
  });
  expect(data.failedDetailSteps).toEqual([]);
});

it("clears the failed step when an owner revision stops before another reservation", () => {
  // given: an earlier detail stop followed by an owner revision with missing guidance
  const task = plannedTask({
    phase: "planning",
    stop: "Missing mandatory guidance.",
    calls: [
      {
        role: "detailPlanner",
        step: "A",
        requested: { model: "test", effort: "medium" },
        sessionId: "earlier",
        started: 1,
        durationMs: 1,
        error: "Unresolved guidance.",
        usage: null,
      },
    ],
    history: [
      {
        at: 1,
        event: "reserved",
        evidence: { roles: [{ role: "detailPlanner", step: "A" }] },
      },
      { at: 2, event: "detailPlanner", evidence: [] },
      { at: 3, event: "revise", evidence: { text: "Clarify the scope." } },
    ],
  });

  // when: reporting the new planning stop
  const { data } = projectReport(task, "/task", true);

  // then: only the historical call still identifies the earlier failed step
  expect(data.failedDetailSteps).toEqual([]);
  expect(data.calls?.[0]?.step).toBe("A");
});

it.each([
  ["title", 2, 1],
  ["draft-or-title", 2, 1],
  ["draft", 3, 0],
] as const)(
  "shows approval headroom with a %s subject",
  (commitSubject, mandatory, correctionReviewPairs) => {
    const task = plannedTask();
    const { data } = projectReport(
      { ...task, project: { ...task.project, maxCalls: 5, commitSubject } },
      "/task",
      true,
    );

    expect(data.approvalBudget).toEqual({
      used: 0,
      limit: 5,
      mandatory,
      spare: 5 - mandatory,
      correctionReviewPairs,
    });
  },
);
