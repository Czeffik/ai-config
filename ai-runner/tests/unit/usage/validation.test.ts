import { describe, expect, it } from "vitest";
import {
  aggregateUsage,
  estimateHistorical,
  reconcileSegments,
  recordUsage,
  reportComparison,
  reportExternalInventory,
} from "../../../src/domain/usage/accounting.js";

const identity = {
  runId: "r",
  approvedRef: "p",
  scope: "card",
  scopeId: "c",
  role: "implementer",
  assignmentId: "a",
  attemptId: "t",
  segmentId: "s",
};
const observation = {
  identity,
  receiptId: "r1",
  mode: "cumulative",
  epoch: "0",
  sequence: 1,
  input: 123,
  cachedInput: 0,
  output: 4,
  reasoning: 1,
  context: null,
  chargeUsd: "3",
};
const run = {
  id: "r",
  status: "accepted",
  chargeUsd: "3",
  receiptId: "receipt",
  acceptedHead: "head",
  verified: true,
  ownerAccepted: true,
};
const record = {
  identity,
  requested: { model: "m", effort: null },
  observed: { model: "m", effort: null },
  durations: {
    run: 1,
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
const rollup = {
  record,
  input: 1,
  cachedInput: 0,
  output: 1,
  reasoning: 0,
  chargeUsd: "3",
  knownChargeUsd: "3",
  observedContextHighWater: null,
  estimate: null,
};
const external = {
  sessionId: "s",
  segmentId: "s",
  runId: "r",
  planningRevision: "rev",
  approvedRef: "p",
  attemptId: "t",
  source: "runner",
  start: 0,
  end: 1,
  category: "execution",
  chargeUsd: "3",
  runnerReceiptId: "receipt",
};
const {
  chargeUsd: _amount,
  runnerReceiptId: _receipt,
  ...declaration
} = external;
const externalCommand = {
  inventory: [declaration],
  verifiedPlans: [{ runId: "r", planningRevision: "rev", approvedRef: "p" }],
  entries: [external],
  coordinator: "absent",
  allIn: { start: 0, end: 1 },
  approvalToAcceptance: { start: 0, end: 1 },
};

describe("untyped accounting input validation", () => {
  it("rejects malformed comparison inputs before any evidence call", () => {
    // given: individual bad fields, including missing status, wrong booleans and numeric charges
    const command = { expectedRunIds: ["r"], runs: [run], equalGates: true };
    const { status: _status, ...withoutStatus } = run;
    const invalid = [
      null,
      {},
      { ...command, expectedRunIds: [4] },
      { ...command, equalGates: "true" },
      {
        expectedRunIds: ["r", "second"],
        equalGates: true,
        runs: [
          run,
          {
            ...withoutStatus,
            id: "second",
            receiptId: "second-receipt",
            acceptedHead: "second-head",
          },
        ],
      },
      ...[
        withoutStatus,
        { ...run, status: "unknown" },
        { ...run, verified: "yes" },
        { ...run, ownerAccepted: null },
        { ...run, id: 2 },
        { ...run, receiptId: "" },
        { ...run, chargeUsd: 3 },
      ].map((r) => ({ ...command, runs: [r] })),
    ];
    let calls = 0;
    const double = {
      acceptance: () => {
        calls++;
        return true;
      },
      comparableGates: () => {
        calls++;
        return true;
      },
      charge: () => {
        calls++;
        return true;
      },
    };
    // when: each untyped command is evaluated
    // then: it returns a rejection without consulting evidence or throwing
    for (const value of invalid)
      expect(reportComparison(value as never, double).kind).toBe("rejected");
    expect(calls).toBe(0);
  });
  it("rejects malformed observations, identities, modes and charge types", () => {
    // given: malformed observations and commands
    const invalid = [
      null,
      {},
      { observations: null },
      {
        observations: [
          { ...observation, mode: "cummulative" },
          {
            ...observation,
            mode: "cummulative",
            receiptId: "r2",
            sequence: 2,
            input: 130,
          },
        ],
      },
      ...[
        { ...observation, mode: "cummulative" },
        { ...observation, chargeUsd: 3 },
        { ...observation, identity: null },
        { ...observation, identity: { ...identity, role: "invented" } },
        { ...observation, identity: { ...identity, runId: 7 } },
        { ...observation, sequence: "1" },
        { ...observation, input: -1 },
        { ...observation, context: undefined },
      ].map((o) => ({ observations: [o] })),
    ];
    // when and then: malformed inputs yield a rejection without arithmetic or throws
    for (const value of invalid)
      expect(reconcileSegments(value as never).kind).toBe("rejected");
  });
  it("rejects malformed external, attribution and aggregate data", () => {
    // given: bad external IDs, types, windows, money and nested data
    const badExternal = [
      null,
      {},
      { ...externalCommand, inventory: [null] },
      { ...externalCommand, verifiedPlans: [null] },
      { ...externalCommand, allIn: null },
      { ...externalCommand, entries: [{ ...external, chargeUsd: 3 }] },
      { ...externalCommand, inventory: [{ ...declaration, runId: 1 }] },
      { ...externalCommand, coordinator: false },
    ];
    // when and then: all malformed records reject without reaching the evidence port
    let calls = 0;
    for (const value of badExternal)
      expect(
        reportExternalInventory(value as never, {
          execution: () => {
            calls++;
            return true;
          },
        }).kind,
      ).toBe("rejected");
    expect(calls).toBe(0);
    for (const value of [
      null,
      {},
      { record: null },
      { record: { ...record, identity: {} } },
      { record: { ...record, requested: null } },
      { record: { ...record, durations: { ...record.durations, queue: "0" } } },
      { record: { ...record, tools: { ...record.tools, read: -1 } } },
    ])
      expect(recordUsage(value as never).kind).toBe("rejected");
    for (const value of [
      null,
      {},
      { expected: [null], entries: [] },
      { expected: [identity], entries: [null] },
      { expected: [identity], entries: [{ ...rollup, chargeUsd: 3 }] },
      {
        expected: [identity],
        entries: [
          {
            ...rollup,
            estimate: { amountUsd: 1, basis: "b", asOf: "2026-01-01" },
          },
        ],
      },
    ])
      expect(aggregateUsage(value as never).kind).toBe("rejected");
  });
  it("returns unavailable for malformed historical trace input", () => {
    // given: malformed traces
    const trace = {
      model: "gpt-6.2-sol",
      turns: 1,
      delegated: false,
      input: 1,
      cachedInput: 0,
      output: 1,
      cacheWriteInput: 0,
    };
    // when and then: malformed fields cannot produce a price or an exception
    for (const value of [
      null,
      {},
      { ...trace, model: null },
      { ...trace, delegated: "false" },
      { ...trace, input: "1" },
      { ...trace, turns: true },
    ])
      expect(estimateHistorical(value as never).kind).toBe("unavailable");
  });
});
