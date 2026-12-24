import { describe, expect, it } from "vitest";
import {
  reviewEvidence,
  roleTransition,
  usageImport,
  question,
  questionAnswer,
  classifyAnswer,
  conflictPacket,
  outboxEvent,
  deliveryObservation,
  commitIntent,
  syncIntent,
  reconciliation,
  attemptReservation,
} from "../../src/domain/operations.js";

describe("versioned operation evidence", () => {
  it("rejects self-review and unknown finding severity", () => {
    // given: an independent review of an exact candidate
    const review = {
      version: 1,
      id: "review-1",
      planRef: "plan-1",
      attemptId: "attempt-1",
      candidate: "a".repeat(40),
      reviewedRef: "card-1",
      scope: "card",
      worker: "worker-1",
      reviewer: "reviewer-1",
      findings: [
        {
          id: "finding-1",
          location: "src/example.ts",
          severity: "should-fix",
          priority: "P1",
          rule: "architecture",
          trigger: "Adapter is bypassed",
          impact: "Validation is skipped",
          evidence: ["evidence-1"],
          reproduction: "Run the check",
          expectedResolution: "Use the domain port",
        },
      ],
    };
    expect(
      reviewEvidence.safeParse({
        ...review,
        findings: [{ ...review.findings[0], impact: "" }],
      }).success,
    ).toBe(false);
    // when: valid, self-reviewed and unrecognized results are parsed
    // then: only the independent known result is accepted
    expect(Object.isFrozen(reviewEvidence.parse(review).findings)).toBe(true);
    expect(
      reviewEvidence.safeParse({ ...review, reviewer: "worker-1" }).success,
    ).toBe(false);
    expect(
      reviewEvidence.safeParse({
        ...review,
        findings: [{ ...review.findings[0], severity: "unknown" }],
      }).success,
    ).toBe(false);
  });
  it("requires a role result, event and evidence in a single transition intent", () => {
    // given: an intent for the reserved attempt
    const intent = {
      version: 1,
      id: "transition-1",
      runId: "run-1",
      planRef: "plan-1",
      expectedStateVersion: 3,
      attemptId: "attempt-1",
      result: "completed",
      eventId: "event-1",
      evidenceIds: ["receipt-1"],
    };
    // when: a complete and unlinked intent are parsed
    // then: the outcome cannot be recorded without evidence
    expect(Object.isFrozen(roleTransition.parse(intent).evidenceIds)).toBe(
      true,
    );
    expect(
      roleTransition.safeParse({ ...intent, evidenceIds: [] }).success,
    ).toBe(false);
  });
  it("binds answers to the exact question generation", () => {
    // given: a recorded question and a clarification
    const q = {
      version: 1,
      id: "question-1",
      planRef: "plan-1",
      generation: 1,
      cardIds: ["card-1"],
      consequence: "The card pauses",
      recommendation: "Choose A",
    };
    const answer = {
      version: 1,
      questionId: q.id,
      generation: q.generation,
      kind: "clarification",
      text: "Choose A",
      operator: "operator-1",
    };
    // when: both forms and an invalid generation are parsed
    // then: only bound, positive generations are accepted
    expect(question.safeParse(q).success).toBe(true);
    expect(questionAnswer.safeParse(answer).success).toBe(true);
    expect(questionAnswer.safeParse({ ...answer, generation: 0 }).success).toBe(
      false,
    );
    expect(classifyAnswer(q, answer)).toEqual({
      version: 1,
      kind: "clarified",
    });
    expect(classifyAnswer(q, { ...answer, generation: 2 }).kind).toBe(
      "rejected",
    );
    expect(
      classifyAnswer(q, { ...answer, kind: "requirement-change" }).kind,
    ).toBe("replan");
  });
  it("binds an outbox event and delivery to a run, attempt and consumer", () => {
    // given: a synthetic committed role outcome and one consumer delivery
    const event = {
      version: 1,
      id: "event-1",
      runId: "run-1",
      planRef: "plan-1",
      transitionId: "transition-1",
      attemptId: "attempt-1",
      kind: "role-result",
      evidenceIds: ["receipt-1"],
    };
    const delivery = {
      version: 1,
      eventId: event.id,
      consumerId: "review-consumer",
      deliveryCount: 1,
      state: "acknowledged",
    };
    // when: both complete and incomplete records are parsed
    // then: consumers and events have stable identities
    expect(outboxEvent.safeParse(event).success).toBe(true);
    expect(deliveryObservation.safeParse(delivery).success).toBe(true);
    expect(outboxEvent.safeParse({ ...event, attemptId: "" }).success).toBe(
      false,
    );
    expect(
      deliveryObservation.safeParse({ ...delivery, consumerId: "" }).success,
    ).toBe(false);
  });
  it("binds a reserved role attempt to the approved assignment and owned worktree", () => {
    // given: an explicit synthetic role reservation
    const attempt = {
      version: 1,
      id: "attempt-1",
      runId: "run-1",
      planRef: "plan-1",
      scope: "card",
      cardId: "card-1",
      assignmentId: "assignment-1",
      role: "implementer",
      profileId: "profile-1",
      worktreeId: "worktree-1",
      ordinal: 1,
    };
    // when: complete and missing-assignment reservations are parsed
    // then: unbound work cannot be launched
    expect(attemptReservation.safeParse(attempt).success).toBe(true);
    expect(
      attemptReservation.safeParse({ ...attempt, assignmentId: "" }).success,
    ).toBe(false);
    expect(
      attemptReservation.safeParse({ ...attempt, ordinal: 0 }).success,
    ).toBe(false);
  });
  it("binds commit recovery to its durable intent and exact evidence", () => {
    // given: a prepared direct-child commit with check and review receipts
    const intent = {
      version: 1,
      runId: "run-1",
      planRef: "plan-1",
      cardId: "card-1",
      parent: "a".repeat(40),
      tree: "b".repeat(40),
      commit: "c".repeat(40),
      checkReceipts: [{ recipeId: "recipe-1", receiptId: "check-1" }],
      reviewReceiptId: "review-1",
    };
    // when: complete and incomplete intents are parsed
    // then: recovery cannot accept an unbound external commit
    expect(commitIntent.safeParse(intent).success).toBe(true);
    expect(
      commitIntent.safeParse({ ...intent, reviewReceiptId: "" }).success,
    ).toBe(false);
    expect(commitIntent.safeParse({ ...intent, parent: "" }).success).toBe(
      false,
    );
  });
  it("requires two distinct pinned parents for task-side sync", () => {
    // given: a proposed task-side merge
    const intent = {
      version: 1,
      runId: "run-1",
      planRef: "plan-1",
      taskParent: "a".repeat(40),
      mainParent: "b".repeat(40),
      tree: "c".repeat(40),
      checkReceipts: [{ recipeId: "recipe-1", receiptId: "check-1" }],
      reviewReceiptId: "review-1",
    };
    // when: valid and repeated-parent intentions are parsed
    // then: a sync cannot be represented as a one-parent operation
    expect(syncIntent.safeParse(intent).success).toBe(true);
    expect(
      syncIntent.safeParse({ ...intent, mainParent: intent.taskParent })
        .success,
    ).toBe(false);
  });
  it("requires an inspected effect for reconciliation", () => {
    // given: a human references an inspection of an interrupted effect
    const command = {
      version: 1,
      runId: "run-1",
      attemptId: "attempt-1",
      operator: "operator-1",
      observationId: "inspection-1",
      effect: "unknown",
    };
    // when: bound and unbound forms are parsed
    // then: unknown remains unknown and an unbound claim is rejected
    expect(reconciliation.safeParse(command).success).toBe(true);
    expect(
      reconciliation.safeParse({ ...command, observationId: "" }).success,
    ).toBe(false);
  });
  it("requires all three revisions and context for conflict delegation", () => {
    // given: a synthetic conflict packet on the approved task branch
    const packet = {
      version: 1,
      planRef: "plan-1",
      taskHead: "a".repeat(40),
      mainTip: "b".repeat(40),
      base: "c".repeat(40),
      scope: ["src/**"],
      intent: "Preserve the accepted behavior",
      hunks: [{ path: "src/example.ts", content: "synthetic conflict" }],
      targetHistory: ["d".repeat(40)],
    };
    // when: complete and missing-history packets are parsed
    // then: a resolver never receives an incomplete conflict packet
    expect(conflictPacket.safeParse(packet).success).toBe(true);
    expect(
      conflictPacket.safeParse({ ...packet, targetHistory: [] }).success,
    ).toBe(false);
    expect(conflictPacket.safeParse({ ...packet, hunks: [] }).success).toBe(
      false,
    );
  });
  it("binds private external usage to run, plan, session and source", () => {
    // given: a synthetic externally coordinated planning observation
    const observation = {
      version: 1,
      runId: "run-1",
      planRef: "plan-1",
      sessionId: "session-1",
      segmentId: "segment-1",
      attemptId: "attempt-1",
      planningRevision: "revision-1",
      windowStart: "2026-12-23T23:00:00Z",
      windowEnd: "2026-12-23T23:30:00Z",
      sourceId: "source-1",
      role: "planning",
      amountUsd: "2",
      observedAt: "2026-12-24T00:00:00Z",
    };
    expect(
      usageImport.safeParse({
        ...observation,
        windowStart: "2026-12-24T00:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      usageImport.safeParse({ ...observation, segmentId: "" }).success,
    ).toBe(false);
    // when: valid and unbound observations are parsed
    // then: missing binding cannot become reporting evidence
    expect(Object.isFrozen(usageImport.parse(observation))).toBe(true);
    expect(usageImport.safeParse({ ...observation, planRef: "" }).success).toBe(
      false,
    );
    expect(
      usageImport.safeParse({ ...observation, amountUsd: "-1" }).success,
    ).toBe(false);
  });
  it("requires distinct recipe and receipt bindings for both Git intents", () => {
    const base = {
      version: 1,
      runId: "run-1",
      planRef: "plan-1",
      tree: "a".repeat(40),
      reviewReceiptId: "review-1",
      checkReceipts: [
        { recipeId: "r1", receiptId: "c1" },
        { recipeId: "r2", receiptId: "c2" },
      ],
    };
    const commit = {
      ...base,
      cardId: "card-1",
      parent: "b".repeat(40),
      commit: "c".repeat(40),
    };
    const sync = {
      ...base,
      taskParent: "b".repeat(40),
      mainParent: "c".repeat(40),
    };
    for (const [schema, intent] of [
      [commitIntent, commit],
      [syncIntent, sync],
    ] as const) {
      expect(schema.safeParse(intent).success).toBe(true);
      expect(schema.safeParse({ ...intent, checkReceipts: [] }).success).toBe(
        false,
      );
      expect(
        schema.safeParse({
          ...intent,
          checkReceipts: [
            { recipeId: "r1", receiptId: "c1" },
            { recipeId: "r1", receiptId: "c2" },
          ],
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          ...intent,
          checkReceipts: [
            { recipeId: "r1", receiptId: "c1" },
            { recipeId: "r2", receiptId: "c1" },
          ],
        }).success,
      ).toBe(false);
    }
  });
});
