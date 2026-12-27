import { expect, it } from "vitest";
import {
  preventedDefect,
  reportRoleValue,
} from "../../../src/interfaces/roles/index.js";
import {
  capture,
  checkedDefect,
  reportSnapshot,
  reproductionReader,
} from "../../fixtures/roles/report.js";

it("connects an independently reproduced failure and fresh pass to a finding and trusted attempt costs", async () => {
  // given: two preserved observations captured separately from the real F6 Docker checker
  const evidence = checkedDefect();
  expect(capture.sourceCommit).toBe("06df92c06f9e47de71c558c91b8e75e2d3c942d8");
  expect(capture.observations.map(({ cleanup }) => cleanup)).toEqual([
    "confirmed",
    "confirmed",
  ]);
  // when: projecting the corroborated case and private role costs
  const defect = preventedDefect(evidence, reproductionReader());
  expect(defect).toEqual({
    findingId: evidence.findingId,
    scenario: "card-check",
    before: evidence.before.record.execution.receipt.id,
    after: evidence.after.record.execution.receipt.id,
    kind: "defect",
  });
  const result = await reportRoleValue(
    { kind: "run", runId: evidence.recheck.runId },
    { read: async () => reportSnapshot([defect]) },
    new Uint8Array(32).fill(17),
  );
  // then: first-pass failure, the recheck and each independently metered attempt stay correlated
  expect(result.kind).toBe("reported");
  if (result.kind !== "reported") return;
  expect(result.totals?.chargeUsd).toBe("3");
  expect(result.reviews).toMatchObject([
    {
      identity: result.attempts[1]!.identity,
      firstPass: "blocked",
      corrections: 1,
      prevented: [
        {
          kind: "defect",
          evidence: [{ before: expect.any(String), after: expect.any(String) }],
        },
      ],
    },
  ]);
  expect(
    result.attempts.map(({ identity, chargeUsd }) => [
      identity.role,
      chargeUsd,
    ]),
  ).toEqual([
    ["implementer", "1.25"],
    ["reviewer", "0.75"],
    ["correction", "0.7"],
    ["reviewer", "0.3"],
  ]);
  expect(result.attempts[3]!.followUpTo).toBe(
    result.attempts[2]!.identity.attemptId,
  );
  expect(JSON.stringify(result)).not.toContain(
    evidence.before.record.execution.receipt.id,
  );
});

it("keeps unavailable usage unknown and rejects unsupported prevention claims", async () => {
  // given: a prevention claim whose recheck or independent observations changed
  const evidence = checkedDefect();
  // when: attempting to substitute an old or unrelated observation or finding
  expect(
    preventedDefect(
      { ...evidence, after: evidence.before },
      reproductionReader(),
    ),
  ).toBeNull();
  expect(
    preventedDefect(
      { ...evidence, findingId: "disputed-other-finding" },
      reproductionReader(),
    ),
  ).toBeNull();
  expect(
    preventedDefect(
      {
        ...evidence,
        recheck: { ...evidence.recheck, planRef: "unrelated-plan" },
      },
      reproductionReader(),
    ),
  ).toBeNull();
  expect(
    preventedDefect(
      {
        ...evidence,
        before: { ...evidence.before, probe: null },
      },
      reproductionReader(),
    ),
  ).toBeNull();
  // then: separately recorded costs remain accountable without inventing the missing charge
  const result = await reportRoleValue(
    { kind: "run", runId: evidence.recheck.runId },
    { read: async () => reportSnapshot([], false) },
    new Uint8Array(32).fill(17),
  );
  expect(result.kind).toBe("reported");
  if (result.kind !== "reported") return;
  expect(result.totals?.chargeUsd).toBeNull();
  expect(result.attempts.map(({ chargeUsd }) => chargeUsd)).toEqual([
    null,
    "0.75",
    "0.7",
    "0.3",
  ]);
});

it("cannot attribute a reproduction to another finding in the same recheck", () => {
  // given: independently observed refund arithmetic before and after the correction
  const evidence = checkedDefect();
  // when: attributing it to a separate missing-test finding the same review resolved
  const other = "missing-deduction-test";
  expect(
    preventedDefect(
      {
        ...evidence,
        findingId: other,
        recheck: {
          ...evidence.recheck,
          requiredFindingIds: [evidence.findingId, other],
        },
      },
      reproductionReader(),
    ),
  ).toBeNull();
});

it("excludes a behavioral probe if npm failed before the checker could run it", () => {
  const evidence = checkedDefect();
  const execution = evidence.before.record.execution;
  if (execution.receipt.version !== 1) throw new Error("Expected npm fixture");
  expect(
    preventedDefect(
      {
        ...evidence,
        before: {
          ...evidence.before,
          record: {
            ...evidence.before.record,
            execution: {
              ...execution,
              receipt: { ...execution.receipt, observedExitCode: 1 },
            },
          },
        },
      },
      reproductionReader(),
    ),
  ).toBeNull();
});

it("requires the actual independently recorded probe rather than an alternate failure digest", () => {
  const evidence = checkedDefect();
  expect(
    preventedDefect(
      {
        ...evidence,
        before: {
          ...evidence.before,
          probe: {
            exitCode: 0,
            outputDigest: "sha256:" + "1".repeat(64),
            passed: false,
          },
        },
      },
      reproductionReader(),
    ),
  ).toBeNull();
});

it.each([0, 1])(
  "excludes an artifact from unsuccessful stdout probe exit %s even when both were recorded",
  (exitCode) => {
    const evidence = checkedDefect();
    const execution = evidence.before.record.execution;
    const before = {
      probe: {
        exitCode,
        outputDigest: "sha256:" + "1".repeat(64),
        passed: false,
      },
      record: {
        ...evidence.before.record,
        execution: {
          ...execution,
          receipt: {
            ...execution.receipt,
            observedDigest: "sha256:" + "2".repeat(64),
          },
        },
      },
    };
    const combined = { ...evidence, before };
    expect(preventedDefect(combined, reproductionReader(combined))).toBeNull();
  },
);

it("requires successful artifact collection after the corrected stdout probe", () => {
  const evidence = checkedDefect();
  const execution = evidence.after.record.execution;
  const after = {
    ...evidence.after,
    record: {
      ...evidence.after.record,
      execution: {
        ...execution,
        receipt: {
          ...execution.receipt,
          observedDigest: null,
          passed: false,
        },
      },
    },
  };
  const combined = { ...evidence, after };
  expect(preventedDefect(combined, reproductionReader(combined))).toBeNull();
});
