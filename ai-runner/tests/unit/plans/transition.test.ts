import { describe, expect, it, vi } from "vitest";
import {
  transitionPlan,
  authorizeRecordedPlan,
  type PlanTransitionIntent,
} from "../../../src/domain/plans/transition.js";

describe("atomic plan transitions", () => {
  it("rejects malformed or unauthorized decisions before calling the store", async () => {
    // given: an atomic store double and an invalid command
    const apply = vi.fn();
    // when: a malformed approval is requested
    const result = await transitionPlan(
      {
        action: "approve",
        command: {},
        expectedStateVersion: 1,
        eventId: "event",
      },
      { apply },
    );
    // then: it returns one rejection and requests no effect
    expect(result.kind).toBe("rejected");
    expect(apply).not.toHaveBeenCalled();
  });
});

it("requests one state and event in a compare-and-set transition", async () => {
  // given: an initial run and a store accepting an atomic transition
  const apply = vi.fn(async (_intent: PlanTransitionIntent) => ({
    kind: "recorded" as const,
  }));
  const state = {
    runId: "run",
    repository: "/repo",
    head: "a".repeat(40),
    owner: "owner",
    revision: 0,
    history: [],
    questions: [],
  };
  // when: the owner opens a planning question
  const result = await transitionPlan(
    {
      action: "ask",
      command: {
        state,
        operator: "owner",
        at: "2026-01-01T00:00:00Z",
        digest: () => "a".repeat(64),
        questionId: "q",
        consequence: "scope",
        recommendation: "A",
      },
      expectedStateVersion: 4,
      eventId: "event",
      authority: { actor: "owner", proofId: "session" },
    },
    { apply },
  );
  // then: state, expected version and event are submitted together once
  expect(result.kind).toBe("recorded");
  expect(apply).toHaveBeenCalledOnce();
  expect(apply.mock.calls[0]![0]).toMatchObject({
    runId: "run",
    expectedStateVersion: 4,
    event: {
      id: "event",
      kind: "asked",
      actor: "owner",
      planRef: null,
      reviewReceiptId: null,
    },
    authority: { actor: "owner", proofId: "session" },
    state: { questions: [{ id: "q" }] },
  });
});

it("does not write when the supplied identity differs from the command operator", async () => {
  // given: a caller claiming another operator
  const apply = vi.fn(async (_intent: PlanTransitionIntent) => ({
    kind: "recorded" as const,
  }));
  const state = {
    runId: "run",
    repository: "/repo",
    head: "a".repeat(40),
    owner: "owner",
    revision: 0,
    history: [],
    questions: [],
  };
  // when: the caller attempts a planning question
  const result = await transitionPlan(
    {
      action: "ask",
      command: {
        state,
        operator: "owner",
        at: "2026-01-01T00:00:00Z",
        digest: () => "a".repeat(64),
        questionId: "q",
        consequence: "scope",
        recommendation: "A",
      },
      expectedStateVersion: 0,
      eventId: "event",
      authority: { actor: "other", proofId: "session" },
    },
    { apply },
  );
  // then: it is rejected before the trusted port is called
  expect(result.kind).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
});
it("submits the exact prior state for atomic comparison", async () => {
  const state = {
    runId: "run",
    repository: "/repo",
    head: "a".repeat(40),
    owner: "owner",
    revision: 0,
    history: [],
    questions: [],
  };
  const apply = vi.fn(async (intent: PlanTransitionIntent) => ({
    kind:
      JSON.stringify(intent.previousState) === JSON.stringify(state)
        ? ("recorded" as const)
        : ("conflict" as const),
  }));
  const result = await transitionPlan(
    {
      action: "ask",
      command: {
        state,
        operator: "owner",
        at: "2026-01-01T00:00:00Z",
        digest: () => "a".repeat(64),
        questionId: "q",
        consequence: "scope",
        recommendation: "A",
      },
      expectedStateVersion: 0,
      eventId: "event",
      authority: { actor: "owner", proofId: "session" },
    },
    { apply },
  );
  expect(result.kind).toBe("recorded");
  expect(apply.mock.calls[0]![0].previousState).toEqual(state);
});
it("refuses authorization when the trusted store rejects the claimed state", async () => {
  // given: forged caller-supplied state and a trusted store that detects it
  const verify = vi.fn(async () => ({ kind: "conflict" as const }));
  // when: authorization is requested
  const result = await authorizeRecordedPlan(
    {
      command: {},
      expectedStateVersion: 1,
      authority: { actor: "owner", proofId: "human" },
    },
    { verify },
  );
  // then: it returns a rejection without authorizing any launch
  expect(result.kind).toBe("rejected");
});
it("reports a safe reason for malformed and conflicted transitions", async () => {
  expect(await transitionPlan({}, { apply: vi.fn() })).toMatchObject({
    kind: "rejected",
    reason: "invalid-command",
  });
  const state = {
    runId: "run",
    repository: "/repo",
    head: "a".repeat(40),
    owner: "owner",
    revision: 0,
    history: [],
    questions: [],
  };
  const result = await transitionPlan(
    {
      action: "ask",
      command: {
        state,
        operator: "owner",
        at: "2026-01-01T00:00:00Z",
        digest: () => "a".repeat(64),
        questionId: "q",
        consequence: "scope",
        recommendation: "A",
      },
      expectedStateVersion: 0,
      eventId: "event",
      authority: { actor: "owner", proofId: "session" },
    },
    { apply: async () => ({ kind: "conflict" }) },
  );
  expect(result).toMatchObject({ kind: "rejected", reason: "state-conflict" });
});
it("rejects whitespace event and authority identifiers before calling the store", async () => {
  const apply = vi.fn();
  const state = {
    runId: "run",
    repository: "/repo",
    head: "a".repeat(40),
    owner: "owner",
    revision: 0,
    history: [],
    questions: [],
  };
  const base = {
    action: "ask",
    command: {
      state,
      operator: "owner",
      at: "2026-01-01T00:00:00Z",
      digest: () => "a".repeat(64),
      questionId: "q",
      consequence: "scope",
      recommendation: "A",
    },
    expectedStateVersion: 0,
    eventId: "event",
    authority: { actor: "owner", proofId: "proof" },
  };
  expect(
    (await transitionPlan({ ...base, eventId: "  " }, { apply })).kind,
  ).toBe("rejected");
  expect(
    (
      await transitionPlan(
        { ...base, authority: { actor: "owner", proofId: "  " } },
        { apply },
      )
    ).kind,
  ).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
});
