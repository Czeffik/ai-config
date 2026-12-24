import { readyStep, scheduling } from "./fixtures.js";
import { expect, it, vi } from "vitest";
import {
  reserveFromChain,
  type ChainPort,
} from "../../../src/domain/delivery/chain.js";
import { h0, workflowFixture, integrationLookup } from "./fixtures.js";
it("authorizes each exact reviewed chain tip and rejects individual corruptions", async () => {
  // given: a valid approved plan and independent card receipts
  const { input, c, a, hc, ha } = workflowFixture();
  const apply = vi.fn<ChainPort["apply"]>(async () => ({ kind: "recorded" }));
  expect(
    (
      await reserveFromChain(input, {
        apply,
        activeEffects: () => [],
        schedule: () => scheduling(),
        step: readyStep(),
      })
    ).kind,
  ).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
  for (const state of [
    { links: [], observedHead: h0, cardId: "A" },
    { links: [c], observedHead: hc, cardId: "A" },
    { links: [c, a], observedHead: ha, cardId: "B" },
  ])
    expect(
      (
        await reserveFromChain(
          { ...input, ...state },
          {
            apply,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
            ...integrationLookup(c, a),
          },
        )
      ).kind,
    ).toBe("reserved");
  // when: one link or observed head changes
  for (const change of [
    { observedHead: h0 },
    { links: [a] },
    { links: [c, { ...a, runId: "foreign" }] },
    { links: [c, { ...a, review: { ...a.review, id: c.review.id } }] },
  ])
    expect(
      (
        await reserveFromChain(
          { ...input, ...change },
          {
            apply,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
            ...integrationLookup(c, a),
          },
        )
      ).kind,
    ).toBe("rejected");
  // then: none of the corruptions reaches the port
  expect(apply).toHaveBeenCalledTimes(3);
});

it("rejects a stored link using a planning or check receipt as a code review", async () => {
  // given: storage returns the same substituted link
  const { input, c, a } = workflowFixture();
  const apply = vi.fn<ChainPort["apply"]>(async () => ({ kind: "recorded" }));
  for (const id of [
    "plan-review",
    c.checkReceipts[0]!.id,
    a.checkReceipts[0]!.id,
  ]) {
    const forged = { ...a, review: { ...a.review, id } };
    // when: B requests a reservation after the forged link
    expect(
      (
        await reserveFromChain(
          { ...input, links: [c, forged] },
          {
            apply,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
            ...integrationLookup(c, forged),
          },
        )
      ).kind,
    ).toBe("rejected");
  }
  // then: no reservation is recorded
  expect(apply).not.toHaveBeenCalled();
});

it("refuses cross-role receipt or attempt reuse even when the stored second link agrees", async () => {
  // given: two links with locally complete evidence
  const { input, c, a } = workflowFixture();
  const apply = vi.fn<ChainPort["apply"]>(async () => ({ kind: "recorded" }));
  for (const change of [
    { attemptId: c.checkReceipts[0]!.attemptId },
    { id: c.checkReceipts[0]!.id },
    { id: c.id },
    { attemptId: "impl-C" },
  ]) {
    const second = { ...a, review: { ...a.review, ...change } };
    // when: A reuses C evidence from another role
    expect(
      (
        await reserveFromChain(
          { ...input, links: [c, second] },
          {
            apply,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
            ...integrationLookup(c, second),
          },
        )
      ).kind,
    ).toBe("rejected");
  }
  // then: B stays unreleased
  expect(apply).not.toHaveBeenCalled();
});

it("requires the exact commit object, check receipts and subject from trusted storage", async () => {
  // given: A is syntactically complete but its durable intent or review concerns another subject
  const { input, c, a } = workflowFixture();
  const apply = vi.fn<ChainPort["apply"]>(async () => ({ kind: "recorded" }));
  const trusted = integrationLookup(c, a);
  const original = trusted.integration(a.id)!;
  for (const change of [
    { observed: undefined },
    {
      observed: {
        commit: a.commit,
        tree: a.candidate,
        parents: [c.commit, h0],
        clean: true,
      },
    },
    {
      observed: {
        commit: a.commit,
        tree: h0,
        parents: [c.commit],
        clean: true,
      },
    },
    {
      observed: {
        commit: h0,
        tree: a.candidate,
        parents: [c.commit],
        clean: true,
      },
    },
    {
      observed: {
        commit: a.commit,
        tree: a.candidate,
        parents: [c.commit],
        clean: false,
      },
    },
    { intent: { ...original.intent, tree: c.candidate } },
    { intent: { ...original.intent, parent: h0 } },
    { intent: { ...original.intent, commit: h0 } },
    { intent: { ...original.intent, cardId: "C" } },
    { codeReview: { ...original.codeReview, head: h0 } },
    { codeReview: { ...original.codeReview, cardId: "C" } },
    { codeReview: { ...original.codeReview, checkReceipts: c.checkReceipts } },
    { codeReview: { ...original.codeReview, workerAttemptId: "other" } },
  ]) {
    // when: reconstructing the chain from the approved original HEAD
    const integration = (id: string) =>
      id === a.id ? { ...original, ...change } : trusted.integration(id);
    expect(
      (
        await reserveFromChain(input, {
          apply,
          activeEffects: () => [],
          schedule: () => scheduling(),
          step: readyStep(),
          integration,
        })
      ).kind,
    ).toBe("rejected");
  }
  // then: mismatched facts never release B
  expect(apply).not.toHaveBeenCalled();
});

it("reconstructs a corrected card only with its matching reservation and recheck", async () => {
  // given: A's implementation needed a review correction
  const { input, planRef, c, a } = workflowFixture();
  const apply = vi.fn<ChainPort["apply"]>(async () => ({ kind: "recorded" }));
  const trusted = integrationLookup(c, a);
  const original = trusted.integration(a.id)!;
  const binding = {
    runId: "run",
    planRef,
    cardId: "A",
    attemptId: "fix",
    originalTree: h0,
    requiredFindingIds: ["f"],
  };
  const correction = {
    kind: "review",
    correctionAttemptId: "fix",
    originalTree: h0,
    originalReviewId: "old",
    previousCheckIds: ["previous"],
    requiredFindingIds: ["f"],
    recheckReceiptId: "verified",
  };
  const reservation = {
    ...binding,
    kind: "correction-reservation",
    sourceReceiptId: "old",
    sourceFindingIds: ["f"],
    recheckId: "verified",
  };
  const recheck = {
    ...binding,
    kind: "correction-recheck",
    id: "verified",
    candidate: a.candidate,
    outcome: "passed",
  };
  const proof = {
    ...original,
    contributors: [
      ...original.contributors,
      {
        runId: "run",
        planRef,
        cardId: "A",
        attemptId: "fix",
        role: "correction",
        actor: a.review.worker,
      },
    ],
    codeReview: { ...original.codeReview, workerAttemptId: "fix" },
    correction,
    reservation,
    recheck,
  };
  const reserve = (record: unknown) =>
    reserveFromChain(input, {
      apply,
      schedule: () => scheduling(),
      step: readyStep(),
      activeEffects: () => [],
      integration: (id) => (id === a.id ? record : trusted.integration(id)),
    });
  // when: the complete proof is missing or stale, or repeats pre-correction evidence
  for (const change of [
    {
      contributors: [
        ...proof.contributors,
        { ...proof.contributors.at(-1), attemptId: "earlier" },
      ],
      earlierCorrections: [
        {
          ...reservation,
          attemptId: "earlier",
          sourceReceiptId: "other-review",
          recheckId: "other-recheck",
        },
      ],
    },
    { correction: null, reservation: null, recheck: null },
    { recheck: null },
    { reservation: null },
    { reservation: { ...reservation, attemptId: "other" } },
    { recheck: { ...recheck, candidate: h0 } },
    {
      correction: { ...correction, previousCheckIds: [a.checkReceipts[0]!.id] },
    },
  ]) {
    expect((await reserve({ ...proof, ...change })).kind).toBe("rejected");
  }
  // then: only the fully rechecked correction releases B
  expect(apply).not.toHaveBeenCalled();
  expect((await reserve(proof)).kind).toBe("reserved");
  expect(apply).toHaveBeenCalledOnce();
});

it("does not mistake prepared proof for an observed direct child", async () => {
  // given: A is prepared, no Git observation exists
  const { input, c, a } = workflowFixture();
  const trusted = integrationLookup(c, a);
  const apply = vi.fn<ChainPort["apply"]>(async () => ({ kind: "recorded" }));
  const pending = { ...trusted.integration(a.id)! };
  Reflect.deleteProperty(pending, "observed");
  // when: the prepared proof is returned as an integration
  const outcome = await reserveFromChain(input, {
    ...trusted,
    apply,
    integration: (id) => (id === a.id ? pending : trusted.integration(id)),
    step: readyStep(),
    schedule: () => scheduling(),
    activeEffects: () => [],
  });
  // then: B cannot run
  expect(outcome.kind).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
});

it("reconstructs the same receipt when a caller serializes object properties in another order", async () => {
  // given: the application reloaded the same evidence in another key order
  const { input, c, a } = workflowFixture();
  const { deliveryLink, validateDeliveryChain } =
    await import("../../../src/domain/delivery/links.js");
  const links = [c, a]
    .map((entry) => deliveryLink.parse(entry))
    .map((entry) => {
      const { id, ...rest } = entry;
      return { ...rest, id };
    });
  // when: callers validate the original authenticated records
  const chain = validateDeliveryChain(
    input.state.history[0]!,
    "run",
    input.planRef,
    links,
    integrationLookup(c, a),
  );
  // then: object order is immaterial
  expect(chain?.head).toBe(a.commit);
});
