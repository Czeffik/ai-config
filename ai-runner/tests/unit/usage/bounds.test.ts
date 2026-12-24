import { describe, expect, it } from "vitest";
import {
  reconcileSegments,
  reportExternalInventory,
} from "../../../src/domain/usage/accounting.js";
import { summarizeUsage } from "../../../src/domain/usage.js";

const identity = {
  runId: "r",
  approvedRef: "p",
  scope: "card",
  scopeId: "c",
  role: "implementer",
  assignmentId: "a",
  attemptId: "t",
  segmentId: "s",
} as const;
const base = {
  identity,
  receiptId: "1",
  mode: "cumulative" as const,
  epoch: "0",
  sequence: 1,
  input: 100,
  cachedInput: 10,
  output: 100,
  reasoning: 10,
  context: null,
  chargeUsd: null,
};

describe("cumulative component bounds", () => {
  it("rejects an impossible total when component observations bridge null gaps", () => {
    // given: each original observation is individually plausible
    const missingWhole = {
      ...base,
      receiptId: "2",
      sequence: 2,
      input: null,
      cachedInput: 60,
      output: null,
      reasoning: 60,
    };
    const impossibleInput = {
      ...base,
      receiptId: "3",
      sequence: 3,
      input: 110,
      cachedInput: null,
      output: 150,
      reasoning: null,
    };
    const impossibleOutput = { ...impossibleInput, input: 150, output: 110 };
    // when: both sequences are reconciled
    // then: prior uncached and non-reasoning tokens cannot disappear
    expect(
      reconcileSegments({ observations: [base, missingWhole, impossibleInput] })
        .kind,
    ).toBe("rejected");
    expect(
      reconcileSegments({
        observations: [base, missingWhole, impossibleOutput],
      }).kind,
    ).toBe("rejected");
  });
  it("retains bounds inferred from a whole before its component is known", () => {
    // given: the first total implies at least 90 complement tokens after the component is observed
    const first = { ...base, cachedInput: null, reasoning: null };
    const partial = {
      ...base,
      receiptId: "2",
      sequence: 2,
      input: null,
      cachedInput: 10,
      output: null,
      reasoning: 10,
    };
    const final = {
      ...base,
      receiptId: "3",
      sequence: 3,
      input: 149,
      cachedInput: 60,
      output: 150,
      reasoning: 60,
    };
    // when: an impossible total and its boundary are supplied
    // then: each pair enforces the retained complement independently
    expect(
      reconcileSegments({ observations: [first, partial, final] }).kind,
    ).toBe("rejected");
    expect(
      reconcileSegments({
        observations: [first, partial, { ...final, input: 150, output: 149 }],
      }).kind,
    ).toBe("rejected");
    const reset = {
      ...base,
      receiptId: "4",
      epoch: "1",
      sequence: 4,
      input: 1,
      cachedInput: 0,
      output: 1,
      reasoning: 0,
    };
    expect(
      reconcileSegments({
        observations: [first, partial, { ...final, input: 150 }, reset],
      }).kind,
    ).toBe("reconciled");
  });
  it("uses final cumulative readings while preserving unknown incremental contributions", () => {
    // given: one missing intermediate counter and charge
    const first = { ...base, cachedInput: null, input: 100, chargeUsd: "1" };
    const middle = {
      ...first,
      receiptId: "2",
      sequence: 2,
      input: null,
      chargeUsd: null,
    };
    const last = {
      ...first,
      receiptId: "3",
      sequence: 3,
      input: 150,
      chargeUsd: "3",
    };
    // when: cumulative and incremental streams are reconciled
    const cumulative = reconcileSegments({
      observations: [first, middle, last],
    });
    const incremental = reconcileSegments({
      observations: [first, middle, last].map((o) => ({
        ...o,
        mode: "incremental" as const,
      })),
    });
    // then: the final cumulative value covers the gap, while increments do not
    expect(cumulative.kind).toBe("reconciled");
    if (cumulative.kind === "reconciled")
      expect(cumulative.segments[0]).toMatchObject({
        input: 150,
        chargeUsd: "3",
      });
    expect(incremental.kind).toBe("reconciled");
    if (incremental.kind === "reconciled")
      expect(incremental.segments[0]).toMatchObject({
        input: null,
        chargeUsd: null,
      });
  });
  it("accepts the exact lower bound and clears it on a declared reset", () => {
    // given: the retained complements are 90 and the latest components are 60
    const partial = {
      ...base,
      receiptId: "2",
      sequence: 2,
      input: null,
      cachedInput: 60,
      output: null,
      reasoning: 60,
    };
    const boundary = {
      ...base,
      receiptId: "3",
      sequence: 3,
      input: 150,
      cachedInput: null,
      output: 150,
      reasoning: null,
    };
    const reset = {
      ...base,
      receiptId: "4",
      epoch: "1",
      sequence: 4,
      input: 1,
      cachedInput: 0,
      output: 1,
      reasoning: 0,
    };
    // when: reconciling the exact boundary followed by a reset
    const result = reconcileSegments({
      observations: [base, partial, boundary, reset],
    });
    // then: the independent epoch is valid
    expect(result.kind).toBe("reconciled");
  });
});

describe("planning inventory coverage", () => {
  it("distinguishes an explicitly empty planning inventory from an unavailable inventory", () => {
    // given: an independently observed execution and no declared planning sessions
    const execution = {
      sessionId: "e",
      role: "execution" as const,
      amountUsd: "3",
    };
    // when: the complete empty declaration is supplied
    const declared = summarizeUsage({
      expectedPlanningSessions: [],
      expectedExecutionSessions: ["e"],
      observations: [execution],
    });
    // then: the declared absence is zero and the total is known
    expect(declared).toMatchObject({
      kind: "reported",
      planningUsd: "0",
      executionUsd: "3",
      totalUsd: "3",
    });
    // and: an unavailable inventory is invalid input, not an attested absence
    const unavailable = {
      expectedExecutionSessions: ["e"],
      observations: [execution],
    };
    expect(
      summarizeUsage(unavailable as Parameters<typeof summarizeUsage>[0]).kind,
    ).toBe("rejected");
    // and: a declared but unobserved planning session keeps its subtotal unknown
    expect(
      summarizeUsage({
        expectedPlanningSessions: ["p"],
        expectedExecutionSessions: ["e"],
        observations: [execution],
      }),
    ).toMatchObject({
      kind: "reported",
      planningUsd: null,
      executionUsd: "3",
      totalUsd: null,
    });
  });
});

describe("external inventory entry point", () => {
  it("distinguishes an explicitly empty planning inventory from an unavailable inventory", () => {
    // given: one trusted execution and an explicit inventory with no planning segment
    const execution = {
      sessionId: "e",
      segmentId: "s",
      runId: "r",
      planningRevision: "rev",
      approvedRef: "p",
      attemptId: "a",
      source: "runner",
      start: 0,
      end: 10,
      category: "execution" as const,
      chargeUsd: "3",
      runnerReceiptId: "receipt",
    };
    const {
      chargeUsd: _amount,
      runnerReceiptId: _receipt,
      ...declaration
    } = execution;
    const command = {
      inventory: [declaration],
      verifiedPlans: [
        { runId: "r", planningRevision: "rev", approvedRef: "p" },
      ],
      entries: [execution],
      coordinator: "absent" as const,
      allIn: { start: 0, end: 10 },
      approvalToAcceptance: { start: 0, end: 10 },
    };
    const evidence = { execution: () => true };
    // when: the complete inventory is supplied
    // then: its explicit lack of planning is known zero
    expect(reportExternalInventory(command, evidence)).toMatchObject({
      kind: "reported",
      planningUsd: "0",
      executionUsd: "3",
      allInUsd: "3",
    });
    // and: an unavailable inventory is rejected without throwing
    const { inventory: _inventory, ...missing } = command;
    expect(
      reportExternalInventory(
        missing as unknown as Parameters<typeof reportExternalInventory>[0],
        evidence,
      ).kind,
    ).toBe("rejected");
  });
  it("rejects missing and invalid coordinator declarations and unknown categories", () => {
    // given: an inventory decoded from an untyped source
    const entry = {
      sessionId: "e",
      segmentId: "s",
      runId: "r",
      planningRevision: "rev",
      approvedRef: "p",
      attemptId: "a",
      source: "runner",
      start: 0,
      end: 10,
      category: "execution",
      chargeUsd: "3",
      runnerReceiptId: "receipt",
    };
    const {
      chargeUsd: _amount,
      runnerReceiptId: _receipt,
      ...declaration
    } = entry;
    const command = {
      inventory: [declaration],
      verifiedPlans: [
        { runId: "r", planningRevision: "rev", approvedRef: "p" },
      ],
      entries: [entry],
      coordinator: "absent",
      allIn: { start: 0, end: 10 },
      approvalToAcceptance: { start: 0, end: 10 },
    };
    let verified = 0;
    const evidence = {
      execution: () => {
        verified++;
        return true;
      },
    };
    const invoke = (value: unknown) =>
      reportExternalInventory(
        value as Parameters<typeof reportExternalInventory>[0],
        evidence,
      );
    // when: coordinator is omitted, null or unrecognized
    const { coordinator: _coordinator, ...missing } = command;
    // then: none can imply an attested absence
    for (const value of [
      missing,
      { ...command, coordinator: null },
      { ...command, coordinator: "unexpected" },
    ])
      expect(invoke(value).kind).toBe("rejected");
    // and: an explicit unknown remains unknown
    expect(invoke({ ...command, coordinator: "unknown" })).toMatchObject({
      kind: "reported",
      coordinationUsd: null,
      allInUsd: null,
    });
    // and: a typo cannot disguise execution in both declaration and observation
    verified = 0;
    expect(
      invoke({
        ...command,
        inventory: [{ ...declaration, category: "executoin" }],
        entries: [{ ...entry, category: "executoin", runnerReceiptId: null }],
      }).kind,
    ).toBe("rejected");
    expect(verified).toBe(0);
    // and: invalid declarations and observations are rejected independently
    expect(
      invoke({
        ...command,
        inventory: [{ ...declaration, category: "executoin" }],
        entries: [],
      }).kind,
    ).toBe("rejected");
    expect(
      invoke({
        ...command,
        entries: [{ ...entry, category: "executoin", runnerReceiptId: null }],
      }).kind,
    ).toBe("rejected");
  });
});
