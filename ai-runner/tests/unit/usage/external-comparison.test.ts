import { expect, it } from "vitest";
import {
  reconcileExternalClaims,
  type ExternalClaim,
} from "../../../src/domain/usage/external-comparison.js";

const planning: ExternalClaim = {
  runId: "first",
  source: "provider-meter",
  sourceKind: "provider-export",
  category: "planning",
  sessionId: "planning-session",
  segmentId: "planning-segment",
  attemptId: "planning-attempt",
  assignmentId: "planning-assignment",
  start: 10,
  end: 12,
  observation: { at: 12, pricingSource: "invoice", chargeUsd: "2" },
};

it("quarantines every copy of shared evidence if a different overlapping claim disputes it", () => {
  // given: a shared planning interval, a partial overlap and an adjacent interval
  const second = { ...planning, runId: "second" };
  const overlap = {
    ...planning,
    runId: "third",
    segmentId: "overlap",
    start: 11,
  };
  const adjacent = {
    ...planning,
    runId: "third",
    segmentId: "adjacent",
    start: 12,
    end: 13,
  };

  // when: reconciling the selected runs independently of their order
  const result = reconcileExternalClaims(
    [second, adjacent, overlap, planning],
    [],
  );

  // then: neither copy contributes, and the next nonoverlapping interval is usable
  expect(result).toEqual(
    new Map([
      [planning, "quarantined"],
      [second, "quarantined"],
      [overlap, "quarantined"],
    ]),
  );
  expect(result.has(adjacent)).toBe(false);
});

it.each(["sessionId", "segmentId", "attemptId", "assignmentId"] as const)(
  "quarantines an external claim that reuses the runner's %s",
  (identity) => {
    // given: a selected run owns a runner reservation with a colliding identity
    const runner = {
      sessionId: "runner-session",
      segmentId: "runner-segment",
      attemptId: "runner-attempt",
      assignmentId: "runner-assignment",
      [identity]: planning[identity],
    };

    // when: reconciling the selected evidence
    const result = reconcileExternalClaims([planning], [runner]);

    // then: the external claim cannot collect the runner's observation
    expect(result.get(planning)).toBe("quarantined");
  },
);

it("does not share planning declared by one run without the matching observation", () => {
  // given: the same external segment is expected in two independently scoped runs
  const missing = { ...planning, runId: "second", observation: null };

  // when: only the first declaration has independently observed evidence
  const result = reconcileExternalClaims([planning, missing], []);

  // then: the second scope contributes no inferred evidence
  expect(result).toEqual(
    new Map([
      [planning, "quarantined"],
      [missing, "quarantined"],
    ]),
  );
});

it("preserves a local quarantine without an observed charge or a selected runner identity", () => {
  // given: a disputed declaration and a separate adjacent interval
  const quarantined = {
    ...planning,
    locallyQuarantined: true as const,
    observation: null,
  };
  const adjacent = {
    ...planning,
    runId: "second",
    segmentId: "adjacent",
    start: 12,
    end: 13,
  };

  // when: reconciling the two claims without their local runner evidence
  const result = reconcileExternalClaims([quarantined, adjacent], []);

  // then: only the disputed declaration belongs to the quarantine
  expect(result).toEqual(new Map([[quarantined, "quarantined"]]));
});
