import { expect } from "vitest";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import type { cliWorkspace } from "./workspace.js";

export function recordExecutionUsage(
  workspace: ReturnType<typeof cliWorkspace>,
  input: {
    runId: string;
    planRef: string;
    sessionId: string;
    assignmentId: string;
    chargeUsd: string | null;
    thread?:
      | "verified"
      | "missing"
      | "unverified"
      | "foreign"
      | "mismatched-counts"
      | "no-stop";
  },
) {
  const assignment = {
    id: input.assignmentId,
    runId: input.runId,
    planRef: input.planRef,
    repository: workspace.repository,
    attemptId: "runner-attempt",
    sessionId: input.sessionId,
    role: "implementer",
    scope: { kind: "card", cardId: "card-1" },
    generation: 1,
    requested: { model: "gpt-6.2-sol", effort: "low" },
  };
  const segmentId = `segment:${assignment.sessionId}`;
  const receipt = {
    identity: {
      runId: assignment.runId,
      approvedRef: assignment.planRef,
      scope: "card",
      scopeId: "card-1",
      role: assignment.role,
      assignmentId: assignment.id,
      attemptId: assignment.attemptId,
      segmentId,
    },
    mode: "cumulative",
    epoch: assignment.sessionId,
    receiptId: "runner-receipt",
    sequence: 0,
    input: 20,
    cachedInput: 0,
    output: 4,
    reasoning: null,
    context: null,
    chargeUsd: input.chargeUsd,
  };
  using db = openStorage(workspace.store, "existing");
  expect(
    db.write((tx) => {
      tx.insert("model-assignment", [assignment.attemptId], assignment);
      tx.insert("usage-inventory", [assignment.attemptId], {
        id: "runner-inventory",
        assignment,
        phase: "closed",
        segments: [
          {
            id: segmentId,
            sessionId: assignment.sessionId,
            evidenceId: receipt.receiptId,
            state: "observed",
          },
        ],
        observations: [receipt],
      });
      tx.insert("usage-observation", [receipt.receiptId], receipt);
      if (input.thread === "no-stop") return;
      const { runId, planRef, repository, attemptId, sessionId, role } =
        assignment;
      const reservation = {
        id: "runner-effect",
        owner: { runId, planRef, repository },
        target: { kind: "model", assignment },
        expectedVersion: 2,
      };
      tx.insert("effect-key", [runId, "model", attemptId], reservation.id);
      tx.insert("effect", [reservation.id], { reservation, state: "observed" });
      const threadId = "sdk-thread";
      tx.insert("runtime-stop", [reservation.id], {
        reservation,
        observation: {
          exit: "stopped",
          threadId,
          threadIdentityVerified: input.thread !== "unverified",
          startedAt: "2026-12-27T23:59:59Z",
          endedAt: "2026-12-28T00:00:01Z",
          observed: { model: null, effort: null },
          usage: {
            inputTokens: input.thread === "mismatched-counts" ? 21 : 20,
            cachedInputTokens: 0,
            outputTokens: 4,
            reasoningOutputTokens: null,
            cacheWriteInputTokens: null,
          },
        },
      });
      if (input.thread === "missing") return;
      tx.insert(
        "codex-thread-id",
        [threadId],
        input.thread === "foreign" ? "another-reservation" : reservation.id,
      );
      tx.insert("codex-thread", [runId, reservation.id], {
        runId,
        planRef,
        threadId,
        reservationId: reservation.id,
        assignmentId: assignment.id,
        attemptId,
        sessionId,
        role,
      });
    }),
  ).toBe("recorded");
}
