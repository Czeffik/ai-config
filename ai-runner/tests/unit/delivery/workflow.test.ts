import type { StageVerificationIntent } from "../../../src/domain/delivery/stage.js";
import { selectAction } from "../../../src/domain/delivery/action.js";
import { blockerFacts } from "./fixtures.js";
import { reviewed, checked } from "./fixtures.js";
import { readyStep, authors, scheduling, workerRecord } from "./fixtures.js";
import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import {
  reserveAuthorized,
  type DeliveryReservationPort,
} from "../../../src/domain/delivery/authorization.js";
import {
  codeReviewLookup,
  contributorLookup,
  integrationLookup,
  digest,
  h0,
  workflowFixture,
} from "./fixtures.js";

it("checks the reviewed direct-child chain before reserving", async () => {
  const { input, c, a, hc, ha } = workflowFixture();
  const integration = integrationLookup(c, a).integration;
  const apply = vi.fn<DeliveryReservationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  expect(
    (
      await reserveAuthorized(input, {
        apply,
        integration,
        activeEffects: () => [],
        schedule: () => scheduling(),
        step: readyStep(),
      })
    ).kind,
  ).toBe("reserved");
  expect(
    (
      await reserveAuthorized(
        {
          ...input,
          observedHead: h0,
          links: [],
          started: 0,
          attemptId: "attempt-C",
          cardId: "C",
          blockedCards: ["A"],
          activeCards: ["A"],
          workerEffects: [
            { cardId: "A", status: "blocked-and-verified-stopped" },
          ],
        },
        {
          apply,
          integration,
          activeEffects: () => [
            { cardId: "A", status: "blocked-and-verified-stopped" },
          ],
          schedule: () =>
            scheduling(
              "implementing",
              [],
              ["A"],
              [{ cardId: "A", status: "blocked-and-verified-stopped" }],
            ),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("reserved");
  for (const status of ["running", "reserved", "uncertain"]) {
    expect(
      (
        await reserveAuthorized(
          {
            ...input,
            observedHead: h0,
            links: [],
            started: 0,
            attemptId: "attempt-C",
            cardId: "C",
            blockedCards: ["A"],
            activeCards: ["A"],
            workerEffects: [{ cardId: "A", status }],
          },
          {
            apply,
            integration,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
          },
        )
      ).kind,
    ).toBe("rejected");
  }
  expect(
    (
      await reserveAuthorized(
        {
          ...input,
          observedHead: h0,
          links: [],
          started: 0,
          attemptId: "attempt-A",
          cardId: "A",
          blockedCards: ["A"],
        },
        {
          apply,
          integration,
          activeEffects: () => [],
          schedule: () => scheduling(),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("rejected");
  for (const change of [
    { links: [c], observedHead: hc },
    { links: [{ ...c, parent: ha }, a] },
    {
      links: [c, { ...a, review: { ...a.review, reviewer: a.review.worker } }],
    },
    { links: [c, { ...a, checkReceipts: [] }] },
    { observedHead: h0 },
    { started: 8 },
  ])
    expect(
      (
        await reserveAuthorized(
          { ...input, ...change },
          {
            apply,
            integration,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
          },
        )
      ).kind,
    ).toBe("rejected");
  expect(apply).toHaveBeenCalledTimes(2);
  for (const links of [
    [c, { ...a, review: { ...a.review, id: c.review.id } }],
    [c, { ...a, review: { ...a.review, attemptId: c.review.attemptId } }],
    [
      c,
      {
        ...a,
        checkBindings: [
          { ...a.checkBindings[0]!, receiptId: c.checkBindings[0]!.receiptId },
        ],
        checkReceipts: [
          { ...a.checkReceipts[0]!, id: c.checkBindings[0]!.receiptId },
        ],
      },
    ],
  ])
    expect(
      (
        await reserveAuthorized(
          { ...input, links },
          {
            apply,
            integration,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
          },
        )
      ).kind,
    ).toBe("rejected");
  expect(Object.isFrozen(a.checkReceipts[0])).toBe(false);
  expect(Object.isFrozen(a.checkReceipts[0]!.assertions)).toBe(false);
  expect(
    (
      await reserveAuthorized(input, {
        apply: async () => ({ kind: "conflict" }),
      })
    ).kind,
  ).toBe("rejected");
});

it("continues independent work and reserves seven role attempts", async () => {
  const { profile, approved, planRef, input, c, a, hc, ha, link } =
    workflowFixture();
  const integration = integrationLookup(
    c,
    a,
    link("B", ha, "e".repeat(40)),
  ).integration;
  // A stopped with a durable question; compare observations and reserve once per action.
  let storedLinks: typeof input.links = [];
  let storedVersion = 10,
    reservations = 0;
  let openQuestion = false;
  const attempts = new Set<string>();
  const effects = () =>
    openQuestion
      ? [{ cardId: "A", status: "blocked-and-verified-stopped" }]
      : [];
  const reservationPort: DeliveryReservationPort = {
    integration,
    schedule: () =>
      scheduling("implementing", [], openQuestion ? ["A"] : [], effects()),
    priorAttempt: () => ({
      runId: "run",
      planRef,
      scope: "card",
      role: "implementer",
      generation: 1,
      status: "verified-stopped",
      cardId: "A",
      attemptId: "A-blocked-start",
    }),
    step: (runId, ref, role, scope, cardId) =>
      readyStep(
        role === "implementer" &&
          cardId === "A" &&
          !openQuestion &&
          attempts.has("A-blocked-start")
          ? 2
          : 1,
        role === "implementer" &&
          cardId === "A" &&
          !openQuestion &&
          attempts.has("A-blocked-start")
          ? "A-blocked-start"
          : null,
      )(runId, ref, role, scope, cardId),
    activeEffects: () =>
      openQuestion
        ? [{ cardId: "A", status: "blocked-and-verified-stopped" }]
        : [],
    apply: async (intent) => {
      if (
        intent.expectedVersion !== storedVersion ||
        intent.started !== reservations ||
        !isDeepStrictEqual(intent.links, storedLinks) ||
        attempts.has(intent.attemptId) ||
        JSON.stringify(intent.blockedCards) !==
          JSON.stringify(openQuestion ? ["A"] : []) ||
        intent.authority.proofId !== "session"
      )
        return { kind: "conflict" };
      attempts.add(intent.attemptId);
      reservations++;
      storedVersion++;
      return { kind: "recorded" };
    },
  };
  const { reserveReview } =
    await import("../../../src/domain/delivery/review-reservation.js");
  let currentChecked: unknown;
  const reviewLedger: import("../../../src/domain/delivery/review-reservation.js").ReviewReservationPort =
    {
      integration,
      contributors: contributorLookup(planRef, ["C", "A", "B"]),
      schedule: () =>
        scheduling(
          "checked",
          [],
          openQuestion ? ["A"] : [],
          effects(),
          ["C", "A", "B"][storedLinks.length] ?? null,
        ),
      currentSubject: () => currentChecked,
      workerReservation: (attemptId) =>
        workerRecord(
          planRef,
          attemptId.slice(5),
          attemptId,
          storedLinks.at(-1)?.commit ?? h0,
        ),
      step: readyStep(),
      activeEffects: () =>
        openQuestion
          ? [{ cardId: "A", status: "blocked-and-verified-stopped" }]
          : [],
      workerCompletion: (attemptId) => {
        const cardId = attemptId.slice(5);
        const entry =
          cardId === "C"
            ? c
            : cardId === "A"
              ? a
              : link("B", ha, "e".repeat(40));
        return {
          kind: "role-completion",
          claimId: "claim-" + cardId,
          generation: 1,
          ref: entry.review.reviewedRef,
          runId: "run",
          planRef,
          cardId,
          attemptId,
          candidate: entry.candidate,
          worker: `worker-${cardId}`,
          outcome: "completed",
        };
      },
      apply: async (intent) => {
        if (
          intent.expectedVersion !== storedVersion ||
          intent.started !== reservations ||
          !isDeepStrictEqual(intent.links, storedLinks) ||
          attempts.has(intent.attemptId) ||
          intent.role !== "reviewer"
        )
          return { kind: "conflict" };
        attempts.add(intent.attemptId);
        reservations++;
        storedVersion++;
        return { kind: "recorded" };
      },
    };
  const reviewCard = (entry: typeof c, observedHead: string) => {
    const facts = {
      state: approved.state,
      digest,
      planRef,
      operator: "operator-1",
      authority: input.authority,
      expectedVersion: storedVersion,
      observedHead,
      links: [...storedLinks],
      phase: "checked",
      scope: { kind: "card", cardId: entry.cardId },
      candidate: entry.candidate,
      candidateRef: entry.review.reviewedRef,
      observedRef: entry.review.reviewedRef,
      observedTree: entry.candidate,
      checkBindings: entry.checkBindings,
      checkReceipts: entry.checkReceipts,
      attempts: entry.attempts,
      worker: `worker-${entry.cardId}`,
      workerAttemptId: `impl-${entry.cardId}`,
      reviewer: `reviewer-${entry.cardId}`,
      assignmentId: `review-assignment-${entry.cardId}`,
      attemptId: `review-${entry.cardId}`,
      stepGeneration: 1,
      previousAttemptId: null,
      eventId: `review-event-${entry.cardId}`,
      workerExited: true,
      workerEffects: openQuestion
        ? [{ cardId: "A", status: "blocked-and-verified-stopped" }]
        : [],
      started: reservations,
      spentUsd: "0",
      uncertain: false,
    };
    currentChecked = checked(facts);
    return reserveReview(facts, reviewLedger);
  };
  const request = (
    cardId: string,
    attemptId: string,
    observedHead: string,
  ) => ({
    ...input,
    cardId,
    attemptId,
    stepGeneration:
      cardId === "A" && !openQuestion && attempts.has("A-blocked-start")
        ? 2
        : 1,
    previousAttemptId:
      cardId === "A" && !openQuestion && attempts.has("A-blocked-start")
        ? "A-blocked-start"
        : null,
    observedHead,
    links: [...storedLinks],
    started: reservations,
    expectedVersion: storedVersion,
    blockedCards: openQuestion ? ["A"] : [],
    activeCards: openQuestion ? ["A"] : [],
    workerEffects: openQuestion
      ? [{ cardId: "A", status: "blocked-and-verified-stopped" }]
      : [],
  });
  expect(
    (
      await reserveAuthorized(
        request("A", "A-blocked-start", h0),
        reservationPort,
      )
    ).kind,
  ).toBe("reserved");
  let claimRegistered = false;
  const { registerClaim: registerInitialClaim } =
    await import("../../../src/domain/delivery/claim.js");
  expect(
    (
      await registerInitialClaim(
        {
          state: approved.state,
          digest,
          planRef,
          operator: "operator-1",
          authority: input.authority,
          expectedVersion: storedVersion,
          observedHead: h0,
          links: [],
          cardId: "A",
          attemptId: "A-blocked-start",
          claimId: "A-claim",
          generation: 1,
          observedGeneration: 1,
          path: "/worker-A",
          observedPath: "/worker-A",
          phase: "pending",
          uncertain: false,
        },
        {
          workerReservation: () =>
            workerRecord(
              planRef,
              "A",
              "A-blocked-start",
              h0,
              "A-claim",
              1,
              "pending",
            ),
          apply: async (intent) => {
            if (
              intent.expectedVersion !== storedVersion ||
              !attempts.has(intent.attemptId) ||
              claimRegistered
            )
              return { kind: "conflict" };
            claimRegistered = true;
            storedVersion++;
            return { kind: "recorded" };
          },
        },
      )
    ).kind,
  ).toBe("registered");
  const { askExecutionQuestion: recordQuestion } =
    await import("../../../src/domain/delivery/questions.js");
  expect(
    (
      await recordQuestion(
        {
          state: approved.state,
          digest,
          planRef,
          operator: "operator-1",
          authority: input.authority,
          expectedVersion: storedVersion,
          observedHead: h0,
          links: [],
          attemptId: "A-blocked-start",
          claimId: "A-claim",
          claimGeneration: 1,
          questionId: "q",
          generation: 1,
          priorGeneration: 0,
          affectedIds: ["A"],
          questionText: "Which behavior?",
          consequence: "blocked",
          recommendation: "clarify",
          existingOpen: false,
          eventId: "question",
          at: "2026-01-01T00:01:00Z",
        },
        {
          blocker: () =>
            blockerFacts(
              planRef,
              {
                id: "A-claim",
                generation: 1,
                cardId: "A",
                head: h0,
                attemptId: "A-blocked-start",
              },
              {
                id: "q",
                generation: 1,
                text: "Which behavior?",
                consequence: "blocked",
                recommendation: "clarify",
                affectedIds: ["A"],
              },
            ),
          claim: () => ({
            head: h0,
            id: "A-claim",
            generation: 1,
            runId: "run",
            planRef,
            cardId: "A",
            attemptId: "A-blocked-start",
          }),
          apply: async (intent) => {
            if (
              intent.expectedVersion !== storedVersion ||
              !claimRegistered ||
              openQuestion
            )
              return { kind: "conflict" };
            openQuestion = true;
            storedVersion++;
            return { kind: "recorded" };
          },
        },
      )
    ).kind,
  ).toBe("asked");
  expect(
    (await reserveAuthorized(request("C", "C-start", h0), reservationPort))
      .kind,
  ).toBe("reserved");
  expect((await reviewCard(c, h0)).kind).toBe("reserved");
  storedLinks = [c];
  storedVersion++;
  expect(
    (await reserveAuthorized(request("A", "restart-1", hc), reservationPort))
      .kind,
  ).toBe("rejected");
  expect(
    (await reserveAuthorized(request("B", "restart-2", hc), reservationPort))
      .kind,
  ).toBe("rejected");
  expect(reservations).toBe(3);
  const { answerAndReplan: answerQuestion } =
    await import("../../../src/domain/delivery/answers.js");
  const q = {
    id: "q",
    generation: 1,
    affectedCards: ["A"],
    text: "Which behavior?",
    askedAt: "2026-01-01T00:01:00Z",
    answer: null,
  };
  const reply = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: storedVersion,
    observedHead: hc,
    links: storedLinks,
    workerEffects: [{ cardId: "A", status: "blocked-and-verified-stopped" }],
    eventId: "answer",
    question: q,
    generation: 1,
    answer: "clarified",
    answerKind: "clarification",
    at: "2026-01-01T00:02:00Z",
  };
  const answerPort: import("../../../src/domain/delivery/answers.js").ExecutionAnswerPort =
    {
      integration,
      recordedAnswer: () =>
        openQuestion
          ? null
          : {
              runId: "run",
              planRef,
              operator: reply.operator,
              question: {
                ...q,
                answer: {
                  kind: reply.answerKind,
                  text: reply.answer,
                  at: reply.at,
                },
              },
              eventId: reply.eventId,
            },
      apply: async (intent) => {
        if (
          !openQuestion ||
          intent.expectedVersion !== storedVersion ||
          !isDeepStrictEqual(intent.links, storedLinks) ||
          intent.authority.proofId !== "session"
        )
          return { kind: "conflict" };
        openQuestion = false;
        storedVersion++;
        return { kind: "recorded" };
      },
    };
  expect((await answerQuestion(reply, answerPort)).kind).toBe("answered");
  expect((await answerQuestion(reply, answerPort)).kind).toBe("answered");
  expect(
    (await reserveAuthorized(request("A", "A-start", hc), reservationPort))
      .kind,
  ).toBe("reserved");
  expect(
    (await reserveAuthorized(request("B", "premature-B", hc), reservationPort))
      .kind,
  ).toBe("rejected");
  expect((await reviewCard(a, hc)).kind).toBe("reserved");
  storedLinks = [c, a];
  storedVersion++;
  expect(
    (await reserveAuthorized(request("B", "B-start", ha), reservationPort))
      .kind,
  ).toBe("reserved");
  const hbForLedger = "e".repeat(40);
  const bForLedger = link("B", ha, hbForLedger);
  expect((await reviewCard(bForLedger, ha)).kind).toBe("reserved");
  storedLinks = [c, a, bForLedger];
  storedVersion++;
  expect(reservations).toBe(7);
  const { prepareCardCommit: prepareIndependent } =
    await import("../../../src/domain/delivery/evidence.js");
  const prepareC = {
    integrationId: c.id,
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: h0,
    links: [],
    workerEffects: [{ cardId: "A", status: "blocked-and-verified-stopped" }],
    intent: {
      version: 1,
      runId: "run",
      planRef,
      cardId: "C",
      parent: h0,
      tree: c.candidate,
      commit: c.commit,
      checkReceipts: c.checkBindings,
      reviewReceiptId: c.review.id,
    },
    checkReceipts: c.checkReceipts,
    attempts: c.attempts,
    review: c.review,
    correction: null,
    phase: "reviewed",
    eventId: "commit-c",
  };
  expect(
    (
      await prepareIndependent(prepareC, {
        currentSubject: () => reviewed(c.review, "C", h0, c.checkReceipts),
        activeEffects: () => prepareC.workerEffects,
        schedule: () =>
          scheduling("reviewed", [], ["A"], prepareC.workerEffects, "C"),
        apply: async () => ({ kind: "recorded" }),
        integration,
        contributors: contributorLookup(planRef, ["C"]),
        codeReview: codeReviewLookup(c.review, "C", h0, c.checkReceipts),
      })
    ).kind,
  ).toBe("prepared");
  const hb = "e".repeat(40);
  const stageRecipe = profile.checks.find((r) => r.scope === "stage")!;
  const stageReceipt = {
    version: 1,
    kind: "check",
    id: "stage-receipt",
    runId: "run",
    planRef,
    recipeId: stageRecipe.recipeId,
    attemptId: "stage-attempt",
    candidate: hb,
    checkerDigest: profile.checker.digest,
    imageId: profile.checker.imageId,
    checkId: "npm-test",
    argv: stageRecipe.argv,
    assertions: stageRecipe.assertions,
    observedExitCode: 0,
    observedDigest: (stageRecipe.assertions[1] as { digest: string }).digest,
    passed: true,
    scope: "stage",
  };
  currentChecked = checked({
    planRef,
    observedHead: hb,
    candidate: hb,
    candidateRef: "task",
    worker: "stage-worker",
    workerAttemptId: null,
    scope: {},
    checkReceipts: [stageReceipt],
  });
  expect(
    (
      await reserveReview(
        {
          state: approved.state,
          digest,
          planRef,
          operator: "operator-1",
          authority: input.authority,
          expectedVersion: storedVersion,
          observedHead: hb,
          links: storedLinks,
          phase: "checked",
          scope: { kind: "stage" },
          candidate: hb,
          candidateRef: "task",
          observedRef: "task",
          observedTree: hb,
          checkBindings: [
            { recipeId: stageRecipe.recipeId, receiptId: "stage-receipt" },
          ],
          checkReceipts: [stageReceipt],
          attempts: { [stageRecipe.recipeId]: "stage-attempt" },
          worker: "stage-worker",
          workerAttemptId: null,
          reviewer: "stage-reviewer",
          assignmentId: "stage-assignment",
          attemptId: "stage-ledger-attempt",
          stepGeneration: 1,
          previousAttemptId: null,
          eventId: "stage-event",
          workerExited: true,
          workerEffects: [],
          started: reservations,
          spentUsd: "0",
          uncertain: false,
        },
        reviewLedger,
      )
    ).kind,
  ).toBe("reserved");
  expect(reservations).toBe(8);
});

it("binds questions, claims, corrections and card review to trusted facts", async () => {
  const { approved, planRef, input, c, a, hc } = workflowFixture();
  const integration = integrationLookup(c, a).integration;
  const { reserveReview } =
    await import("../../../src/domain/delivery/review-reservation.js");
  const { askExecutionQuestion } =
    await import("../../../src/domain/delivery/questions.js");
  const ask = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hc,
    links: [c],
    attemptId: "review-A",
    claimId: "claim",
    claimGeneration: 1,
    questionId: "question",
    generation: 1,
    priorGeneration: 0,
    affectedIds: ["A"],
    questionText: "Which behavior?",
    consequence: "blocked",
    recommendation: "clarify",
    existingOpen: false,
    eventId: "question-event",
    at: "2026-01-01T00:02:00Z",
  };
  const askClaim = () => ({
    head: hc,
    id: "claim",
    generation: 1,
    runId: "run",
    planRef,
    cardId: "A",
    attemptId: "A-attempt",
  });
  const blocker = (affectedIds = ["A"]) =>
    blockerFacts(
      planRef,
      { ...askClaim(), head: hc },
      {
        id: "question",
        generation: 1,
        text: "Which behavior?",
        consequence: "blocked",
        recommendation: "clarify",
        affectedIds,
      },
      "review-A",
      "reviewer",
    );
  const applyAsk = vi.fn<
    import("../../../src/domain/delivery/questions.js").AskPort["apply"]
  >(async () => ({ kind: "recorded" }));
  expect(
    (
      await askExecutionQuestion(ask, {
        apply: applyAsk,
        integration,
        claim: askClaim,
        blocker: () => blocker(),
      })
    ).kind,
  ).toBe("asked");
  for (const change of [
    { generation: 2 },
    { affectedIds: ["foreign"] },

    { questionText: " " },
    { observedHead: h0 },
    { existingOpen: true },
  ])
    expect(
      (
        await askExecutionQuestion(
          { ...ask, ...change },
          {
            apply: applyAsk,
            integration,
            claim: askClaim,
            blocker: () =>
              blocker("affectedIds" in change ? change.affectedIds : ["A"]),
          },
        )
      ).kind,
    ).toBe("rejected");
  // given: an independent reviewer reported C after its direct child was recorded
  const pausePort = {
    apply: vi.fn<
      import("../../../src/domain/delivery/questions.js").AskPort["apply"]
    >(async () => ({
      kind: "recorded" as const,
    })),
    integration,
    claim: askClaim,
    blocker: () => blocker(["C"]),
  };
  // when: A needs a decision affecting this immutable receipt
  const pause = await askExecutionQuestion(
    { ...ask, affectedIds: ["C"] },
    pausePort,
  );
  // then: persist the original report and question without changing the receipt
  expect(pause).toMatchObject({
    kind: "paused",
    reason: "owner-replan-required",
  });
  expect(pausePort.apply.mock.calls[0]![0]).toMatchObject({
    affectedIds: ["A", "C"],
    reportedAffectedIds: ["C"],
    recordedAffectedIds: ["C"],
    links: [c],
    disposition: "owner-replan-required",
  });
  // when: this reviewer is also an earlier contributor with another attempt
  const own = blocker();
  const priorAuthor = {
    runId: "run",
    planRef,
    cardId: "A",
    role: "correction",
    actor: "reviewer",
    attemptId: "earlier-fix",
  };
  expect(
    (
      await askExecutionQuestion(ask, {
        apply: applyAsk,
        integration,
        claim: askClaim,
        blocker: () => ({
          ...own,
          contributors: [...own.contributors, priorAuthor],
        }),
      })
    ).kind,
  ).toBe("rejected");
  const union = await askExecutionQuestion(
    { ...ask, affectedIds: ["B"] },
    {
      apply: applyAsk,
      integration,
      claim: askClaim,
      blocker: () => blocker(["B"]),
    },
  );
  expect(union).toMatchObject({ kind: "asked", affectedIds: ["A", "B"] });
  expect(applyAsk.mock.calls.at(-1)![0]).toMatchObject({
    affectedIds: ["A", "B"],
    reportedAffectedIds: ["B"],
  });
  expect(applyAsk).toHaveBeenCalledTimes(2);
  const { recoverBlockedClaim } =
    await import("../../../src/domain/delivery/blocker-recovery.js");
  const blockedClaim = {
    id: "claim",
    generation: 1,
    cardId: "A",
    path: "/worker",
    head: hc,
    attemptId: "A-attempt",
  };
  const recoveryPort = vi.fn<
    import("../../../src/domain/delivery/blocker-recovery.js").BlockerRecoveryPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const recoveryRequest = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hc,
    links: [c],
    claim: blockedClaim,
    observedClaim: blockedClaim,
    role: "reviewer",
    workerStatus: "verified-stopped",
    question: {
      id: "question",
      generation: 1,
      text: "Which behavior?",
      consequence: "blocked",
      recommendation: "clarify",
      affectedIds: ["A", "B"],
    },
    marker: {
      claimId: "claim",
      claimGeneration: 1,
      attemptId: "review-A",
      questionId: "question",
      questionGeneration: 1,
    },
    questionRecorded: true,
    eventId: "recover",
  };
  expect(
    (
      await recoverBlockedClaim(recoveryRequest, {
        apply: recoveryPort,
        integration,
        blocker: () => blocker(["B"]),
      })
    ).kind,
  ).toBe("recovered");
  expect(recoveryPort.mock.calls[0]![0].question.affectedIds).toEqual([
    "A",
    "B",
  ]);

  // given: a crash left the same stopped reviewer and a missing question
  const recovered = await recoverBlockedClaim(
    {
      ...recoveryRequest,
      question: { ...recoveryRequest.question, affectedIds: ["A", "C"] },
      questionRecorded: false,
    },
    { apply: recoveryPort, integration, blocker: () => blocker(["C"]) },
  );
  // then: recovery preserves the owner escalation too
  expect(recovered).toMatchObject({
    kind: "paused",
    reason: "owner-replan-required",
  });
  expect(recoveryPort.mock.calls.at(-1)![0]).toMatchObject({
    recordedAffectedIds: ["C"],
    links: [c],
    disposition: "owner-replan-required",
  });
  const { registerClaim } =
    await import("../../../src/domain/delivery/claim.js");
  const claim = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hc,
    links: [c],
    cardId: "A",
    attemptId: "A-attempt",
    claimId: "claim",
    generation: 2,
    observedGeneration: 2,
    path: "/worker",
    observedPath: "/worker",
    phase: "pending",
    uncertain: false,
  };
  const applyClaim = vi.fn<
    import("../../../src/domain/delivery/claim.js").ClaimPort["apply"]
  >(async () => ({ kind: "recorded" }));
  expect(
    (
      await registerClaim(claim, {
        apply: applyClaim,
        integration,
        workerReservation: () =>
          workerRecord(
            planRef,
            "A",
            "A-attempt",
            hc,
            "claim",
            2,
            "pending",
            "/worker",
          ),
      })
    ).kind,
  ).toBe("registered");
  for (const change of [
    { observedGeneration: 1 },
    { observedPath: "/foreign" },
    { observedHead: h0 },
    { uncertain: true },
  ])
    expect(
      (
        await registerClaim(
          { ...claim, ...change },
          {
            apply: applyClaim,
            integration,
            workerReservation: () =>
              workerRecord(
                planRef,
                "A",
                "A-attempt",
                hc,
                "claim",
                2,
                "pending",
                "/worker",
              ),
          },
        )
      ).kind,
    ).toBe("rejected");
  expect(applyClaim).toHaveBeenCalledOnce();
  const { requestAuthorizedCorrection } =
    await import("../../../src/domain/delivery/correction.js");
  const finding = {
    id: "f1",
    location: "src/file",
    severity: "should-fix",
    priority: "P1",
    rule: "rule",
    trigger: "trigger",
    impact: "impact",
    evidence: ["evidence"],
    reproduction: "case",
    expectedResolution: "repair",
  };
  const correction = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hc,
    links: [c],
    cardId: "A",
    candidate: a.candidate,
    review: { ...a.review, findings: [finding] },
    failedCheck: null,
    failedAttemptId: null,
    recheckId: "recheck",
    phase: "fixing",
    completed: 0,
    started: 1,
    spentUsd: "0",
    workerEffects: [],
    attemptId: "correction-1",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "correction-event",
    uncertain: false,
  };
  const checkAttempt = (id: string) =>
    id === "check-attempt-A"
      ? {
          id,
          kind: "check-attempt",
          runId: "run",
          planRef,
          cardId: "A",
          candidate: a.candidate,
          recipeId: a.checkBindings[0]!.recipeId,
        }
      : null;
  const applyCorrection = vi.fn<
    import("../../../src/domain/delivery/correction.js").AuthorizedCorrectionPort["apply"]
  >(async () => ({ kind: "recorded" }));
  expect(
    (
      await requestAuthorizedCorrection(correction, {
        apply: applyCorrection,
        correctionStarts: () => ({
          runId: "run",
          planRef,
          cardId: "A",
          attempts: [],
        }),
        currentCorrection: () => ({
          runId: "run",
          cardId: "A",
          head: hc,
          evidence: correction.review,
        }),
        integration,
        checkAttempt,
        activeEffects: () => [],
        schedule: () => scheduling("fixing", ["A"]),
        step: readyStep(),
      })
    ).kind,
  ).toBe("requested");
  expect(
    (
      await requestAuthorizedCorrection(
        { ...correction, completed: 1 },
        {
          apply: applyCorrection,
          correctionStarts: () => ({
            runId: "run",
            planRef,
            cardId: "A",
            attempts: [],
          }),
          currentCorrection: () => ({
            runId: "run",
            cardId: "A",
            head: hc,
            evidence: correction.review,
          }),
          integration,
          checkAttempt,
          activeEffects: () => [],
          schedule: () => scheduling("fixing", ["A"]),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("paused");
  expect(
    (
      await requestAuthorizedCorrection(
        {
          ...correction,
          review: { ...correction.review, reviewer: correction.review.worker },
        },
        {
          apply: applyCorrection,
          correctionStarts: () => ({
            runId: "run",
            planRef,
            cardId: "A",
            attempts: [],
          }),
          currentCorrection: () => ({
            runId: "run",
            cardId: "A",
            head: hc,
            evidence: correction.review,
          }),
          integration,
          checkAttempt,
          activeEffects: () => [],
          schedule: () => scheduling("fixing", ["A"]),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("rejected");
  expect(applyCorrection).toHaveBeenCalledOnce();
  const failedCheck = {
    ...a.checkReceipts[0]!,
    passed: false,
    observedExitCode: 1,
  };
  expect(
    (
      await requestAuthorizedCorrection(
        {
          ...correction,
          review: null,
          failedCheck,
          failedAttemptId: "check-attempt-A",
          recheckId: null,
        },
        {
          apply: applyCorrection,
          correctionStarts: () => ({
            runId: "run",
            planRef,
            cardId: "A",
            attempts: [],
          }),
          currentCorrection: () => ({
            runId: "run",
            cardId: "A",
            head: hc,
            evidence: failedCheck,
          }),
          integration,
          checkAttempt,
          activeEffects: () => [],
          schedule: () => scheduling("fixing", ["A"]),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("requested");
  expect(
    (
      await requestAuthorizedCorrection(
        {
          ...correction,
          review: null,
          failedCheck: a.checkReceipts[0],
          failedAttemptId: "check-attempt-A",
          recheckId: null,
        },
        {
          apply: applyCorrection,
          correctionStarts: () => ({
            runId: "run",
            planRef,
            cardId: "A",
            attempts: [],
          }),
          currentCorrection: () => ({
            runId: "run",
            cardId: "A",
            head: hc,
            evidence: failedCheck,
          }),
          integration,
          checkAttempt,
          activeEffects: () => [],
          schedule: () => scheduling("fixing", ["A"]),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await requestAuthorizedCorrection(
        {
          ...correction,
          review: null,
          failedCheck: { ...failedCheck, attemptId: "foreign-attempt" },
          failedAttemptId: "check-attempt-A",
          recheckId: null,
        },
        {
          apply: applyCorrection,
          correctionStarts: () => ({
            runId: "run",
            planRef,
            cardId: "A",
            attempts: [],
          }),
          currentCorrection: () => ({
            runId: "run",
            cardId: "A",
            head: hc,
            evidence: failedCheck,
          }),
          integration,
          checkAttempt,
          activeEffects: () => [],
          schedule: () => scheduling("fixing", ["A"]),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await requestAuthorizedCorrection(
        {
          ...correction,
          review: null,
          failedCheck: { ...failedCheck, attemptId: "foreign-attempt" },
          failedAttemptId: "foreign-attempt",
          recheckId: null,
        },
        {
          apply: applyCorrection,
          correctionStarts: () => ({
            runId: "run",
            planRef,
            cardId: "A",
            attempts: [],
          }),
          currentCorrection: () => ({
            runId: "run",
            cardId: "A",
            head: hc,
            evidence: failedCheck,
          }),
          integration,
          checkAttempt,
          activeEffects: () => [],
          schedule: () => scheduling("fixing", ["A"]),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("rejected");
  expect(applyCorrection).toHaveBeenCalledTimes(2);

  const reviewRequest = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hc,
    links: [c],
    phase: "checked",
    scope: { kind: "card", cardId: "A" },
    candidate: a.candidate,
    candidateRef: a.review.reviewedRef,
    observedRef: a.review.reviewedRef,
    observedTree: a.candidate,
    checkBindings: a.checkBindings,
    checkReceipts: a.checkReceipts,
    attempts: a.attempts,
    worker: "worker",
    workerAttemptId: "implementation-A",
    reviewer: "reviewer",
    assignmentId: "review-assignment",
    attemptId: "review-attempt",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "review-reserved",
    workerExited: true,
    workerEffects: [],
    started: 2,
    spentUsd: "0",
    uncertain: false,
  };
  const reviewFacts = {
    currentSubject: () => checked(reviewRequest),
    schedule: () => scheduling("checked", [], [], [], "A"),
    contributors: () => [
      ...contributorLookup(planRef, ["C"])(),
      {
        runId: "run",
        planRef,
        cardId: "A",
        actor: "worker",
        role: "implementer",
        attemptId: "implementation-A",
      },
    ],
    workerReservation: () => workerRecord(planRef, "A", "implementation-A", hc),
    step: readyStep(),
    activeEffects: () => [],
    workerCompletion: (attemptId: string) =>
      attemptId === "implementation-A"
        ? {
            kind: "role-completion",
            claimId: "claim-A",
            generation: 1,
            ref: a.review.reviewedRef,
            runId: "run",
            planRef,
            cardId: "A",
            attemptId,
            candidate: a.candidate,
            worker: "worker",
            outcome: "completed",
          }
        : null,
  };
  const applyReview = vi.fn<
    import("../../../src/domain/delivery/review-reservation.js").ReviewReservationPort["apply"]
  >(async () => ({ kind: "recorded" }));
  expect(
    (
      await reserveReview(reviewRequest, {
        apply: applyReview,
        integration,
        ...reviewFacts,
      })
    ).kind,
  ).toBe("reserved");
  for (const change of [
    { reviewer: "worker" },
    { workerExited: false },
    { started: 8 },
    { uncertain: true },
    { checkReceipts: [] },
    { observedHead: h0 },
  ])
    expect(
      (
        await reserveReview(
          { ...reviewRequest, ...change },
          { apply: applyReview, integration, ...reviewFacts },
        )
      ).kind,
    ).toBe("rejected");
  expect(
    (
      await reserveReview(
        {
          ...reviewRequest,
          workerEffects: [
            { cardId: "A", status: "blocked-and-verified-stopped" },
          ],
        },
        { apply: applyReview, integration, ...reviewFacts },
      )
    ).kind,
  ).toBe("rejected");
  expect(applyReview).toHaveBeenCalledOnce();
  expect(applyReview.mock.calls[0]![0].role).toBe("reviewer");
});

it("records a commit intent and reconciles only its clean direct child", async () => {
  const { approved, planRef, input, c, a, hc } = workflowFixture();
  const integration = integrationLookup(c, a).integration;
  const { prepareCardCommit } =
    await import("../../../src/domain/delivery/evidence.js");
  const prepare = {
    integrationId: a.id,
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hc,
    links: [c],
    workerEffects: [],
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
    correction: null,
    phase: "reviewed",
    eventId: "commit-intent",
  };
  const reviewedSchedule = {
    currentSubject: () => reviewed(a.review, "A", hc, a.checkReceipts),
    activeEffects: () => [],
    schedule: () => scheduling("reviewed", [], [], [], "A"),
  };
  const applyPrepare = vi.fn<
    import("../../../src/domain/delivery/evidence.js").CardCommitPort["apply"]
  >(async () => ({ kind: "recorded" }));
  expect(
    (
      await prepareCardCommit(prepare, {
        apply: applyPrepare,
        ...reviewedSchedule,
        integration,
        contributors: contributorLookup(planRef, ["A"]),
        codeReview: codeReviewLookup(a.review, "A", hc, a.checkReceipts),
      })
    ).kind,
  ).toBe("prepared");
  for (const change of [
    { observedHead: h0 },
    { links: [] },
    { checkReceipts: [] },
    { review: { ...a.review, reviewer: a.review.worker } },
  ])
    expect(
      (
        await prepareCardCommit(
          { ...prepare, ...change },
          {
            apply: applyPrepare,
            ...reviewedSchedule,
            contributors: contributorLookup(planRef, ["A"]),
            codeReview: codeReviewLookup(a.review, "A", hc, a.checkReceipts),
            integration,
          },
        )
      ).kind,
    ).toBe("rejected");
  expect(applyPrepare).toHaveBeenCalledOnce();
  expect(
    (
      await prepareCardCommit(
        {
          ...prepare,
          review: { ...prepare.review, id: "plan-review" },
          intent: { ...prepare.intent, reviewReceiptId: "plan-review" },
        },
        {
          apply: applyPrepare,
          ...reviewedSchedule,
          contributors: contributorLookup(planRef, ["A"]),
          codeReview: codeReviewLookup(a.review, "A", hc, a.checkReceipts),
          integration,
        },
      )
    ).kind,
  ).toBe("rejected");
  expect(applyPrepare).toHaveBeenCalledOnce();
  const trustedCommit = applyPrepare.mock.calls[0]![0];
  let committedIntent = false;
  const trustedCommitPort: import("../../../src/domain/delivery/evidence.js").CardCommitPort =
    {
      integration,
      contributors: contributorLookup(planRef, ["A"]),
      ...reviewedSchedule,
      codeReview: codeReviewLookup(a.review, "A", hc, a.checkReceipts),
      apply: async (intent) => {
        if (committedIntent || !isDeepStrictEqual(intent, trustedCommit))
          return { kind: "conflict" };
        committedIntent = true;
        return { kind: "recorded" };
      },
    };
  const forgedCheck = { ...a.checkReceipts[0]!, id: "invented" };
  expect(
    (
      await prepareCardCommit(
        {
          ...prepare,
          intent: {
            ...prepare.intent,
            checkReceipts: [
              { recipeId: a.checkBindings[0]!.recipeId, receiptId: "invented" },
            ],
          },
          checkReceipts: [forgedCheck],
        },
        trustedCommitPort,
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await prepareCardCommit(
        {
          ...prepare,
          review: { ...a.review, id: "invented-review" },
          intent: { ...prepare.intent, reviewReceiptId: "invented-review" },
        },
        trustedCommitPort,
      )
    ).kind,
  ).toBe("rejected");
  expect((await prepareCardCommit(prepare, trustedCommitPort)).kind).toBe(
    "prepared",
  );
  expect((await prepareCardCommit(prepare, trustedCommitPort)).kind).toBe(
    "rejected",
  );
  const corrected = {
    kind: "review",
    correctionAttemptId: "correction-attempt",
    originalTree: h0,
    originalReviewId: "old-review",
    previousCheckIds: ["old-check"],
    requiredFindingIds: ["f1"],
    recheckReceiptId: "fresh-recheck",
  };
  const reviewCorrectionFacts = {
    schedule: () => scheduling("reviewed", ["A"], [], [], "A"),
    currentSubject: () =>
      reviewed(a.review, "A", hc, a.checkReceipts, "correction-attempt", true),
    correctionReservation: () => ({
      kind: "correction-reservation",
      runId: "run",
      planRef,
      cardId: "A",
      attemptId: "correction-attempt",
      originalTree: h0,
      sourceReceiptId: "old-review",
      sourceFindingIds: ["f1"],
      requiredFindingIds: ["f1"],
      recheckId: "fresh-recheck",
    }),
    correctionRecheck: () => ({
      kind: "correction-recheck",
      id: "fresh-recheck",
      runId: "run",
      planRef,
      cardId: "A",
      attemptId: "correction-attempt",
      originalTree: h0,
      candidate: a.candidate,
      requiredFindingIds: ["f1"],
      outcome: "passed",
    }),
  };
  expect(
    (
      await prepareCardCommit(
        { ...prepare, correction: corrected },
        {
          apply: applyPrepare,
          ...reviewedSchedule,
          contributors: authors(
            planRef,
            "A",
            a.review.worker,
            "correction-attempt",
          ),
          codeReview: codeReviewLookup(
            a.review,
            "A",
            hc,
            a.checkReceipts,
            "correction-attempt",
          ),
          integration,
          ...reviewCorrectionFacts,
        },
      )
    ).kind,
  ).toBe("prepared");
  for (const change of [
    { originalTree: a.candidate },
    { originalReviewId: a.review.id },
    { previousCheckIds: [a.checkBindings[0]!.receiptId] },
    { requiredFindingIds: ["f1", "f1"] },
    { requiredFindingIds: ["foreign"] },
    { recheckReceiptId: "invented" },
  ])
    expect(
      (
        await prepareCardCommit(
          { ...prepare, correction: { ...corrected, ...change } },
          {
            apply: applyPrepare,
            ...reviewedSchedule,
            contributors: authors(
              planRef,
              "A",
              a.review.worker,
              "correction-attempt",
            ),
            codeReview: codeReviewLookup(
              a.review,
              "A",
              hc,
              a.checkReceipts,
              "correction-attempt",
            ),
            integration,
            ...reviewCorrectionFacts,
          },
        )
      ).kind,
    ).toBe("rejected");
  const checkCorrection = {
    kind: "check",
    correctionAttemptId: "correction-attempt",
    originalTree: h0,
    previousCheckIds: ["failed-check"],
  };
  const checkCorrectionFacts = {
    schedule: () => scheduling("reviewed", ["A"], [], [], "A"),
    currentSubject: () =>
      reviewed(a.review, "A", hc, a.checkReceipts, "correction-attempt", true),
    correctionReservation: () => ({
      kind: "correction-reservation",
      runId: "run",
      planRef,
      cardId: "A",
      attemptId: "correction-attempt",
      originalTree: h0,
      sourceReceiptId: "failed-check",
      sourceFindingIds: [],
      requiredFindingIds: [],
      recheckId: null,
    }),
  };
  expect(
    (
      await prepareCardCommit(
        { ...prepare, correction: checkCorrection },
        {
          apply: applyPrepare,
          ...reviewedSchedule,
          contributors: authors(
            planRef,
            "A",
            a.review.worker,
            "correction-attempt",
          ),
          codeReview: codeReviewLookup(
            a.review,
            "A",
            hc,
            a.checkReceipts,
            "correction-attempt",
          ),
          integration,
          ...checkCorrectionFacts,
        },
      )
    ).kind,
  ).toBe("prepared");
  expect(
    (
      await prepareCardCommit(
        {
          ...prepare,
          correction: {
            ...checkCorrection,
            previousCheckIds: [a.checkBindings[0]!.receiptId],
          },
        },
        {
          apply: applyPrepare,
          ...reviewedSchedule,
          contributors: authors(
            planRef,
            "A",
            a.review.worker,
            "correction-attempt",
          ),
          codeReview: codeReviewLookup(
            a.review,
            "A",
            hc,
            a.checkReceipts,
            "correction-attempt",
          ),
          integration,
          ...checkCorrectionFacts,
        },
      )
    ).kind,
  ).toBe("rejected");
  expect(applyPrepare).toHaveBeenCalledTimes(3);

  const { recoverInterruptedCommit } =
    await import("../../../src/domain/delivery/recovery.js");
  const recovery = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    links: [c],
    intent: prepare.intent,
    observed: {
      commit: a.commit,
      parents: [hc],
      tree: a.candidate,
      clean: true,
    },
    eventId: "recovery-event",
  };
  const applyRecovery = vi.fn<
    import("../../../src/domain/delivery/recovery.js").RecoveryPort["apply"]
  >(async () => ({ kind: "recorded" }));
  // when: the observed child matches the caller but there is no matching prepared proof
  const { observed: _observed, ...prepared } = integrationLookup(a).integration(
    a.id,
  )!;
  for (const proof of [
    null,
    { ...prepared, intent: { ...prepared.intent, commit: h0 } },
    { ...prepared, codeReview: { ...prepared.codeReview, head: h0 } },
  ]) {
    expect(
      (
        await recoverInterruptedCommit(recovery, {
          apply: applyRecovery,
          integration,
          pendingCommit: () => proof,
        })
      ).kind,
    ).toBe("paused");
  }
  expect(applyRecovery).not.toHaveBeenCalled();
  expect(
    (
      await recoverInterruptedCommit(recovery, {
        pendingCommit: () => prepared,
        apply: applyRecovery,
        integration,
      })
    ).kind,
  ).toBe("recorded");
  for (const observed of [
    { ...recovery.observed, clean: false },
    { ...recovery.observed, parents: [h0] },
    { ...recovery.observed, tree: h0 },
  ])
    expect(
      (
        await recoverInterruptedCommit(
          { ...recovery, observed },
          { apply: applyRecovery, integration, pendingCommit: () => prepared },
        )
      ).kind,
    ).toBe("paused");
  expect(applyRecovery).toHaveBeenCalledOnce();
});

it("requires complete stage evidence and separate human acceptance", async () => {
  const { profile, approved, planRef, input, c, a, ha, link } =
    workflowFixture();
  const integration = integrationLookup(
    c,
    a,
    link("B", ha, "e".repeat(40)),
  ).integration;
  const { verifyStage } = await import("../../../src/domain/delivery/stage.js");
  const hb = "e".repeat(40),
    b = link("B", ha, hb);
  const stageRecipe = profile.checks.find((r) => r.scope === "stage")!;
  const stageReceipt = {
    version: 1,
    kind: "check",
    id: "stage-receipt",
    runId: "run",
    planRef,
    recipeId: stageRecipe.recipeId,
    attemptId: "stage-attempt",
    candidate: hb,
    checkerDigest: profile.checker.digest,
    imageId: profile.checker.imageId,
    checkId: "npm-test",
    argv: stageRecipe.argv,
    assertions: stageRecipe.assertions,
    observedExitCode: 0,
    observedDigest: (stageRecipe.assertions[1] as { digest: string }).digest,
    passed: true,
    scope: "stage",
  };
  const stageReview = {
    version: 1,
    id: "stage-review",
    planRef,
    attemptId: "stage-review-attempt",
    candidate: hb,
    reviewedRef: "task",
    scope: "stage",
    worker: "stage-worker",
    reviewer: "stage-reviewer",
    findings: [],
  };
  const stageCommand = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hb,
    observedTree: hb,
    observedRef: "task",
    clean: true,
    candidate: hb,
    links: [c, a, b],
    workerEffects: [],
    checkBindings: [
      { recipeId: stageRecipe.recipeId, receiptId: "stage-receipt" },
    ],
    checkReceipts: [stageReceipt],
    attempts: { [stageRecipe.recipeId]: "stage-attempt" },
    review: stageReview,
    phase: "reviewed",
    verificationId: "verification",
    eventId: "verified-event",
  };
  const verifications: StageVerificationIntent[] = [];
  const applyStage = async (intent: StageVerificationIntent) => {
    verifications.push(intent);
    return { kind: "recorded" as const };
  };
  // given: a newly blocked receipt invalidates the previously selected stage action
  const blockedStage = {
    apply: applyStage,
    schedule: () => scheduling("reviewed", [], ["A"]),
    activeEffects: () => [],
    currentSubject: () => reviewed(stageReview, null, hb, [stageReceipt]),
    integration,
    codeReview: codeReviewLookup(stageReview, null, hb, [stageReceipt]),
    contributors: contributorLookup(planRef, ["C", "A", "B"]),
  };
  // when: an otherwise exact reviewed stage is submitted
  expect((await verifyStage(stageCommand, blockedStage)).kind).toBe("rejected");
  // then: no verification before owner resolution
  expect(verifications).toEqual([]);
  expect(
    (
      await verifyStage(stageCommand, {
        apply: applyStage,
        schedule: () => scheduling("reviewed"),
        activeEffects: () => [],
        currentSubject: () => reviewed(stageReview, null, hb, [stageReceipt]),
        integration,
        codeReview: codeReviewLookup(stageReview, null, hb, [stageReceipt]),
        contributors: contributorLookup(planRef, ["C", "A", "B"]),
      })
    ).kind,
  ).toBe("verified");
  for (const change of [
    { observedHead: ha },
    { observedTree: h0 },
    { observedRef: "foreign-ref" },
    { clean: false },
    { phase: "ready" },
    { links: [c, a] },
    { checkReceipts: [] },
    { review: { ...stageReview, reviewer: "stage-worker" } },
    { review: { ...stageReview, scope: "card" } },
  ])
    expect(
      (
        await verifyStage(
          { ...stageCommand, ...change },
          {
            apply: applyStage,
            schedule: () => scheduling("reviewed"),
            activeEffects: () => [],
            currentSubject: () =>
              reviewed(stageReview, null, hb, [stageReceipt]),
            integration,
            codeReview: codeReviewLookup(stageReview, null, hb, [stageReceipt]),
            contributors: contributorLookup(planRef, ["C", "A", "B"]),
          },
        )
      ).kind,
    ).toBe("rejected");
  const contributorReview = { ...stageReview, reviewer: "worker-A" };
  expect(
    (
      await verifyStage(
        { ...stageCommand, review: contributorReview },
        {
          apply: applyStage,
          schedule: () => scheduling("reviewed"),
          activeEffects: () => [],
          currentSubject: () => reviewed(stageReview, null, hb, [stageReceipt]),
          integration,
          codeReview: codeReviewLookup(contributorReview, null, hb, [
            stageReceipt,
          ]),
          contributors: contributorLookup(planRef, ["C", "A", "B"]),
        },
      )
    ).kind,
  ).toBe("rejected");
  const foreignTree = "f".repeat(40);
  const foreignReview = { ...stageReview, candidate: foreignTree };
  const foreignCheck = { ...stageReceipt, candidate: foreignTree };
  expect(
    (
      await verifyStage(
        {
          ...stageCommand,
          candidate: foreignTree,
          observedTree: foreignTree,
          review: foreignReview,
          checkReceipts: [foreignCheck],
        },
        {
          apply: applyStage,
          schedule: () => scheduling("reviewed"),
          activeEffects: () => [],
          currentSubject: () => reviewed(stageReview, null, hb, [stageReceipt]),
          integration,
          codeReview: codeReviewLookup(foreignReview, null, hb, [foreignCheck]),
          contributors: contributorLookup(planRef, ["C", "A", "B"]),
        },
      )
    ).kind,
  ).toBe("rejected");
  const { reserveReview } =
    await import("../../../src/domain/delivery/review-reservation.js");
  const stageReserve = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    phase: "checked",
    observedHead: hb,
    links: [c, a, b],
    scope: { kind: "stage" },
    candidate: foreignTree,
    candidateRef: "task",
    observedRef: "task",
    observedTree: foreignTree,
    checkBindings: stageCommand.checkBindings,
    checkReceipts: [foreignCheck],
    attempts: stageCommand.attempts,
    worker: "stage-worker",
    workerAttemptId: null,
    reviewer: "stage-reviewer",
    assignmentId: "assignment",
    attemptId: "stage-attempt",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "event",
    workerExited: true,
    workerEffects: [],
    started: 0,
    spentUsd: "0",
    uncertain: false,
  };
  const reservePort = vi.fn<
    import("../../../src/domain/delivery/review-reservation.js").ReviewReservationPort["apply"]
  >(async () => ({ kind: "recorded" }));
  expect(
    (
      await reserveReview(stageReserve, {
        apply: reservePort,
        integration,
        activeEffects: () => [],
        schedule: () => scheduling("checked"),
        step: readyStep(),
      })
    ).kind,
  ).toBe("rejected");
  expect(reservePort).not.toHaveBeenCalled();
  expect(verifications).toMatchObject([
    { verificationId: "verification", observedHead: hb, candidate: hb },
  ]);
  const terminalTree = "1".repeat(40);
  const terminal = {
    ...b,
    candidate: terminalTree,
    checkReceipts: b.checkReceipts.map((receipt) => ({
      ...receipt,
      candidate: terminalTree,
    })),
    review: { ...b.review, candidate: terminalTree },
  };
  const terminalReview = { ...stageReview, candidate: terminalTree };
  const terminalCheck = { ...stageReceipt, candidate: terminalTree };
  const terminalFacts = integrationLookup(c, a, terminal).integration;
  expect(
    (
      await verifyStage(
        {
          ...stageCommand,
          links: [c, a, terminal],
          candidate: terminalTree,
          observedTree: terminalTree,
          review: terminalReview,
          checkReceipts: [terminalCheck],
        },
        {
          apply: applyStage,
          schedule: () => scheduling("reviewed"),
          activeEffects: () => [],
          currentSubject: () =>
            reviewed(terminalReview, null, hb, [terminalCheck]),
          integration: terminalFacts,
          codeReview: codeReviewLookup(terminalReview, null, hb, [
            terminalCheck,
          ]),
          contributors: contributorLookup(planRef, ["C", "A", "B"]),
        },
      )
    ).kind,
  ).toBe("verified");
  // when: a stage check attempt is reused as a reviewer attempt
  const terminalRequest = {
    ...stageReserve,
    links: [c, a, terminal],
    candidate: terminalTree,
    observedTree: terminalTree,
    checkReceipts: [terminalCheck],
  };
  const terminalPort = {
    currentSubject: () => checked(terminalRequest),
    apply: reservePort,
    integration: terminalFacts,
    activeEffects: () => [],
    schedule: () => scheduling("checked"),
    step: readyStep(),
    contributors: contributorLookup(planRef, ["C", "A", "B"]),
  };
  // given: use the same terminal stage facts for preview and command
  const request = {
    runId: "run",
    planRef,
    approvedPlanRef: planRef,
    reviewedPlanRef: planRef,
    owner: input.operator,
    observedOwner: input.operator,
    expectedHead: hb,
    observedHead: hb,
    uncertain: false,
    cards: approved.state.history[0]!.plan.cards.map((card) => ({
      id: card.id,
      dependsOn: card.dependsOn,
      blocked: false,
      recorded: true,
      definesContract: false,
    })),
  };
  for (const valid of [false, true]) {
    const checks = valid
      ? [terminalCheck]
      : [{ ...terminalCheck, recipeId: "unapproved" }];
    const command = {
      ...terminalRequest,
      attemptId: "stage-review-attempt",
      checkReceipts: checks,
    };
    const facts = { ...terminalPort, currentSubject: () => checked(command) };
    const record = {
      ...stageCommand,
      links: command.links,
      candidate: terminalTree,
      observedTree: terminalTree,
      review: terminalReview,
      checkReceipts: checks,
    };
    const reviewedFacts = {
      ...facts,
      schedule: () => scheduling("reviewed"),
      currentSubject: () => reviewed(terminalReview, null, hb, checks),
      codeReview: codeReviewLookup(terminalReview, null, hb, checks),
    };
    // when: both the subject and proposed command carry the same recipe
    expect(
      selectAction(
        { ...request, phase: "checked" },
        { kind: "review", command, facts },
      ).kind,
    ).toBe(valid ? "review" : "rejected");
    expect(
      selectAction(
        { ...request, phase: "reviewed" },
        { kind: "stage", command: record, facts: reviewedFacts },
      ).kind,
    ).toBe(valid ? "record" : "rejected");
    expect(
      selectAction(
        { ...request, phase: "reviewed" },
        {
          kind: "stage",
          command: record,
          facts: { ...reviewedFacts, codeReview: () => null },
        },
      ).kind,
    ).toBe("rejected");
  }
  // then: preview did not reserve or verify anything
  expect(reservePort).not.toHaveBeenCalled();
  expect(verifications.map((intent) => intent.candidate)).toEqual([
    hb,
    terminalTree,
  ]);
  expect((await reserveReview(terminalRequest, terminalPort)).kind).toBe(
    "rejected",
  );
  expect(reservePort).not.toHaveBeenCalled();
  // then: a distinct reviewer start can proceed on this exact terminal tree
  expect(
    (
      await reserveReview(
        { ...terminalRequest, attemptId: "stage-review-attempt" },
        terminalPort,
      )
    ).kind,
  ).toBe("reserved");
  const history = terminalFacts(a.id)!;
  const prior = {
    ...history.contributors[0]!,
    actor: "stage-reviewer",
    attemptId: "earlier-work",
  };
  const integrationWithHistory = (id: string) =>
    id === a.id
      ? { ...history, contributors: [prior, ...history.contributors] }
      : terminalFacts(id);
  // when: the live contributor view omits an earlier author still present in the integration receipt
  expect(
    (
      await reserveReview(
        { ...terminalRequest, attemptId: "stage-review-attempt" },
        { ...terminalPort, integration: integrationWithHistory },
      )
    ).kind,
  ).toBe("rejected");
  expect(reservePort).toHaveBeenCalledOnce();

  const { finishStage } =
    await import("../../../src/domain/delivery/finish.js");
  const applyFinish = vi.fn<
    import("../../../src/domain/delivery/finish.js").FinishPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const finish = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 5,
    observedHead: hb,
    observedTree: hb,
    observedRef: "task",
    clean: true,
    action: "ready",
    phase: "verified",
    verification: {
      id: "verification",
      runId: "run",
      planRef,
      head: hb,
      candidate: hb,
    },
    acceptance: null,
    eventId: "ready-event",
  };
  // when: a caller presents a plausible but unrecorded final verification
  expect(
    (
      await finishStage(finish, {
        apply: applyFinish,
        verification: () => null,
      })
    ).kind,
  ).toBe("rejected");
  expect(applyFinish).not.toHaveBeenCalled();
  expect(
    (
      await finishStage(finish, {
        apply: applyFinish,
        verification: () => finish.verification,
      })
    ).kind,
  ).toBe("ready");
  expect(
    (
      await finishStage(
        { ...finish, action: "accept" },
        { apply: applyFinish, verification: () => finish.verification },
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await finishStage(
        { ...finish, observedHead: ha },
        { apply: applyFinish, verification: () => finish.verification },
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await finishStage(
        {
          ...finish,
          action: "accept",
          phase: "ready",
          acceptance: {
            version: 1,
            kind: "acceptance",
            id: "human-proof",
            planRef,
            operator: "operator-1",
            head: hb,
            verificationReceiptId: "verification",
          },
        },
        { apply: applyFinish, verification: () => finish.verification },
      )
    ).kind,
  ).toBe("accepted");
  expect(applyFinish).toHaveBeenCalledTimes(2);
  const trustedReady = applyFinish.mock.calls[0]![0];
  const trustedFinishPort: import("../../../src/domain/delivery/finish.js").FinishPort =
    {
      verification: () => finish.verification,
      apply: async (intent) => ({
        kind: isDeepStrictEqual(intent, trustedReady) ? "recorded" : "conflict",
      }),
    };
  expect(
    (
      await finishStage(
        {
          ...finish,
          verification: { ...finish.verification, id: "fabricated" },
        },
        trustedFinishPort,
      )
    ).kind,
  ).toBe("rejected");
  expect((await finishStage(finish, trustedFinishPort)).kind).toBe("ready");
});

it("retains prior history and pauses old effects across replan", async () => {
  const { profile, approved, planRef, input, c, a, hc, ha } = workflowFixture();
  const integration = integrationLookup(c, a).integration;
  const apply = vi.fn<DeliveryReservationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const { recoverInterruptedCommit } =
    await import("../../../src/domain/delivery/recovery.js");
  const recovery = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    links: [c],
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
    observed: {
      commit: a.commit,
      parents: [hc],
      tree: a.candidate,
      clean: true,
    },
    eventId: "recovery-event",
  };
  const applyRecovery = vi.fn<
    import("../../../src/domain/delivery/recovery.js").RecoveryPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const { answerAndReplan } =
    await import("../../../src/domain/delivery/answers.js");
  const applyAnswer = vi.fn<
    import("../../../src/domain/delivery/answers.js").ExecutionAnswerPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const answer = {
    state: approved.state,
    planRef,
    digest,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 3,
    observedHead: ha,
    links: [c, a],
    eventId: "answer-event",
    workerEffects: [],
    question: {
      id: "q",
      generation: 1,
      affectedCards: ["B"],
      text: "Which behavior?",
      askedAt: "2026-01-01T00:01:00Z",
      answer: null,
    },
    generation: 1,
    answer: "change",
    answerKind: "requirement-change",
    at: "2026-01-01T00:02:00Z",
  };
  // given: A is already recorded, so clarification cannot silently re-adopt it
  const affected = {
    ...answer,
    question: { ...answer.question, affectedCards: ["A", "B"] },
  };
  const answerPort = {
    recordedAnswer: () => null,
    apply: applyAnswer,
    integration,
  };
  expect(
    (
      await answerAndReplan(
        { ...affected, answerKind: "clarification" },
        answerPort,
      )
    ).kind,
  ).toBe("paused");
  expect(applyAnswer).not.toHaveBeenCalled();
  expect((await answerAndReplan(affected, answerPort)).kind).toBe("answered");
  expect(applyAnswer.mock.calls[0]![0].state.head).toBe(ha);
  expect(applyAnswer.mock.calls[0]![0].state.history[0]!.head).toBe(h0);
  const replanState = applyAnswer.mock.calls[0]![0].state;
  const replacementPlan = savePlan({
    state: replanState,
    digest,
    operator: "operator-1",
    at: "2026-01-01T00:03:00Z",
    profile,
    plan: approved.state.history[0]!.plan,
  });
  expect(replacementPlan.kind).toBe("saved");
  if (replacementPlan.kind === "saved")
    expect(replacementPlan.state.history[1]!.head).toBe(ha);
  if (replacementPlan.kind !== "saved") throw Error("replacement plan");
  const replacementRef = replacementPlan.state.history[1]!.ref;
  const replacementReview = reviewPlan({
    state: replacementPlan.state,
    digest,
    operator: "operator-1",
    planRef: replacementRef,
    at: "2026-01-01T00:04:00Z",
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "new-review",
  });
  if (replacementReview.kind !== "reviewed") throw Error("replacement review");
  const replacementApproval = approvePlan({
    state: replacementReview.state,
    digest,
    operator: "operator-1",
    planRef: replacementRef,
    at: "2026-01-01T00:05:00Z",
    approvalProofId: "new-approval",
  });
  if (replacementApproval.kind !== "approved")
    throw Error("replacement approval");
  expect(
    (
      await recoverInterruptedCommit(
        {
          ...recovery,
          state: replacementApproval.state,
          planRef: replacementRef,
          links: [],
        },
        { apply: applyRecovery, integration },
      )
    ).kind,
  ).toBe("paused");
  expect(applyRecovery).not.toHaveBeenCalled();
  const resumed = {
    ...input,
    state: replacementApproval.state,
    planRef: replacementRef,
    observedHead: ha,
    links: [],
    baseline: { kind: "unresolved" },
  };
  expect(
    (
      await reserveAuthorized(resumed, {
        apply,
        integration,
        activeEffects: () => [],
        schedule: () => scheduling(),
        step: readyStep(),
      })
    ).kind,
  ).toBe("paused");
  expect(
    (
      await reserveAuthorized(
        { ...resumed, links: [c, a], baseline: { kind: "none" } },
        {
          apply,
          integration,
          activeEffects: () => [],
          schedule: () => scheduling(),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await reserveAuthorized(
        {
          ...resumed,
          baseline: {
            kind: "approved-baseline",
            approvalId: "owner-baseline",
            completedCards: ["C", "A"],
          },
        },
        {
          apply,
          integration,
          activeEffects: () => [],
          schedule: () => scheduling(),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("rejected");

  expect(
    (
      await answerAndReplan(
        { ...answer, observedHead: h0 },
        { recordedAnswer: () => null, apply: applyAnswer, integration },
      )
    ).kind,
  ).toBe("rejected");
  expect(applyAnswer).toHaveBeenCalledOnce();
});
