import { expect, it } from "vitest";
import type { OrdinaryReviewSettlement } from "../../../src/domain/coordination/ordinary-delivery.js";
import { jvmOrdinaryCommitFixture } from "./jvm-ordinary-commit-fixture.js";

it("carries the exact passing JVM card settlement and reservation into the guarded commit decision", async () => {
  // given: a stopped worker, passing check and settled independent review with an advisory
  const { decide, guard, port, receipt, request, reservation, settlement } =
    await jvmOrdinaryCommitFixture();
  port.codeReview.mockClear();
  port.ordinaryReview.mockClear();
  // when: requesting a commit for the reviewed candidate
  const decision = decide();
  // then: the guard can compare the same records before reserving the ref effect
  expect(decision).toMatchObject({
    kind: "eligible",
    jvmReview: { reservation, settlement },
    delivery: { proof: { codeReview: receipt } },
    reservation: {
      id: guard.reservationId,
      expectedVersion: guard.expectedVersion,
      target: {
        update: {
          commit: request.intent.commit,
          tree: request.intent.tree,
          parents: [request.intent.parent],
        },
      },
    },
  });
  if (decision.kind !== "eligible") throw Error(decision.reason);
  expect(Object.isFrozen(decision)).toBe(true);
  expect(port.jvmCardProof).toHaveBeenCalledExactlyOnceWith({
    kind: "prepare",
    runId: request.intent.runId,
    planRef: request.planRef,
    cardId: request.intent.cardId,
    integrationId: request.integrationId,
  });
  expect(port.codeReview).toHaveBeenCalledExactlyOnceWith(receipt.review.id);
  expect(port.ordinaryReview).toHaveBeenCalledExactlyOnceWith(
    receipt.review.attemptId,
  );
  expect(port.ordinaryReviewSettlement).toHaveBeenCalledExactlyOnceWith(
    receipt.review.attemptId,
  );
});

type SettlementChange = (
  record: OrdinaryReviewSettlement,
) => OrdinaryReviewSettlement | null;

it.each<[string, SettlementChange]>([
  ["missing settlement", () => null],
  [
    "different attempt",
    (s) => ({ ...s, intent: { ...s.intent, attemptId: "another-attempt" } }),
  ],
  [
    "future settlement",
    (s) => ({ ...s, recordedVersion: s.recordedVersion + 1 }),
  ],
  [
    "stale recorded version",
    (s) => ({ ...s, recordedVersion: s.recordedVersion - 1 }),
  ],
  [
    "another approval",
    (s) => ({
      ...s,
      intent: { ...s.intent, approvalProofId: "another-approval" },
    }),
  ],
  [
    "proof from an older candidate generation",
    (s) => ({
      ...s,
      expected: {
        ...s.expected,
        proof: {
          ...s.expected.proof,
          gate: {
            ...s.expected.proof.gate,
            subject: { ...s.expected.proof.gate.subject, generation: 0 },
          },
        },
      },
    }),
  ],
  [
    "paused disposition",
    (s) => ({ ...s, intent: { ...s.intent, disposition: "pause" } }),
  ],
  [
    "blocking result",
    (s) => ({
      ...s,
      intent: {
        ...s.intent,
        result: { version: 1, kind: "blocked", findings: [] },
      },
    }),
  ],
  [
    "different assignment ref",
    (s) => ({
      ...s,
      intent: {
        ...s.intent,
        assignment: { ...s.intent.assignment, ref: "another-ref" },
      },
    }),
  ],
  [
    "self-review assignment",
    (s) => ({
      ...s,
      intent: {
        ...s.intent,
        assignment: {
          ...s.intent.assignment,
          reviewer: s.intent.subject.worker,
        },
      },
    }),
  ],
  [
    "omitted advisory",
    (s) => ({
      ...s,
      intent: {
        ...s.intent,
        result: { version: 1, kind: "passed", findings: [] },
      },
    }),
  ],
])(
  "rejects %s even with the current passing JVM code-review receipt",
  async (_case, change) => {
    // given: a correct receipt and an inconsistent independently loaded settlement
    const { decide, port, settlement } = await jvmOrdinaryCommitFixture();
    port.ordinaryReviewSettlement.mockReturnValueOnce(change(settlement));
    // when: requesting the guarded commit
    const decision = decide();
    // then: there is no reservation for the Git effect
    expect(decision).toEqual({
      kind: "rejected",
      reason: "ordinary-card-evidence-unverified",
    });
  },
);

it("rejects a JVM card review reservation for a different worker", async () => {
  // given: the review receipt and settlement still identify the real candidate
  const { decide, port, reservation } = await jvmOrdinaryCommitFixture();
  port.ordinaryReview.mockReturnValueOnce({
    ...reservation,
    intent: { ...reservation.intent, worker: "unrelated-worker" },
  });
  // when: the original review reservation no longer binds that worker
  const decision = decide();
  // then: the commit cannot be reserved
  expect(decision).toEqual({
    kind: "rejected",
    reason: "ordinary-card-evidence-unverified",
  });
});
