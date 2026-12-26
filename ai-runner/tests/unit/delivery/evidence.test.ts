import { reviewed } from "./fixtures.js";
import { expect, it, vi } from "vitest";
import {
  prepareCardCommit,
  type CardCommitPort,
} from "../../../src/domain/delivery/evidence.js";
import {
  codeReviewLookup,
  scheduling,
  authors,
  digest,
  h0,
  workflowFixture,
  integrationLookup,
} from "./fixtures.js";
it("prepares one exact card commit only with a distinct stored code review", async () => {
  const { approved, planRef, input, c, a, hc } = workflowFixture();
  const intent = {
    version: 1,
    runId: "run",
    planRef,
    cardId: "A",
    parent: hc,
    tree: a.candidate,
    commit: a.commit,
    checkReceipts: a.checkBindings,
    reviewReceiptId: a.review.id,
  };
  const command = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    phase: "reviewed",
    observedHead: hc,
    links: [c],
    workerEffects: [],
    integrationId: a.id,
    intent,
    checkReceipts: a.checkReceipts,
    attempts: a.attempts,
    review: a.review,
    correction: null,
    eventId: "event",
  };
  const apply = vi.fn<CardCommitPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const port = {
    currentSubject: () => reviewed(a.review, "A", hc, a.checkReceipts, "impl"),
    activeEffects: () => [],
    schedule: () => scheduling("reviewed", [], [], [], "A"),
    apply,
    codeReview: codeReviewLookup(a.review, "A", hc, a.checkReceipts, "impl"),
    contributors: () =>
      authors(planRef, "A", a.review.worker)().map((author) => ({
        ...author,
        role: "implementer",
      })),
    ...integrationLookup(c),
  };
  // when: the same card has entered correction since this genuine passing review
  expect(
    (
      await prepareCardCommit(command, {
        ...port,
        schedule: () => ({ ...port.schedule(), corrections: ["A"] }),
      })
    ).kind,
  ).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
  // when: a different subject or a blocked card is current
  for (const changed of [
    scheduling("reviewed", [], [], [], "B"),
    scheduling("reviewed", [], ["A"], [], "A"),
    scheduling("checked", [], [], [], "A"),
  ]) {
    expect(
      (await prepareCardCommit(command, { ...port, schedule: () => changed }))
        .kind,
    ).toBe("rejected");
  }
  expect(apply).not.toHaveBeenCalled();
  expect(await prepareCardCommit(command, port)).toMatchObject({
    kind: "prepared",
    planRef,
    eventId: "event",
    evidenceIds: [a.checkBindings[0]!.receiptId, a.review.id],
  });
  for (const change of [
    { observedHead: h0 },
    { checkReceipts: [] },
    { review: { ...a.review, reviewer: a.review.worker } },
    { intent: { ...intent, reviewReceiptId: "plan-review" } },
  ])
    expect(
      (await prepareCardCommit({ ...command, ...change }, port)).kind,
    ).toBe("rejected");
  // when: a coherent review reuses an attempt or a prior author reviews their own change
  for (const change of [
    { attemptId: a.checkReceipts[0]!.attemptId },
    { attemptId: c.review.attemptId },
    { attemptId: c.checkReceipts[0]!.attemptId },
    { id: c.id },
    { attemptId: "impl-C" },
    { id: c.review.id },
    { id: c.checkReceipts[0]!.id },
    { reviewer: "original" },
  ]) {
    const review = { ...a.review, ...change };
    expect(
      (
        await prepareCardCommit(
          {
            ...command,
            review,
            intent: { ...intent, reviewReceiptId: review.id },
          },
          {
            ...port,
            currentSubject: () =>
              reviewed(review, "A", hc, a.checkReceipts, "impl"),
            codeReview: codeReviewLookup(
              review,
              "A",
              hc,
              a.checkReceipts,
              "impl",
            ),
          },
        )
      ).kind,
    ).toBe("rejected");
  }
  expect(apply).toHaveBeenCalledOnce();
  expect(
    (await prepareCardCommit(command, { ...port, codeReview: () => null }))
      .kind,
  ).toBe("rejected");
});

it("incorporates the exact independently rechecked correction after the pending trigger clears", async () => {
  // given: the accepted correction response, fresh check and independent recheck agree on the new tree
  const { approved, planRef, input, c, a, hc } = workflowFixture();
  const attempt = "correction-attempt";
  const correction = {
    kind: "review",
    correctionAttemptId: attempt,
    originalTree: h0,
    originalReviewId: "blocked-review",
    previousCheckIds: ["prior-check"],
    requiredFindingIds: ["finding"],
    recheckReceiptId: "recheck",
  };
  const reservation = {
    kind: "correction-reservation",
    runId: "run",
    planRef,
    cardId: "A",
    attemptId: attempt,
    originalTree: h0,
    sourceReceiptId: "blocked-review",
    sourceFindingIds: ["finding"],
    requiredFindingIds: ["finding"],
    recheckId: "recheck",
  };
  const recheck = {
    kind: "correction-recheck",
    id: "recheck",
    runId: "run",
    planRef,
    cardId: "A",
    attemptId: attempt,
    originalTree: h0,
    candidate: a.candidate,
    requiredFindingIds: ["finding"],
    outcome: "passed",
  };
  const command = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    phase: "reviewed",
    observedHead: hc,
    links: [c],
    workerEffects: [],
    integrationId: a.id,
    intent: {
      version: 1,
      runId: "run",
      planRef,
      cardId: "A",
      parent: hc,
      tree: a.candidate,
      commit: a.commit,
      checkReceipts: a.checkBindings,
      reviewReceiptId: a.review.id,
    },
    checkReceipts: a.checkReceipts,
    attempts: a.attempts,
    review: a.review,
    correction,
    eventId: "event",
  };
  const apply = vi.fn<CardCommitPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const port = {
    ...integrationLookup(c),
    activeEffects: () => [],
    schedule: () => scheduling("reviewed", [], [], [], "A"),
    currentSubject: () =>
      reviewed(a.review, "A", hc, a.checkReceipts, attempt, true),
    codeReview: codeReviewLookup(a.review, "A", hc, a.checkReceipts, attempt),
    contributors: authors(planRef, "A", a.review.worker, attempt),
    correctionReservation: (id: string) =>
      id === attempt ? reservation : null,
    correctionRecheck: (id: string) => (id === recheck.id ? recheck : null),
    apply,
  };
  // when: the verified correction is incorporated under the now-clear schedule
  expect(await prepareCardCommit(command, port)).toMatchObject({
    kind: "prepared",
  });
  // then: missing or different correction evidence cannot substitute
  expect(
    (await prepareCardCommit({ ...command, correction: null }, port)).kind,
  ).toBe("rejected");
  expect(
    (
      await prepareCardCommit(
        {
          ...command,
          correction: {
            ...correction,
            correctionAttemptId: "other-attempt",
          },
        },
        port,
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await prepareCardCommit(command, {
        ...port,
        correctionRecheck: () => null,
      })
    ).kind,
  ).toBe("rejected");
  expect(apply).toHaveBeenCalledOnce();
});
