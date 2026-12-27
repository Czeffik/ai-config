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
    chargeUsd: string;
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
    requested: { model: "fixture-code", effort: "low" },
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
    }),
  ).toBe("recorded");
}
