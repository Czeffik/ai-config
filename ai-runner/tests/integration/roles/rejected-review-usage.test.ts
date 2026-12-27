import { aroundEach, expect, it } from "vitest";
import type { UsageInventory } from "../../../src/infrastructure/sqlite/outbox.js";
import {
  mapRoleResult,
  prepareRoleRequest,
} from "../../../src/interfaces/roles/index.js";
import { findings } from "../../fixtures/roles/assignments.js";
import { runProtocol, settled } from "../../fixtures/roles/protocol.js";
import { reviewerAdmission } from "../../fixtures/roles/reviews.js";
import { freshReviewLedger } from "../../fixtures/roles/sqlite-review.js";
import { withRoleWorkspace } from "../../fixtures/roles/workspace.js";

aroundEach(withRoleWorkspace);

it.each([
  ["card", "complete", "0.25"],
  ["stage", "complete", "0.25"],
  ["stage", "partial", null],
] as const)(
  "records %s usage with %s coverage after an authenticated malformed review",
  async (scope, coverage, spentUsd) => {
    // given: a stopped reviewer returned duplicate finding IDs
    const input = await reviewerAdmission(scope);
    const prepared = prepareRoleRequest(input);
    if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
    using ledger = await freshReviewLedger(input, prepared);
    const finding = { ...findings["should-fix"], scope };
    const sdk = await runProtocol(prepared, {
      kind: "review",
      findings: [finding, finding],
    });
    const result = mapRoleResult(
      prepared,
      ledger.current(settled(prepared, sdk)),
    );
    if (result.kind !== "review-observed") throw Error(JSON.stringify(result));
    const stopped = ledger.recordRejected(result.observation, undefined);
    expect(stopped).toMatchObject({
      phase: "paused",
      effect: "observed",
      spentUsd: null,
      completion: null,
      codeReview: null,
      rejection: {
        observation: result.observation,
        rejection: { reason: "invalid-review-output" },
      },
    });
    const assignment = prepared.request.assignment;
    const identity = {
      runId: assignment.runId,
      approvedRef: assignment.planRef,
      scope,
      scopeId:
        assignment.scope.kind === "card" ? assignment.scope.cardId : "stage",
      role: assignment.role,
      assignmentId: assignment.id,
      attemptId: assignment.attemptId,
      segmentId: "observed-segment",
    };
    const unavailable = {
      id: "unavailable-segment",
      sessionId: assignment.sessionId,
      evidenceId: "unavailable-segment-inspection",
      state: "unavailable" as const,
    };
    const charge = {
      identity,
      receiptId: "usage-receipt",
      mode: "incremental" as const,
      epoch: "usage-epoch",
      sequence: 0,
      input: 20,
      cachedInput: null,
      output: 5,
      reasoning: null,
      context: null,
      chargeUsd: "0.25",
    };
    const inventory: UsageInventory = {
      id: "review-usage-inventory",
      phase: "closed",
      assignment,
      segments: [
        {
          id: identity.segmentId,
          sessionId: assignment.sessionId,
          evidenceId: "observed-segment-inspection",
          state: "observed",
        },
        ...(coverage === "partial" ? [unavailable] : []),
      ],
      observations: [charge],
    };

    // when: supplying misbound usage evidence before the matching inventory
    const paused = ledger.state();
    for (const mismatch of [
      { scope: scope === "card" ? "stage" : "card" },
      { scopeId: "foreign-scope" },
    ] as const) {
      expect(
        ledger.recordUsage({
          ...inventory,
          observations: [{ ...charge, identity: { ...identity, ...mismatch } }],
        }),
      ).toBe("conflict");
    }
    expect(ledger.state()).toEqual(paused);
    expect(ledger.recordUsage(inventory)).toBe("recorded");

    // then: project the observed charge and unavailable segments under the original hold
    const recorded = ledger.state();
    expect(recorded).toMatchObject({
      phase: "paused",
      effect: "observed",
      spentUsd,
      completion: null,
      codeReview: null,
      rejection: stopped.rejection,
      usage: expect.arrayContaining([
        expect.objectContaining({ identity, chargeUsd: "0.25" }),
      ]),
    });
    expect(recorded.usage).toHaveLength(coverage === "partial" ? 2 : 1);
    if (coverage === "partial")
      expect(recorded.usage).toContainEqual({
        segmentId: unavailable.id,
        state: "unavailable",
      });

    // and: replay is idempotent and a replacement inventory conflicts
    expect(ledger.recordUsage(inventory)).toBe("recorded");
    expect(ledger.recordUsage({ ...inventory, id: "replacement" })).toBe(
      "conflict",
    );
    expect(ledger.state()).toEqual(recorded);
  },
);
