import { describe, expect, it } from "vitest";
import {
  aggregateUsage,
  recordUsage,
  reportExternalInventory as reportExternalInventoryCommand,
  reportComparison as reportComparisonCommand,
  reconcileSegments,
  estimateHistorical,
} from "../../../src/domain/usage/accounting.js";

const trustedEvidence = {
  acceptance: () => true,
  comparableGates: () => true,
  charge: () => true,
};
function reportComparison(
  command: Parameters<typeof reportComparisonCommand>[0],
  evidence: Parameters<typeof reportComparisonCommand>[1] = trustedEvidence,
) {
  return reportComparisonCommand(command, evidence);
}

function reportExternalInventory(
  command: Parameters<typeof reportExternalInventoryCommand>[0],
  evidence: Parameters<typeof reportExternalInventoryCommand>[1] = {
    execution: () => true,
  },
) {
  return reportExternalInventoryCommand(command, evidence);
}

const identity = {
  runId: "run",
  approvedRef: "plan",
  scope: "card",
  scopeId: "card-1",
  role: "implementer",
  assignmentId: "a",
  attemptId: "attempt",
  segmentId: "segment",
} as const;
const observation = {
  identity,
  receiptId: "r1",
  mode: "incremental" as const,
  epoch: "0",
  sequence: 1,
  input: 100,
  cachedInput: 20,
  output: 10,
  reasoning: 4,
  context: 90,
  chargeUsd: "1",
};

describe("usage accounting", () => {
  it("replays receipts once and keeps reasoning within output", () => {
    // given: an increment reported twice
    // when: reconciling receipts
    const result = reconcileSegments({
      observations: [observation, observation],
    });
    // then: tokens and charges are counted once
    expect(result.kind).toBe("reconciled");
    if (result.kind === "reconciled")
      expect(result.segments[0]).toMatchObject({
        input: 100,
        output: 10,
        reasoning: 4,
        contextHighWater: 90,
        chargeUsd: "1",
      });
  });
  it("reconciles cumulative counters across resets and preserves missing values", () => {
    // given: cumulative counters in two explicitly identified epochs
    const first = { ...observation, mode: "cumulative" as const };
    const second = {
      ...first,
      context: null,
      receiptId: "r2",
      sequence: 2,
      input: 120,
      output: 12,
      reasoning: null,
      chargeUsd: null,
    };
    const reset = {
      ...first,
      receiptId: "r3",
      epoch: "1",
      sequence: 3,
      input: 5,
      cachedInput: 0,
      output: 2,
      reasoning: 1,
      chargeUsd: "0.1",
    };
    // when: reconciling
    const result = reconcileSegments({ observations: [first, second, reset] });
    // then: each epoch contributes its maximum and an unknown remains unknown
    expect(result.kind).toBe("reconciled");
    if (result.kind === "reconciled")
      expect(result.segments[0]).toMatchObject({
        input: 125,
        output: 14,
        reasoning: null,
        chargeUsd: null,
        knownChargeUsd: "1.1",
        contextHighWater: null,
        observedContextHighWater: 90,
      });
  });
  it("keeps an entirely unobserved charge unknown", () => {
    // given: no charge is observed for a segment
    // when: reconciling its receipt
    const result = reconcileSegments({
      observations: [{ ...observation, chargeUsd: null }],
    });
    // then: neither total nor known subtotal is presented as zero
    expect(result.kind).toBe("reconciled");
    if (result.kind === "reconciled")
      expect(result.segments[0]).toMatchObject({
        chargeUsd: null,
        knownChargeUsd: null,
      });
  });
  it("rejects receipt conflicts, unannounced resets and impossible reasoning", () => {
    // given: inconsistent evidence
    // when: reconciling each case
    // then: no ambiguous total is produced
    expect(
      reconcileSegments({
        observations: [observation, { ...observation, input: 101 }],
      }).kind,
    ).toBe("rejected");
    expect(
      reconcileSegments({
        observations: [
          { ...observation, mode: "cumulative" },
          {
            ...observation,
            receiptId: "r2",
            mode: "cumulative",
            sequence: 2,
            input: 1,
          },
        ],
      }).kind,
    ).toBe("rejected");
    // and: unknown whole and component counters cannot hide impossible lower bounds
    expect(
      reconcileSegments({
        observations: [
          { ...observation, mode: "cumulative", input: null, cachedInput: 50 },
          {
            ...observation,
            mode: "cumulative",
            receiptId: "later-cross",
            sequence: 2,
            input: 20,
            cachedInput: null,
          },
        ],
      }).kind,
    ).toBe("rejected");
    expect(
      reconcileSegments({
        observations: [
          { ...observation, mode: "cumulative", output: null, reasoning: 50 },
          {
            ...observation,
            mode: "cumulative",
            receiptId: "later-cross",
            sequence: 2,
            output: 20,
            reasoning: null,
          },
        ],
      }).kind,
    ).toBe("rejected");
    // and: a missing intermediate counter cannot hide a reset within an epoch
    expect(
      reconcileSegments({
        observations: [
          { ...observation, mode: "cumulative" },
          {
            ...observation,
            mode: "cumulative",
            receiptId: "missing",
            sequence: 2,
            input: null,
          },
          {
            ...observation,
            mode: "cumulative",
            receiptId: "later",
            sequence: 3,
            input: 1,
            cachedInput: null,
          },
        ],
      }).kind,
    ).toBe("rejected");
    expect(
      reconcileSegments({
        observations: [
          { ...observation, mode: "cumulative", input: 10, cachedInput: 0 },
          {
            ...observation,
            mode: "cumulative",
            receiptId: "next",
            sequence: 2,
            input: 10,
            cachedInput: 5,
          },
        ],
      }).kind,
    ).toBe("rejected");
    expect(
      reconcileSegments({
        observations: [
          { ...observation, mode: "cumulative", reasoning: 1 },
          {
            ...observation,
            mode: "cumulative",
            receiptId: "next",
            sequence: 2,
            reasoning: 8,
          },
        ],
      }).kind,
    ).toBe("rejected");
    expect(
      reconcileSegments({ observations: [{ ...observation, reasoning: 11 }] })
        .kind,
    ).toBe("rejected");
  });
  it("prices only supported guarded historical traces", () => {
    // given: a verified short-context trace
    const trace = {
      model: "gpt-6.2-sol",
      turns: 1,
      delegated: false,
      input: 100000,
      cachedInput: 20,
      output: 10,
      cacheWriteInput: 0,
    };
    // when: estimating against the historical card
    // then: arithmetic is exact and the basis is dated
    expect(estimateHistorical(trace)).toMatchObject({
      kind: "estimated",
      amountUsd: "0.200062",
      asOf: "2026-12-13",
    });
    expect(estimateHistorical({ ...trace, input: 100001 }).kind).toBe(
      "unavailable",
    );
    expect(estimateHistorical({ ...trace, cacheWriteInput: 1 }).kind).toBe(
      "unavailable",
    );
    expect(estimateHistorical({ ...trace, delegated: true }).kind).toBe(
      "unavailable",
    );
    expect(estimateHistorical({ ...trace, turns: 2 }).kind).toBe("unavailable");
    expect(estimateHistorical({ ...trace, cachedInput: 100001 }).kind).toBe(
      "unavailable",
    );
    expect(estimateHistorical({ ...trace, model: "toString" }).kind).toBe(
      "unavailable",
    );
    expect(estimateHistorical({ ...trace, model: "other" }).kind).toBe(
      "unavailable",
    );
  });
  it("includes failed, abandoned and accepted runs and deduplicates replayed receipts", () => {
    // given: a predeclared comparison containing all attempts
    const runs = [
      {
        id: "failed",
        status: "failed" as const,
        chargeUsd: "1",
        receiptId: "one",
        acceptedHead: null,
        verified: false,
        ownerAccepted: false,
      },
      {
        id: "abandoned",
        status: "abandoned" as const,
        chargeUsd: "2",
        receiptId: "two",
        acceptedHead: null,
        verified: false,
        ownerAccepted: false,
      },
      {
        id: "accepted",
        status: "accepted" as const,
        chargeUsd: "3",
        receiptId: "three",
        acceptedHead: "head",
        verified: true,
        ownerAccepted: true,
      },
    ];
    // when: reporting with a repeated receipt
    const result = reportComparison({
      expectedRunIds: runs.map((run) => run.id),
      runs: [...runs, runs[0]!],
      equalGates: true,
    });
    // then: all charges are included per verified acceptance
    expect(result).toMatchObject({
      kind: "reported",
      totalUsd: "6",
      accepted: 1,
      costPerAcceptanceUsd: "6",
      costPerAcceptance: { totalUsd: "6", accepted: 1 },
      savingsEligible: true,
      failures: 1,
      abandoned: 1,
    });
    // and: evidence ports receive canonical decimal charges
    expect(
      reportComparison(
        {
          expectedRunIds: ["accepted"],
          runs: [{ ...runs[2]!, chargeUsd: "3.0" }],
          equalGates: true,
        },
        {
          ...trustedEvidence,
          charge: (_run, _receipt, amount) => amount === "3",
        },
      ),
    ).toMatchObject({ totalUsd: "3", savingsEligible: true });
    // and: semantically equivalent replay does not add a charge
    expect(
      reportComparison({
        expectedRunIds: ["abandoned"],
        runs: [runs[1]!, { ...runs[1]!, chargeUsd: "2.00" }],
        equalGates: true,
      }),
    ).toMatchObject({ kind: "reported", totalUsd: "2" });
    // and: inconsistent terminal status cannot claim an accepted head
    expect(
      reportComparison({
        expectedRunIds: ["accepted"],
        runs: [{ ...runs[2]!, status: "failed" }],
        equalGates: true,
      }).kind,
    ).toBe("rejected");
    // and: incomplete corroboration or in-progress inventory cannot establish savings
    const other = {
      ...runs[2]!,
      id: "other",
      receiptId: "four",
      acceptedHead: "other-head",
    };
    expect(
      reportComparison(
        {
          expectedRunIds: ["accepted", "other"],
          runs: [runs[2]!, other],
          equalGates: true,
        },
        { ...trustedEvidence, acceptance: (id: string) => id === "accepted" },
      ),
    ).toMatchObject({ savingsEligible: false });
    expect(
      reportComparison({
        expectedRunIds: ["accepted", "other"],
        runs: [
          runs[2]!,
          {
            ...other,
            status: "in-progress",
            acceptedHead: null,
            ownerAccepted: false,
            verified: false,
          },
        ],
        equalGates: true,
      }),
    ).toMatchObject({ savingsEligible: false });
    // and: a forged acceptance cannot pass the independently supplied evidence port
    expect(
      reportComparison(
        { expectedRunIds: ["accepted"], runs: [runs[2]!], equalGates: true },
        {
          acceptance: () => false,
          comparableGates: () => true,
          charge: () => true,
        },
      ),
    ).toMatchObject({ accepted: 0, savingsEligible: false });
    // and: an unauthenticated charge cannot establish a total or savings
    expect(
      reportComparison(
        { expectedRunIds: ["accepted"], runs: [runs[2]!], equalGates: true },
        {
          acceptance: () => true,
          comparableGates: () => true,
          charge: () => false,
        },
      ),
    ).toMatchObject({
      totalUsd: null,
      savingsEligible: false,
    });
    // and: unequal declared gates also prevent savings
    expect(
      reportComparison({
        expectedRunIds: ["accepted"],
        runs: [runs[2]!],
        equalGates: false,
      }),
    ).toMatchObject({ kind: "reported", savingsEligible: false });
    // and: a missing independent gate comparison prevents a savings conclusion
    expect(
      reportComparison(
        { expectedRunIds: ["accepted"], runs: [runs[2]!], equalGates: true },
        {
          acceptance: () => true,
          comparableGates: () => false,
          charge: () => true,
        },
      ),
    ).toMatchObject({ accepted: 1, savingsEligible: false });
    // and: a verified HEAD without an owner acceptance is not an acceptance
    expect(
      reportComparison({
        expectedRunIds: ["accepted"],
        runs: [{ ...runs[2]!, ownerAccepted: false }],
        equalGates: true,
      }),
    ).toMatchObject({
      accepted: 0,
      costPerAcceptanceUsd: null,
      savingsEligible: false,
    });
    expect(
      reportComparison({
        expectedRunIds: ["failed"],
        runs: [runs[0]!],
        equalGates: true,
      }),
    ).toMatchObject({ costPerAcceptanceUsd: null, savingsEligible: false });
    expect(
      reportComparison({
        expectedRunIds: ["failed", "missing"],
        runs: [runs[0]!],
        equalGates: true,
      }),
    ).toMatchObject({
      totalUsd: null,
      savingsEligible: false,
      failures: null,
      abandoned: null,
    });
  });
});

describe("external inventory", () => {
  it("counts declared segments once and preserves unknown coordinator participation", () => {
    // given: shared planning and execution observations in the all-in window
    const entries = [
      {
        sessionId: "s",
        segmentId: "p",
        runId: "r",
        planningRevision: "rev",
        approvedRef: "plan",
        attemptId: "a",
        source: "owner",
        start: 0,
        end: 10,
        category: "planning" as const,
        runnerReceiptId: null,
        chargeUsd: "2",
      },
      {
        sessionId: "s",
        segmentId: "e",
        runId: "r",
        planningRevision: "rev",
        approvedRef: "plan",
        attemptId: "a",
        source: "runner",
        start: 10,
        end: 20,
        category: "execution" as const,
        runnerReceiptId: "receipt",
        chargeUsd: "3",
      },
    ];
    const verifiedPlans = [
      { runId: "r", planningRevision: "rev", approvedRef: "plan" },
    ];
    const inventory = entries.map(
      ({ chargeUsd: _charge, runnerReceiptId: _receipt, ...identity }) =>
        identity,
    );
    // when: the same shared planning observation is replayed
    const result = reportExternalInventory({
      inventory,
      verifiedPlans,
      entries: [entries[0]!, entries[0]!, entries[1]!],
      coordinator: "unknown",
      allIn: { start: 0, end: 20 },
      approvalToAcceptance: { start: 10, end: 20 },
    });
    // then: it is counted once and unknown participation prevents a known all-in total
    expect(result).toMatchObject({
      kind: "reported",
      allInUsd: null,
      planningUsd: "2",
      approvalToAcceptanceUsd: null,
    });
    expect(
      reportExternalInventory({
        inventory,
        verifiedPlans,
        entries,
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }),
    ).toMatchObject({
      allInUsd: "5",
      planningUsd: "2",
      executionUsd: "3",
      coordinationUsd: "0",
      setupUsd: "0",
      manualUsd: "0",
    });
    // and: equivalent decimal replay is idempotent
    expect(
      reportExternalInventory({
        inventory,
        verifiedPlans,
        entries: [
          entries[0]!,
          { ...entries[0]!, chargeUsd: "2.00" },
          entries[1]!,
        ],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }),
    ).toMatchObject({ allInUsd: "5" });
    // and: shared planning is counted once when a replacement run uses it
    const replacement = {
      ...entries[1]!,
      sessionId: "replacement-session",
      segmentId: "replacement-segment",
      runId: "replacement",
      planningRevision: "rev2",
      approvedRef: "plan2",
      runnerReceiptId: "replacement-receipt",
    };
    const {
      chargeUsd: _replacementCharge,
      runnerReceiptId: _replacementReceipt,
      ...replacementIdentity
    } = replacement;
    expect(
      reportExternalInventory({
        inventory: [inventory[0]!, replacementIdentity],
        verifiedPlans: [
          ...verifiedPlans,
          {
            runId: "replacement",
            planningRevision: "rev2",
            approvedRef: "plan2",
          },
        ],
        entries: [entries[0]!, entries[0]!, replacement],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }),
    ).toMatchObject({
      kind: "reported",
      allInUsd: "5",
      planningUsd: "2",
      executionUsd: "3",
    });
    // and: external categories cannot import a runner receipt
    expect(
      reportExternalInventory({
        inventory: [{ ...inventory[0]!, source: "runner" }, inventory[1]!],
        verifiedPlans,
        entries: [
          {
            ...entries[0]!,
            source: "runner",
            runnerReceiptId: entries[1]!.runnerReceiptId,
          },
          entries[1]!,
        ],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }).kind,
    ).toBe("rejected");
    expect(
      reportExternalInventory(
        {
          inventory,
          verifiedPlans,
          entries: [entries[0]!, { ...entries[1]!, chargeUsd: "3.0" }],
          coordinator: "absent",
          allIn: { start: 0, end: 20 },
          approvalToAcceptance: { start: 10, end: 20 },
        },
        { execution: (entry) => entry.chargeUsd === "3" },
      ),
    ).toMatchObject({ kind: "reported", allInUsd: "5" });
    // and: one runner receipt cannot be applied to two distinct segments
    const duplicateReceipt = {
      ...replacement,
      runnerReceiptId: entries[1]!.runnerReceiptId,
    };
    expect(
      reportExternalInventory({
        inventory: [inventory[1]!, replacementIdentity],
        verifiedPlans: [
          ...verifiedPlans,
          {
            runId: "replacement",
            planningRevision: "rev2",
            approvedRef: "plan2",
          },
        ],
        entries: [entries[1]!, duplicateReceipt],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }).kind,
    ).toBe("rejected");
    // and: an otherwise valid execution is rejected if its trusted receipt cannot be verified
    expect(
      reportExternalInventory(
        {
          inventory,
          verifiedPlans,
          entries,
          coordinator: "absent",
          allIn: { start: 0, end: 20 },
          approvalToAcceptance: { start: 10, end: 20 },
        },
        { execution: () => false },
      ).kind,
    ).toBe("rejected");
    // and: missing planning preserves the verified execution subtotal
    expect(
      reportExternalInventory({
        inventory,
        verifiedPlans,
        entries: [entries[1]!],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }),
    ).toMatchObject({
      kind: "reported",
      allInUsd: null,
      planningUsd: null,
      executionUsd: "3",
    });
    // and: a missing execution observation leaves a known planning subtotal intact
    expect(
      reportExternalInventory({
        inventory,
        verifiedPlans,
        entries: [entries[0]!],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }),
    ).toMatchObject({
      planningUsd: "2",
      allInUsd: null,
      approvalToAcceptanceUsd: null,
    });
    // and: a declared coordinator with missing evidence remains unknown
    const coordinator = {
      ...inventory[0]!,
      segmentId: "c",
      sessionId: "coordinator",
      category: "coordination" as const,
    };
    expect(
      reportExternalInventory({
        inventory: [...inventory, coordinator],
        verifiedPlans,
        entries,
        coordinator: "present",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }),
    ).toMatchObject({ kind: "reported", allInUsd: null });
    // and: execution without a trusted runner receipt is not a known charge
    expect(
      reportExternalInventory(
        {
          inventory: [{ ...inventory[1]!, approvedRef: null, source: "owner" }],
          verifiedPlans: [],
          entries: [
            {
              ...entries[1]!,
              approvedRef: null,
              source: "owner",
              runnerReceiptId: null,
            },
          ],
          coordinator: "absent",
          allIn: { start: 0, end: 20 },
          approvalToAcceptance: { start: 10, end: 20 },
        },
        { execution: () => false },
      ).kind,
    ).toBe("rejected");
    // and: observations cannot be relabeled for a different approved plan
    expect(
      reportExternalInventory({
        inventory,
        verifiedPlans,
        entries: [{ ...entries[0]!, approvedRef: "other" }, entries[1]!],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }).kind,
    ).toBe("rejected");
    // and: a declared plan reference must match the verified revision
    expect(
      reportExternalInventory({
        inventory,
        verifiedPlans: [
          { runId: "r", planningRevision: "rev", approvedRef: "other" },
        ],
        entries,
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }).kind,
    ).toBe("rejected");
    // and: overlapping evidence cannot be charged twice
    expect(
      reportExternalInventory({
        inventory: [inventory[0]!, { ...inventory[1]!, start: 9 }],
        verifiedPlans,
        entries: [entries[0]!, { ...entries[1]!, start: 9 }],
        coordinator: "absent",
        allIn: { start: 0, end: 20 },
        approvalToAcceptance: { start: 10, end: 20 },
      }).kind,
    ).toBe("rejected");
  });
});

describe("attributed usage record", () => {
  it("retains observed measurements separately without deriving unknowns", () => {
    // given: an independently measured role segment
    const record = {
      identity,
      requested: { model: "requested", effort: "high" },
      observed: { model: "actual", effort: null },
      durations: {
        run: 100,
        role: 80,
        queue: 10,
        model: null,
        check: 5,
        humanWait: 30,
        operatorEffort: null,
      },
      tools: { read: 2, write: 1, execute: 0, other: 0 },
      contextHighWater: null,
    };
    // when: recording it
    const outcome = recordUsage({ record });
    // then: elapsed workflow time and idle time do not fill unknown measurements
    expect(outcome).toMatchObject({
      kind: "recorded",
      record: {
        requested: { model: "requested" },
        observed: { model: "actual" },
        durations: { model: null, operatorEffort: null },
        contextHighWater: null,
      },
    });
    const extraTools = { ...record.tools, secret: 5 };
    expect(
      recordUsage({
        record: { ...record, tools: extraTools },
      }).kind,
    ).toBe("rejected");
    expect(
      recordUsage({
        record: { ...record, durations: { ...record.durations, queue: -1 } },
      }).kind,
    ).toBe("rejected");
  });
});

describe("usage rollups", () => {
  it("reports segment, role, scope and run totals without inferring unknown time or context", () => {
    // given: two independently measured segments in one role
    const base = {
      identity,
      requested: { model: "m", effort: null },
      observed: { model: "m", effort: null },
      durations: {
        run: 100,
        role: 20,
        queue: 2,
        model: 10,
        check: 1,
        humanWait: 0,
        operatorEffort: null,
      },
      tools: { read: 1, write: 0, execute: 0, other: 0 },
      contextHighWater: 80,
    };
    const first = {
      record: base,
      input: 100,
      cachedInput: 20,
      output: 20,
      reasoning: 5,
      chargeUsd: "1",
      knownChargeUsd: "1",
      observedContextHighWater: 80,
      estimate: { amountUsd: "0.5", basis: "historical", asOf: "2026-12-13" },
    };
    const second = {
      record: {
        ...base,
        identity: { ...identity, segmentId: "second" },
        contextHighWater: null,
      },
      input: 50,
      cachedInput: 10,
      output: 10,
      reasoning: 2,
      chargeUsd: null,
      knownChargeUsd: "1",
      observedContextHighWater: 90,
      estimate: null,
    };
    // when: reporting the predeclared segment inventory
    const report = aggregateUsage({
      expected: [identity, second.record.identity],
      entries: [first, second],
    });
    // then: rollups preserve time, observed high water and exact charges
    expect(report.kind).toBe("aggregated");
    if (report.kind === "aggregated") {
      expect(report.segments).toHaveLength(2);
      expect(report.roles[0]).toMatchObject({
        input: 150,
        cachedInput: 30,
        output: 30,
        reasoning: 7,
        read: 2,
        chargeUsd: null,
        knownChargeUsd: "2",
        observedContextHighWater: 90,
        estimateComplete: false,
        historicalEstimates: [
          {
            basis: "historical",
            asOf: "2026-12-13",
            knownUsd: "0.5",
            observations: 1,
          },
        ],
        contextHighWater: null,
        model: 20,
        operatorEffort: null,
      });
      expect(report.scopes[0]).toMatchObject({
        input: 150,
        chargeUsd: null,
        knownChargeUsd: "2",
      });
      expect(report.comparison).toMatchObject({
        input: 150,
        cachedInput: 30,
        reasoning: 7,
        chargeUsd: null,
      });
      expect(report.runs[0]).toMatchObject({
        input: 150,
        chargeUsd: null,
        runDuration: 100,
      });
    }
    // and: replaying a segment does not double-count it
    const replay = aggregateUsage({
      expected: [identity, second.record.identity],
      entries: [first, first, second],
    });
    expect(replay.kind).toBe("aggregated");
    if (replay.kind === "aggregated")
      expect(replay.runs[0]).toMatchObject({
        input: 150,
        chargeUsd: null,
        knownChargeUsd: "2",
      });
    // and: equivalent decimal and reordered object properties are a replay
    const reordered = {
      chargeUsd: "1.00",
      reasoning: first.reasoning,
      output: first.output,
      cachedInput: first.cachedInput,
      input: first.input,
      record: first.record,
      estimate: { ...first.estimate, amountUsd: "0.50" },
      knownChargeUsd: "1.0",
      observedContextHighWater: 80,
    };
    expect(
      aggregateUsage({ expected: [identity], entries: [first, reordered] })
        .kind,
    ).toBe("aggregated");
    // and: malformed charges reject before any arithmetic
    expect(
      aggregateUsage({
        expected: [identity],
        entries: [{ ...first, chargeUsd: "bad" }],
      }).kind,
    ).toBe("rejected");
    // and: conflicting receipt data is rejected
    expect(
      aggregateUsage({
        expected: [identity],
        entries: [first, { ...first, input: 101 }],
      }).kind,
    ).toBe("rejected");
    // and: a retry and concurrent replacement remain distinct and are all included
    const retry = {
      ...first,
      chargeUsd: "2",
      knownChargeUsd: "2",
      record: {
        ...base,
        identity: {
          ...identity,
          attemptId: "retry",
          segmentId: "retry-segment",
        },
      },
    };
    const replacement = {
      ...first,
      chargeUsd: "3",
      knownChargeUsd: "3",
      record: {
        ...base,
        identity: {
          ...identity,
          runId: "replacement",
          attemptId: "replacement-attempt",
          segmentId: "replacement-segment",
        },
        durations: { ...base.durations, run: 70 },
      },
    };
    const inventory = aggregateUsage({
      expected: [identity, retry.record.identity, replacement.record.identity],
      entries: [first, retry, replacement],
    });
    expect(inventory.kind).toBe("aggregated");
    if (inventory.kind === "aggregated") {
      expect(inventory.segments).toHaveLength(3);
      expect(inventory.runs).toHaveLength(2);
      expect(inventory.comparison).toMatchObject({
        input: 300,
        chargeUsd: "6",
        model: 30,
        runDuration: 170,
      });
    }
    // and: a missing inventory member makes totals unknown
    const missing = aggregateUsage({
      expected: [identity, second.record.identity],
      entries: [first],
    });
    expect(missing.kind).toBe("aggregated");
    if (missing.kind === "aggregated")
      expect(missing.runs[0]).toMatchObject({
        input: null,
        chargeUsd: null,
        contextHighWater: null,
      });
  });
});
