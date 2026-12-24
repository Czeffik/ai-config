import { checked as checkedSubject } from "./fixtures.js";
import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import { selectAction } from "../../../src/domain/delivery/action.js";
import {
  reserveAuthorized,
  type DeliveryReservationPort,
} from "../../../src/domain/delivery/authorization.js";
import {
  requestCorrection,
  type CorrectionPort,
} from "../../../src/domain/delivery/correction.js";
import {
  reserveReview,
  type ReviewReservationPort,
} from "../../../src/domain/delivery/review-reservation.js";
import {
  integrationLookup,
  authors,
  h0,
  readyStep,
  scheduling,
  workflowFixture,
} from "./fixtures.js";

it("reserves C exactly once during a blocked correction and compares scheduling facts at write time", async () => {
  // given: A needs correction and is blocked on an answer, B depends on A
  const { input, planRef } = workflowFixture();
  const blocked = scheduling("fixing", ["A"], ["A"]);
  const command = {
    ...input,
    phase: "fixing",
    links: [],
    observedHead: h0,
    started: 2,
    blockedCards: ["A"],
    cardId: "C",
    attemptId: "work-C",
  };
  const cards = input.state.history[0]!.plan.cards.map(({ id, dependsOn }) => ({
    id,
    dependsOn,
    definesContract: false,
    blocked: id === "A",
    recorded: false,
  }));
  const next = selectAction({
    phase: "fixing",
    runId: "run",
    planRef,
    approvedPlanRef: planRef,
    reviewedPlanRef: planRef,
    owner: input.operator,
    observedOwner: input.operator,
    uncertain: false,
    expectedHead: h0,
    observedHead: h0,
    corrections: ["A"],
    cards,
  });
  expect(next).toEqual({ kind: "claim", cardId: "C" });
  let version = command.expectedVersion;
  const attempts = new Set<string>();
  let durable = blocked;
  const apply = vi.fn<DeliveryReservationPort["apply"]>(async (intent) => {
    if (
      version !== intent.expectedVersion ||
      !isDeepStrictEqual(durable, intent.schedule) ||
      attempts.has(intent.attemptId)
    )
      return { kind: "conflict" };
    attempts.add(intent.attemptId);
    version++;
    return { kind: "recorded" };
  });
  const port = {
    schedule: () => blocked,
    activeEffects: () => [],
    step: readyStep(),
    apply,
  };
  // when: a stale caller hides the correction or its blocker
  for (const change of [
    { phase: "implementing" },
    { cardId: "A" },
    { cardId: "B" },
    { blockedCards: [] },
  ]) {
    expect(
      (await reserveAuthorized({ ...command, ...change }, port)).kind,
    ).toBe("rejected");
  }
  expect(apply).not.toHaveBeenCalled();
  for (const changed of [
    scheduling("fixing", [], ["A"]),
    scheduling(
      "fixing",
      ["A"],
      ["A"],
      [{ cardId: "A", status: "blocked-and-verified-stopped" }],
    ),
  ]) {
    expect(
      (await reserveAuthorized(command, { ...port, schedule: () => changed }))
        .kind,
    ).toBe("rejected");
  }
  expect(apply).not.toHaveBeenCalled();
  // when: the answer arrives between lookup and CAS
  durable = scheduling("fixing", ["A"]);
  expect((await reserveAuthorized(command, port)).kind).toBe("rejected");
  expect(attempts.size).toBe(0);
  // when: competing requests against a current snapshot
  durable = blocked;
  const outcomes = await Promise.all([
    reserveAuthorized(command, port),
    reserveAuthorized({ ...command, attemptId: "other" }, port),
  ]);
  // then: only the selected C has a durable start
  expect(outcomes.map((x) => x.kind).sort()).toEqual(["rejected", "reserved"]);
  expect([...attempts]).toEqual(["work-C"]);
  expect(apply).toHaveBeenCalledTimes(3);
});

it.each([true, false])(
  "honors a stopped C claim when deciding correction A (edit conflict %s)",
  async (conflict) => {
    // given: the conflict, if any, is expressed by C alone
    const { input, planRef, a } = workflowFixture(conflict);
    const stopped = [{ cardId: "C", status: "blocked-and-verified-stopped" }];
    const schedule = scheduling("fixing", ["A"], ["C"], stopped);
    const cards = input.state.history[0]!.plan.cards.map(
      ({ id, dependsOn, editConflicts }) => ({
        id,
        dependsOn,
        editConflicts,
        definesContract: false,
        blocked: id === "C",
        active: id === "C",
        recorded: false,
      }),
    );
    const next = selectAction({
      workerEffects: stopped,
      phase: "fixing",
      runId: "run",
      planRef,
      approvedPlanRef: planRef,
      reviewedPlanRef: planRef,
      owner: input.operator,
      observedOwner: input.operator,
      uncertain: false,
      expectedHead: h0,
      observedHead: h0,
      corrections: ["A"],
      cards,
    });
    const failedCheck = {
      ...a.checkReceipts[0]!,
      passed: false,
      observedExitCode: 1,
    };
    const command = {
      state: input.state,
      digest: input.digest,
      planRef,
      operator: input.operator,
      authority: input.authority,
      expectedVersion: 4,
      phase: "fixing",
      observedHead: h0,
      links: [],
      cardId: "A",
      candidate: a.candidate,
      review: null,
      failedCheck,
      failedAttemptId: failedCheck.attemptId,
      recheckId: null,
      completed: 0,
      started: 1,
      spentUsd: "0",
      workerEffects: stopped,
      attemptId: "fix-A",
      stepGeneration: 1,
      previousAttemptId: null,
      eventId: "event",
      uncertain: false,
    };
    const apply = vi.fn<CorrectionPort["apply"]>(async () => ({
      kind: "recorded",
    }));
    const port = {
      schedule: () => schedule,
      activeEffects: () => stopped,
      step: readyStep(),
      correctionStarts: () => ({
        runId: "run",
        planRef,
        cardId: "A",
        attempts: [],
      }),
      currentCorrection: () => ({
        runId: "run",
        cardId: "A",
        head: h0,
        evidence: failedCheck,
      }),
      checkAttempt: () => ({
        id: failedCheck.attemptId,
        kind: "check-attempt",
        runId: "run",
        planRef,
        cardId: "A",
        candidate: a.candidate,
        recipeId: failedCheck.recipeId,
      }),
      apply,
    };
    // when: a check attempt exists but has no corresponding durable failure
    expect(
      (
        await requestCorrection(command, {
          ...port,
          currentCorrection: () => null,
        })
      ).kind,
    ).toBe("rejected");
    expect(apply).not.toHaveBeenCalled();
    // when: the correction is requested directly
    const result = await requestCorrection(command, port);
    // then: scheduler and reservation agree
    expect(next).toEqual(
      conflict ? { kind: "waiting" } : { kind: "claim", cardId: "A" },
    );
    expect(result.kind).toBe(conflict ? "rejected" : "requested");
    expect(apply).toHaveBeenCalledTimes(conflict ? 0 : 1);
    if (!conflict) expect(apply.mock.calls[0]![0].schedule).toEqual(schedule);
    for (const changed of [
      scheduling("fixing", ["A"], ["A", "C"], stopped),
      scheduling("implementing", [], ["C"], stopped),
      scheduling("fixing", ["C"], ["C"], stopped),
    ]) {
      expect(
        (await requestCorrection(command, { ...port, schedule: () => changed }))
          .kind,
      ).toBe("rejected");
    }
    expect(apply).toHaveBeenCalledTimes(conflict ? 0 : 1);
  },
);

it("only reserves review on the checked card for an actor independent of its whole history", async () => {
  // given: original implemented A and worker corrected it
  const { input, planRef, a } = workflowFixture(true);
  const checked = scheduling("checked", ["A"], [], [], "A");
  const contributors = authors(planRef, "A", "worker", "fix-A");
  const command = {
    state: input.state,
    digest: input.digest,
    planRef,
    operator: input.operator,
    authority: input.authority,
    expectedVersion: 4,
    phase: "checked",
    observedHead: h0,
    links: [],
    scope: { kind: "card", cardId: "A" },
    candidate: a.candidate,
    candidateRef: a.review.reviewedRef,
    observedRef: a.review.reviewedRef,
    observedTree: a.candidate,
    checkBindings: a.checkBindings,
    checkReceipts: a.checkReceipts,
    attempts: a.attempts,
    worker: "worker",
    workerAttemptId: "fix-A",
    reviewer: "independent",
    assignmentId: "assignment",
    attemptId: "review",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "event",
    workerExited: true,
    workerEffects: [],
    started: 2,
    spentUsd: "0",
    uncertain: false,
  };
  const apply = vi.fn<ReviewReservationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const reservation = {
    runId: "run",
    planRef,
    cardId: "A",
    role: "implementer",
    scope: "card",
    step: "correction",
    generation: 2,
    attemptId: "fix-A",
    claimId: "claim",
    path: "/worker",
    head: h0,
    status: "registered",
  };
  const port = {
    currentSubject: () => checkedSubject(command, 2, true),
    workerReservation: () => reservation,
    schedule: () => checked,
    activeEffects: () => [],
    step: readyStep(),
    contributors,
    workerCompletion: () => ({
      kind: "role-completion",
      claimId: "claim",
      generation: 2,
      ref: a.review.reviewedRef,
      runId: "run",
      planRef,
      cardId: "A",
      attemptId: "fix-A",
      candidate: a.candidate,
      worker: "worker",
      outcome: "completed",
    }),
    apply,
  };
  // when: a delayed caller uses the previous registered worker, ref and checks on this same HEAD
  const oldTree = "9".repeat(40);
  const old = {
    ...command,
    workerAttemptId: "original-impl",
    worker: "original",
    candidate: oldTree,
    observedTree: oldTree,
    candidateRef: "old",
    observedRef: "old",
    attempts: { "check-A": "old-check" },
    checkReceipts: a.checkReceipts.map((check) => ({
      ...check,
      id: "old-check-id",
      candidate: oldTree,
      attemptId: "old-check",
    })),
    checkBindings: [{ recipeId: "check-A", receiptId: "old-check-id" }],
  };
  const previous = {
    ...port,
    workerReservation: () => ({
      ...reservation,
      attemptId: "original-impl",
      step: "implementer",
      generation: 1,
      claimId: "old-claim",
    }),
    workerCompletion: () => ({
      ...port.workerCompletion(),
      attemptId: "original-impl",
      worker: "original",
      candidate: oldTree,
      ref: "old",
      generation: 1,
      claimId: "old-claim",
    }),
  };
  expect((await reserveReview(old, previous)).kind).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
  // when: a prior contributor, an incomplete inventory, a moved phase or blocked card is supplied
  expect(
    (await reserveReview({ ...command, reviewer: "original" }, port)).kind,
  ).toBe("rejected");
  expect(
    (await reserveReview(command, { ...port, contributors: () => [] })).kind,
  ).toBe("rejected");
  for (const changed of [
    { ...checked, checkedCardId: "C" },
    { ...checked, blockedCards: ["A"] },
    { ...checked, phase: "fixing" },
    {
      ...checked,
      blockedCards: ["C"],
      workerEffects: [{ cardId: "C", status: "blocked-and-verified-stopped" }],
    },
  ]) {
    expect(
      (
        await reserveReview(
          { ...command, workerEffects: changed.workerEffects },
          {
            ...port,
            schedule: () => changed,
            activeEffects: () => changed.workerEffects,
          },
        )
      ).kind,
    ).toBe("rejected");
  }
  for (const change of [
    { status: "pending" },
    { attemptId: "first" },
    { step: "implementer" },
    { head: a.commit },
    { generation: 1 },
    { claimId: "other" },
    { role: "reviewer" },
    { cardId: "C" },
  ]) {
    expect(
      (
        await reserveReview(command, {
          ...port,
          workerReservation: () => ({ ...reservation, ...change }),
        })
      ).kind,
    ).toBe("rejected");
  }
  for (const change of [
    { claimId: "other" },
    { generation: 1 },
    { attemptId: "first" },
    { ref: "different" },
  ]) {
    expect(
      (
        await reserveReview(command, {
          ...port,
          workerCompletion: () => ({ ...port.workerCompletion(), ...change }),
        })
      ).kind,
    ).toBe("rejected");
  }
  for (const attemptId of ["fix-A", a.checkReceipts[0]!.attemptId]) {
    expect((await reserveReview({ ...command, attemptId }, port)).kind).toBe(
      "rejected",
    );
  }
  // then: only the unrelated reviewer can reserve, with the whole inventory guarded by CAS
  expect(apply).not.toHaveBeenCalled();
  expect((await reserveReview(command, port)).kind).toBe("reserved");
  expect(apply.mock.calls[0]![0]).toMatchObject({
    schedule: checked,
    contributors: contributors(),
  });
});

it("rejects inconsistent generation history even when storage marks the step eligible", async () => {
  // given: a first start or a retry with a missing predecessor or reused attempt identity
  const { input } = workflowFixture();
  const apply = vi.fn<DeliveryReservationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  for (const [generation, previousAttemptId, retryAuthorized] of [
    [2, null, false],
    [2, null, true],
    [1, "previous", true],
    [1, null, true],
    [2, input.attemptId, true],
  ] as const) {
    const port = {
      schedule: () => scheduling(),
      activeEffects: () => [],
      step: () => ({
        ...readyStep(generation, previousAttemptId)(
          "run",
          input.planRef,
          "implementer",
          "card",
          "B",
        ),
        retryAuthorized,
      }),
      ...integrationLookup(...input.links),
      apply,
    };
    // when: caller and port agree on the same malformed step
    expect(
      (
        await reserveAuthorized(
          { ...input, stepGeneration: generation, previousAttemptId },
          port,
        )
      ).kind,
    ).toBe("rejected");
  }
  // then: no durable reservation
  expect(apply).not.toHaveBeenCalled();
});

it("requires a trusted stopped attempt in the same step immediately before an authorized retry", async () => {
  // given: A stopped while asking a question, then the owner answered
  const { input, planRef } = workflowFixture();
  const prior = {
    runId: "run",
    planRef,
    cardId: "A",
    role: "implementer",
    scope: "card",
    generation: 1,
    attemptId: "old",
    status: "verified-stopped",
  };
  const command = {
    ...input,
    links: [],
    observedHead: h0,
    cardId: "A",
    previousAttemptId: "old",
    attemptId: "new",
    stepGeneration: 2,
  };
  const apply = vi.fn<DeliveryReservationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const port = {
    schedule: () => scheduling(),
    step: readyStep(2, "old"),
    activeEffects: () => [],
    apply,
  };
  // when: authorization is present but the independently stored attempt is missing or stale
  for (const change of [
    null,
    { scope: "stage" },
    { role: "reviewer" },
    { runId: "other" },
    { planRef: "other" },
    { generation: 2 },
    { cardId: "B" },
    { attemptId: "different" },
    { status: "uncertain" },
    { status: "running" },
  ]) {
    const priorAttempt = () => change && { ...prior, ...change };
    expect(
      (await reserveAuthorized(command, { ...port, priorAttempt })).kind,
    ).toBe("rejected");
  }
  // then: only the verified prior attempt may start a fresh generation
  expect(apply).not.toHaveBeenCalled();
  expect(
    (await reserveAuthorized(command, { ...port, priorAttempt: () => prior }))
      .kind,
  ).toBe("reserved");
  expect(apply.mock.calls[0]![0]).toMatchObject({ priorAttempt: prior });
});

it("keeps a questioned receipt immutable, excludes its dependents and reserves unrelated work", async () => {
  // given: A is recorded and an owner replan is required
  const { input, link } = workflowFixture();
  const a = link("A", h0, "7".repeat(40));
  const command = {
    ...input,
    observedHead: a.commit,
    links: [a],
    blockedCards: ["A"],
  };
  const apply = vi.fn<DeliveryReservationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const port = {
    apply,
    ...integrationLookup(a),
    activeEffects: () => [],
    schedule: () => scheduling("implementing", [], ["A"]),
    step: readyStep(),
  };
  // when: A or B is requested
  for (const cardId of ["A", "B"])
    expect((await reserveAuthorized({ ...command, cardId }, port)).kind).toBe(
      "rejected",
    );
  expect(apply).not.toHaveBeenCalled();
  // then: only C may reserve
  expect(
    (await reserveAuthorized({ ...command, cardId: "C" }, port)).kind,
  ).toBe("reserved");
  expect(apply.mock.calls[0]![0]).toMatchObject({
    links: [a],
    blockedCards: ["A"],
  });
});
