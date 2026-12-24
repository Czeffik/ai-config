import { describe, expect, it } from "vitest";
import {
  aggregateUsage,
  estimateHistorical,
  reportComparison,
} from "../../../src/domain/usage/accounting.js";

const run = {
  id: "a",
  status: "accepted" as const,
  chargeUsd: "1",
  receiptId: "one",
  acceptedHead: "ha",
  verified: true,
  ownerAccepted: true,
};
const identity = {
  runId: "a",
  approvedRef: "p",
  scope: "card" as const,
  scopeId: "c",
  role: "implementer" as const,
  assignmentId: "a",
  attemptId: "t",
  segmentId: "s",
};
const record = {
  identity,
  requested: { model: "m", effort: null },
  observed: { model: "m", effort: null },
  durations: {
    run: Number.MAX_SAFE_INTEGER,
    role: 1,
    queue: 0,
    model: 1,
    check: 0,
    humanWait: 0,
    operatorEffort: null,
  },
  tools: { read: 0, write: 0, execute: 0, other: 0 },
  contextHighWater: null,
};

describe("stable evidence and rollup arithmetic", () => {
  it("reads each acceptance once and reuses the result for eligibility", () => {
    // given: two acceptance claims and a port that changes its answer for the second
    const other = { ...run, id: "b", receiptId: "two", acceptedHead: "hb" };
    const calls: string[] = [];
    const evidence = {
      charge: () => true,
      comparableGates: () => true,
      acceptance: (id: string) => {
        calls.push(id);
        return id === "a" || calls.filter((value) => value === "b").length > 1;
      },
    };
    // when: both runs are compared
    const result = reportComparison(
      { expectedRunIds: ["a", "b"], runs: [run, other], equalGates: true },
      evidence,
    );
    // then: a later hypothetical answer cannot change the observed result
    expect(result).toMatchObject({
      kind: "reported",
      accepted: 1,
      savingsEligible: false,
    });
    expect(calls).toEqual(["a", "b"]);
  });
  it("accepts a historical estimate directly and makes overflow unknown", () => {
    // given: an estimated segment and an independently measured concurrent run
    const estimate = estimateHistorical({
      model: "gpt-6.2-sol",
      turns: 1,
      delegated: false,
      input: 100,
      cachedInput: 0,
      output: 1,
      cacheWriteInput: 0,
    });
    expect(estimate.kind).toBe("estimated");
    if (estimate.kind !== "estimated")
      throw new Error("Expected a historical estimate");
    const first = {
      record,
      input: 100,
      cachedInput: 0,
      output: 1,
      reasoning: 0,
      chargeUsd: "1",
      knownChargeUsd: "1",
      observedContextHighWater: null,
      estimate,
    };
    const second = {
      ...first,
      record: {
        ...record,
        identity: { ...identity, runId: "b", segmentId: "s2" },
        durations: { ...record.durations, run: 1 },
      },
    };
    // when: the inventory is aggregated
    const result = aggregateUsage({
      expected: [identity, second.record.identity],
      entries: [first, second],
    });
    // and: equivalent estimates with and without their outcome tag replay idempotently
    const { kind: _kind, ...untagged } = estimate;
    expect(
      aggregateUsage({
        expected: [identity],
        entries: [first, { ...first, estimate: untagged }],
      }).kind,
    ).toBe("aggregated");
    // then: dated estimates compose and unsafe elapsed sums are not rounded
    expect(result.kind).toBe("aggregated");
    if (result.kind === "aggregated")
      expect(result.comparison).toMatchObject({
        runDuration: null,
        estimateComplete: true,
        historicalEstimates: [{ observations: 2, asOf: "2026-12-13" }],
      });
  });
});
