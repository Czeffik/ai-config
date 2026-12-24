import { readyStep, scheduling } from "./fixtures.js";
import { describe, expect, it, vi } from "vitest";
import { replan } from "../../../src/domain/plans/lifecycle.js";
import {
  reserveAuthorized,
  type DeliveryReservationPort,
} from "../../../src/domain/delivery/authorization.js";
import { digest, fixture, h0, h1 } from "./fixtures.js";

describe("atomic authorization of delivery", () => {
  it("uses F3a and reserves within the approved limit in one compare-and-swap", async () => {
    const apply = vi.fn<DeliveryReservationPort["apply"]>(async () => ({
      kind: "recorded" as const,
    }));
    const input = fixture();
    expect(
      await reserveAuthorized(input, {
        apply,
        activeEffects: () => [],
        schedule: () => scheduling(),
        step: readyStep(),
      }),
    ).toMatchObject({
      kind: "reserved",
      planRef: input.planRef,
      attemptId: input.attemptId,
      evidenceIds: [],
    });
    expect(
      await reserveAuthorized(
        { ...input, phase: "ready" },
        {
          apply,
          activeEffects: () => [],
          schedule: () => scheduling(),
          step: readyStep(),
        },
      ),
    ).toEqual({ kind: "rejected", reason: "invalid-command" });
    expect(apply.mock.calls[0]![0]).toMatchObject({
      attemptId: input.attemptId,
      planReviewId: "plan-review",
    });
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0]![0]).toMatchObject({
      expectedVersion: 3,
      role: "implementer",
      planReviewId: "plan-review",
      approvalProofId: "approval",
      attemptId: "attempt",
    });
    for (const change of [
      { observedHead: h1 },
      { phase: "ready" },
      { started: 7 },
      { uncertain: true },
      {
        workerEffects: [{ cardId: "card-1", status: "running" }],
        activeCards: ["card-1"],
        blockedCards: ["card-1"],
      },
      { authority: { actor: "other", proofId: "session" } },
    ])
      expect(
        (
          await reserveAuthorized(
            { ...input, ...change },
            {
              apply,
              activeEffects: () => [],
              schedule: () => scheduling(),
              step: readyStep(),
            },
          )
        ).kind,
      ).toBe("rejected");
    expect(
      await reserveAuthorized(
        { ...input, spentUsd: "5.000" },
        {
          apply,
          activeEffects: () => [],
          schedule: () => scheduling(),
          step: readyStep(),
        },
      ),
    ).toEqual({ kind: "paused", reason: "budget-exhausted" });
    expect(
      await reserveAuthorized(
        { ...input, spentUsd: null },
        {
          apply,
          activeEffects: () => [],
          schedule: () => scheduling(),
          step: readyStep(),
        },
      ),
    ).toEqual({ kind: "paused", reason: "budget-unknown" });
    expect(apply).toHaveBeenCalledOnce();
  });
  it("rejects an invalidated plan before requesting a reservation", async () => {
    const apply = vi.fn<DeliveryReservationPort["apply"]>(async () => ({
      kind: "recorded" as const,
    }));
    const input = fixture();
    const result = replan({
      state: input.state,
      digest,
      planRef: input.planRef,
      operator: input.operator,
      at: "2026-01-01T00:02:00Z",
      reason: "changed",
    });
    if (result.kind !== "replanned") throw Error("replan");
    expect(
      (
        await reserveAuthorized(
          { ...input, state: result.state },
          {
            apply,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
          },
        )
      ).kind,
    ).toBe("rejected");
    expect(apply).not.toHaveBeenCalled();
  });
});

it("stores one reservation under concurrent stale requests", async () => {
  const input = fixture();
  let version = input.expectedVersion;
  let count = 0;
  const attempts = new Set<string>();
  const port: DeliveryReservationPort = {
    activeEffects: () => [],
    schedule: () => scheduling(),
    step: readyStep(),
    apply: async (intent) => {
      if (
        intent.expectedVersion !== version ||
        intent.started !== count ||
        attempts.has(intent.attemptId) ||
        JSON.stringify(intent.state) !== JSON.stringify(input.state) ||
        intent.planReviewId !== "plan-review" ||
        intent.approvalProofId !== "approval" ||
        intent.authority.proofId !== "session"
      )
        return { kind: "conflict" };
      attempts.add(intent.attemptId);
      count++;
      version++;
      return { kind: "recorded" };
    },
  };
  const outcomes = await Promise.all([
    reserveAuthorized(input, port),
    reserveAuthorized(input, port),
  ]);
  expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual([
    "rejected",
    "reserved",
  ]);
  expect(count).toBe(1);
  expect(
    (
      await reserveAuthorized(
        { ...input, expectedVersion: version, started: count },
        port,
      )
    ).kind,
  ).toBe("rejected");
});

it("invalidates F3a approval atomically with a requirement-changing answer", async () => {
  const input = fixture();
  const apply = vi.fn<
    import("../../../src/domain/delivery/answers.js").ExecutionAnswerPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const { answerAndReplan } =
    await import("../../../src/domain/delivery/answers.js");
  const command = {
    state: input.state,
    digest,
    planRef: input.planRef,
    operator: input.operator,
    authority: input.authority,
    expectedVersion: 3,
    eventId: "event-1",
    workerEffects: [],
    observedHead: h0,
    links: [],
    question: {
      id: "q",
      generation: 1,
      affectedCards: ["card-1"],
      text: "Which behavior?",
      askedAt: "2026-01-01T00:01:00Z",
      answer: null,
    },
    generation: 1,
    answer: "changed",
    answerKind: "requirement-change",
    at: "2026-01-01T00:02:00Z",
  };
  expect(
    (await answerAndReplan(command, { recordedAnswer: () => null, apply }))
      .kind,
  ).toBe("answered");
  const intent = apply.mock.calls[0]![0];
  // when: a retry arrives after this very answer invalidated the plan
  const recorded = {
    runId: "run",
    planRef: input.planRef,
    operator: input.operator,
    question: intent.question,
    eventId: command.eventId,
  };
  const retry = { ...command, state: intent.state };
  expect(
    (await answerAndReplan(retry, { apply, recordedAnswer: () => recorded }))
      .kind,
  ).toBe("answered");
  for (const change of [
    { runId: "other" },
    { operator: "other" },
    { planRef: "later" },
    { question: { ...intent.question, generation: 2 } },
  ])
    expect(
      (
        await answerAndReplan(retry, {
          apply,
          recordedAnswer: () => ({ ...recorded, ...change }),
        })
      ).kind,
    ).toBe("rejected");
  expect(apply).toHaveBeenCalledOnce();

  expect(intent.state.history[0]!.status).toBe("invalidated");
  expect(intent.state.history[0]!.approval).toEqual(
    input.state.history[0]!.approval,
  );
  expect(intent.question.answer).toMatchObject({
    text: "changed",
    kind: "requirement-change",
  });
  expect(
    (
      await answerAndReplan(
        { ...command, generation: 2 },
        { recordedAnswer: () => null, apply },
      )
    ).kind,
  ).toBe("rejected");
  expect(apply).toHaveBeenCalledOnce();
});

it("does not reuse answers across generations or lose history on replan", async () => {
  const input = fixture();
  const { answerAndReplan } =
    await import("../../../src/domain/delivery/answers.js");
  type Intent =
    import("../../../src/domain/delivery/answers.js").ExecutionAnswerIntent;
  let state = input.state;
  let question: Intent["previousQuestion"] = {
    id: "q",
    generation: 1,
    affectedCards: ["card-1"],
    text: "Which behavior?",
    askedAt: "2026-01-01T00:01:00Z",
    answer: null,
  };
  let version = 3;
  const events = new Set<string>();
  const history: Intent["question"][] = [];
  const lookup = (
    runId: string,
    planRef: string,
    id: string,
    generation: number,
  ) => {
    const recorded = history.find(
      (q) => q.generation === generation && q.id === id,
    );
    return recorded
      ? {
          runId,
          planRef,
          operator: input.operator,
          question: recorded,
          eventId: "event-" + generation,
        }
      : null;
  };
  const writes = vi.fn();
  const port = {
    recordedAnswer: lookup,
    apply: async (intent: Intent) => {
      writes();
      if (
        intent.expectedVersion !== version ||
        events.has(intent.event.id) ||
        JSON.stringify(intent.previousState) !== JSON.stringify(state) ||
        JSON.stringify(intent.previousQuestion) !== JSON.stringify(question) ||
        intent.authority.proofId !== "session"
      )
        return { kind: "conflict" as const };
      state = intent.state;
      events.add(intent.event.id);
      history.push(intent.question);
      version++;
      question = {
        ...question,
        answer: null,
        generation: question.generation + 1,
      };
      return { kind: "recorded" as const };
    },
  };
  const command = {
    state,
    digest,
    planRef: input.planRef,
    operator: input.operator,
    authority: input.authority,
    expectedVersion: version,
    eventId: "event-1",
    workerEffects: [],
    observedHead: h0,
    links: [],
    question,
    generation: 1,
    answer: "clarified",
    answerKind: "clarification",
    at: "2026-01-01T00:02:00Z",
  };
  expect((await answerAndReplan(command, port)).kind).toBe("answered");
  // when: the same decision is retried after the public question ID is reused
  expect(
    await answerAndReplan({ ...command, eventId: "retry" }, port),
  ).toMatchObject({ kind: "answered", eventId: "event-1" });
  for (const changed of [
    { answer: "other" },
    { answerKind: "requirement-change" },
  ])
    expect((await answerAndReplan({ ...command, ...changed }, port)).kind).toBe(
      "rejected",
    );
  // then: no second write or event
  expect(writes).toHaveBeenCalledOnce();
  expect(
    (
      await answerAndReplan(
        {
          ...command,
          state,
          expectedVersion: version,
          question,
          generation: 1,
        },
        port,
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await answerAndReplan(
        {
          ...command,
          state,
          expectedVersion: version,
          question,
          generation: 2,
          eventId: "event-2",
          answer: "new requirement",
          answerKind: "requirement-change",
        },
        port,
      )
    ).kind,
  ).toBe("answered");
  expect(state.history[0]!.status).toBe("invalidated");
  expect(state.history[0]!.ref).toBe(input.planRef);
  expect(history.map((item) => item.answer.text)).toEqual([
    "clarified",
    "new requirement",
  ]);
});

it("permits zero corrections and treats advice without a new reservation", async () => {
  const { requestAuthorizedCorrection } =
    await import("../../../src/domain/delivery/correction.js");
  const input = fixture(0);
  const finding = {
    id: "f",
    location: "src/file",
    severity: "must-fix",
    priority: "P1",
    rule: "rule",
    trigger: "trigger",
    impact: "impact",
    evidence: ["evidence"],
    reproduction: "case",
    expectedResolution: "repair",
  };
  const review = {
    version: 1,
    id: "review",
    planRef: input.planRef,
    attemptId: "review-attempt",
    candidate: h1,
    reviewedRef: "ref",
    scope: "card",
    worker: "worker",
    reviewer: "reviewer",
    findings: [finding],
  };
  const command = {
    state: input.state,
    digest,
    planRef: input.planRef,
    operator: input.operator,
    authority: input.authority,
    expectedVersion: 3,
    observedHead: h0,
    links: [],
    cardId: "card-1",
    candidate: h1,
    review,
    failedCheck: null,
    failedAttemptId: null,
    recheckId: "recheck",
    phase: "fixing",
    completed: 0,
    started: 0,
    spentUsd: "0",
    workerEffects: [],
    attemptId: "correction",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "event",
    uncertain: false,
  };
  const apply = vi.fn<
    import("../../../src/domain/delivery/correction.js").AuthorizedCorrectionPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const trigger = (severity: string) => () => ({
    runId: "run",
    cardId: "card-1",
    head: h0,
    evidence: { ...review, findings: [{ ...finding, severity }] },
  });
  for (const severity of ["must-fix", "should-fix"])
    expect(
      (
        await requestAuthorizedCorrection(
          {
            ...command,
            review: { ...review, findings: [{ ...finding, severity }] },
          },
          {
            apply,
            currentCorrection: trigger(severity),
            activeEffects: () => [],
            schedule: () => scheduling("fixing", ["card-1"]),
            step: readyStep(),
          },
        )
      ).kind,
    ).toBe("paused");
  expect(
    (
      await requestAuthorizedCorrection(
        {
          ...command,
          review: {
            ...review,
            findings: [{ ...finding, severity: "nice-to-have" }],
          },
        },
        {
          apply,
          activeEffects: () => [],
          currentCorrection: trigger("nice-to-have"),
          schedule: () => scheduling("fixing", ["card-1"]),
          step: readyStep(),
        },
      )
    ).kind,
  ).toBe("advisory");
  expect(apply).not.toHaveBeenCalled();
});
