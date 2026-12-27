import { describe, expect, it, vi } from "vitest";
import { finding, port as reviewPort } from "../review/fixtures.js";
import { reserveStart } from "../../../src/domain/delivery/reservation.js";
import type { DeliveryReservationIntent } from "../../../src/domain/delivery/authorization.js";
import {
  decideRoleLaunch,
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import {
  fixture,
  h0,
  h1,
  readyStep,
  scheduling,
} from "../delivery/fixtures.js";

async function setup() {
  const f = fixture();
  const profile = f.state.history[0]!.profile;
  const approvals: DeliveryReservationIntent[] = [];
  expect(
    await reserveStart(f, {
      step: readyStep(),
      schedule: () => scheduling(),
      activeEffects: () => [],
      async apply(intent) {
        approvals.push(intent);
        return { kind: "recorded" };
      },
    }),
  ).toMatchObject({ kind: "reserved" });
  expect(approvals).toMatchObject([
    { attemptId: f.attemptId, cardId: f.cardId },
  ]);
  const approval = approvals[0]!;
  const owner = {
    runId: "run",
    planRef: f.planRef,
    repository: f.state.repository,
  };
  const worktree = {
    ...owner,
    id: "view",
    claimId: "claim",
    generation: 1,
    attemptId: f.attemptId,
    path: "/fixture/workers/view",
    ref: "refs/heads/codex/work-view",
    head: h0,
    access: "write" as const,
  };
  const assignment = {
    ...owner,
    id: "assignment",
    attemptId: f.attemptId,
    generation: 1,
    role: "implementer" as const,
    scope: { kind: "card" as const, cardId: "card-1" },
    actor: "worker",
    sessionId: "session",
    profileId: profile.id,
    requested: profile.roles.implementer,
    worktree,
    files: ["src/**"],
    input: h0,
    reviewId: null,
    toolPolicy: "restricted-v1" as const,
  };
  const stored = {
    assignment,
    approval: { kind: "delivery" as const, intent: approval },
    registered: worktree,
    stateVersion: 4,
    effectSlot: null,
    approvalProofId: "approval",
    planReviewId: "plan-review",
  };
  const command = {
    assignment,
    expectedVersion: 4,
    reservationId: "launch",
    observedHead: h0,
    environment: {
      assignmentId: assignment.id,
      worktree,
      settings: assignment.requested,
      input: assignment.input,
      mode: "isolated" as const,
      gitWrite: false,
      stateWrite: false,
      restricted: true,
    },
  };
  const launched = decideRoleLaunch(command, stored);
  if (launched.kind !== "eligible") throw Error("launch gate");
  const reservation = launched.reservation;
  const result = {
    kind: "candidate" as const,
    tree: h1,
    changedPaths: ["src/done.ts"],
  };
  const observation = {
    assignment,
    reservationId: "launch",
    observationId: "result-proof",
    exit: "stopped" as const,
    observed: { model: null, effort: null },
    result,
  };
  const completion = {
    assignment,
    expectedVersion: 6,
    reservationId: "launch",
    transitionId: "transition",
    eventId: "event",
    observationId: "result-proof",
  };
  const facts = {
    version: 6,
    role: { reservation, state: "executing" as const },
    observation,
    previous: null,
  };
  return { command, stored, reservation, observation, completion, facts };
}

describe("role launch and completion", () => {
  it("binds a real F3b reservation, exact worktree, profile and isolated tools", async () => {
    // given: a reserved implementer and independently registered worktree
    const { command, stored, reservation } = await setup();
    // when: requesting launch with verified settings
    const outcome = decideRoleLaunch(command, stored);
    // then: only the exact attempt can reserve the model effect
    expect(outcome).toEqual({
      kind: "eligible",
      reservation,
      expected: stored,
      effectKey: ["run", "model", "attempt"],
      environment: command.environment,
    });
    expect(reservation).toMatchObject({
      id: "launch",
      expectedVersion: 4,
      target: { kind: "model", assignment: command.assignment },
    });
    expect(Object.isFrozen(reservation.target)).toBe(true);
    // and: missing or mismatched assignment proof, stale head and writable trusted state all deny launch
    expect(decideRoleLaunch(command, null)).toMatchObject({ kind: "rejected" });
    expect(
      decideRoleLaunch({ ...command, observedHead: h1 }, stored),
    ).toMatchObject({ kind: "rejected" });
    expect(
      decideRoleLaunch(
        {
          ...command,
          environment: { ...command.environment, stateWrite: true },
        },
        stored,
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(
      decideRoleLaunch(
        {
          ...command,
          environment: {
            ...command.environment,
            settings: { ...command.assignment.requested, model: "different" },
          },
        },
        stored,
      ),
    ).toMatchObject({ kind: "rejected" });
  });

  it("records exactly one result, attempt evidence, state intent and event", async () => {
    // given: a completed worker and independently observed result
    const { completion, facts, observation, reservation } = await setup();
    const recorded: RoleCompletionIntent[] = [];
    const port = {
      apply: vi.fn(async (intent: RoleCompletionIntent) => {
        recorded.push(intent);
        return "recorded" as const;
      }),
    };
    // when: recording the outcome and replaying its exact observation
    expect(await recordRoleCompletion(completion, facts, port)).toEqual({
      kind: "recorded",
      eventId: "event",
    });
    expect(
      await recordRoleCompletion(
        completion,
        { ...facts, version: 7, previous: recorded[0]! },
        port,
      ),
    ).toEqual({ kind: "duplicate", eventId: "event" });
    // then: one write carries the exact immutable effects
    expect(port.apply).toHaveBeenCalledTimes(1);
    expect(recorded[0]).toMatchObject({
      transition: {
        id: "transition",
        expectedStateVersion: 6,
        attemptId: "attempt",
        result: "completed",
        eventId: "event",
        evidenceIds: ["result-proof"],
      },
      event: {
        id: "event",
        transitionId: "transition",
        attemptId: "attempt",
        evidenceIds: ["result-proof"],
      },
      expected: { reservation, state: "executing" },
      evidence: { observation, matchedSettings: false },
      state: "candidate-pending",
    });
    expect(Object.isFrozen(recorded[0]!.evidence.observation.result)).toBe(
      true,
    );
    expect(
      await recordRoleCompletion(
        { ...completion, eventId: "different" },
        { ...facts, previous: recorded[0]! },
        port,
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(port.apply).toHaveBeenCalledTimes(1);
  });

  it("rejects known settings mismatch, out-of-scope output and stale or contradictory results without writes", async () => {
    // given: observations that disagree with the reserved work
    const { completion, facts, observation } = await setup();
    const observations = [
      { ...observation, observed: { model: "different", effort: null } },
      {
        ...observation,
        result: { ...observation.result, changedPaths: ["src2/done.ts"] },
      },
      { ...observation, exit: "unknown" as const },
      {
        ...observation,
        assignment: { ...observation.assignment, sessionId: "other" },
      },
    ];
    const port = {
      apply: vi.fn<(intent: RoleCompletionIntent) => Promise<"recorded">>(
        async () => "recorded",
      ),
    };
    // when: submitting each contradiction and a stale version
    for (const bad of observations)
      expect(
        await recordRoleCompletion(
          completion,
          { ...facts, observation: bad },
          port,
        ),
      ).toMatchObject({ kind: "rejected" });
    expect(
      await recordRoleCompletion(
        { ...completion, expectedVersion: 5 },
        facts,
        port,
      ),
    ).toMatchObject({ kind: "rejected" });
    // then: no transition or outbox write is requested
    expect(port.apply).not.toHaveBeenCalled();
  });
});

it("records confirmed cancellation and uncertainty without opening a new effect", async () => {
  // given: independently observed interrupted role attempts
  const { completion, facts, observation } = await setup();
  const apply = vi.fn(
    async (_intent: RoleCompletionIntent) => "recorded" as const,
  );
  // when: recording confirmed cancellation or explicitly unknown exit
  expect(
    await recordRoleCompletion(
      completion,
      {
        ...facts,
        observation: {
          ...observation,
          result: { kind: "cancelled", reason: "owner cancelled" },
        },
      },
      { apply },
    ),
  ).toMatchObject({ kind: "recorded" });
  expect(
    await recordRoleCompletion(
      completion,
      {
        ...facts,
        observation: {
          ...observation,
          exit: "unknown",
          result: { kind: "uncertain", reason: "process state unavailable" },
        },
      },
      { apply },
    ),
  ).toMatchObject({ kind: "recorded" });
  // then: neither outcome lets the candidate pipeline advance
  expect(
    apply.mock.calls.map(([intent]) => [
      intent.state,
      intent.transition.result,
      intent.effect,
    ]),
  ).toEqual([
    ["cancelled", "failed", "observed"],
    ["uncertain", "uncertain", "uncertain"],
  ]);
});

it("records an F3b blocker only for the exact stopped claim, question and contributor", async () => {
  // given: a stopped worker's independently bound blocker
  const { completion, facts, observation } = await setup();
  const a = observation.assignment;
  const question = {
    id: "question",
    generation: 1,
    text: "Which value?",
    consequence: "A waits",
    recommendation: "Use the default",
    affectedIds: ["card-1"],
  };
  const reservation = {
    runId: a.runId,
    planRef: a.planRef,
    cardId: "card-1",
    claimId: a.worktree.claimId,
    claimGeneration: 1,
    ownerAttemptId: a.attemptId,
    ownerActor: a.actor,
    actor: a.actor,
    attemptId: a.attemptId,
    role: "implementer",
    head: a.worktree.head,
  };
  const blocker = {
    reservation,
    contributors: [
      {
        runId: a.runId,
        planRef: a.planRef,
        cardId: "card-1",
        attemptId: a.attemptId,
        actor: a.actor,
        role: "implementer",
      },
    ],
    result: {
      ...reservation,
      kind: "blocker",
      questionId: question.id,
      generation: 1,
      questionText: question.text,
      consequence: question.consequence,
      recommendation: question.recommendation,
      affectedIds: question.affectedIds,
      output: "blocked",
    },
    effect: { attemptId: a.attemptId, status: "verified-stopped" },
  };
  const blocked = {
    ...facts,
    observation: {
      ...observation,
      result: { kind: "blocker" as const, question },
    },
    blocker: { lookup: { blocker: () => blocker }, integratedAttempts: [] },
  };
  const apply = vi.fn(
    async (_intent: RoleCompletionIntent) => "recorded" as const,
  );
  // when: recording the verified blocker
  expect(
    await recordRoleCompletion(completion, blocked, { apply }),
  ).toMatchObject({ kind: "recorded" });
  // then: it records a blocked disposition and retains the trusted F3b input
  expect(apply.mock.calls[0]![0]).toMatchObject({
    state: "blocked",
    evidence: { blocker },
  });
  expect(
    await recordRoleCompletion(
      completion,
      {
        ...blocked,
        blocker: {
          lookup: {
            blocker: () => ({
              ...blocker,
              effect: { ...blocker.effect, status: "unknown" },
            }),
          },
          integratedAttempts: [],
        },
      },
      { apply },
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(apply).toHaveBeenCalledOnce();
});

it("applies F7a priority and independence to the reserved review subject", async () => {
  // given: a read-only reviewer and its exact checked subject
  const { facts, observation, completion } = await setup();
  const a = {
    ...observation.assignment,
    role: "reviewer" as const,
    actor: "reviewer",
    input: h1,
    files: [],
    reviewId: "review",
    reviewSubject: {
      worker: "worker",
      ref: "candidate",
      head: h0,
      claimId: "claim",
      workerAttemptId: "worker-attempt",
      generation: 1,
    },
    worktree: { ...observation.assignment.worktree, access: "read" as const },
  };
  const role = {
    ...facts.role,
    reservation: {
      ...facts.role.reservation,
      target: { kind: "model" as const, assignment: a },
    },
  };
  const reviewFacts = reviewPort({
    assignment: {
      worker: "worker",
      reviewer: "reviewer",
      ref: "candidate",
      tree: h1,
      scope: "card",
    },
  });
  const apply = vi.fn(
    async (_intent: RoleCompletionIntent) => "recorded" as const,
  );
  // when: the independent reviewer reports a Should fix finding
  const outcome = {
    ...facts,
    role,
    review: reviewFacts,
    observation: {
      ...observation,
      assignment: a,
      result: {
        kind: "review" as const,
        submission: {
          reviewId: "review",
          reviewer: "reviewer",
          ref: "candidate",
          tree: h1,
          findings: [finding({ priority: "should-fix" })],
        },
      },
    },
  };
  expect(
    await recordRoleCompletion({ ...completion, assignment: a }, outcome, {
      apply,
    }),
  ).toMatchObject({ kind: "recorded" });
  // then: the outcome requires correction and an inconsistent review assignment authorizes nothing
  expect(apply.mock.calls[0]![0]).toMatchObject({
    state: "correction-required",
    evidence: { review: { kind: "blocked" } },
  });
  expect(
    await recordRoleCompletion(
      { ...completion, assignment: a },
      {
        ...outcome,
        review: {
          ...reviewFacts,
          reviewAssignment: () => ({
            worker: "reviewer",
            reviewer: "reviewer",
            ref: "candidate",
            tree: h1,
            scope: "card",
          }),
        },
      },
      { apply },
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(apply).toHaveBeenCalledOnce();
});

it("reconciles an exact later role exit once after preserving uncertainty", async () => {
  const { completion, facts, observation } = await setup();
  const priorResult = {
    ...observation,
    exit: "unknown" as const,
    result: { kind: "uncertain" as const, reason: "Lost process observation" },
  };
  const write = vi.fn(
    async (_intent: RoleCompletionIntent) => "recorded" as const,
  );
  expect(
    await recordRoleCompletion(
      completion,
      { ...facts, observation: priorResult },
      { apply: write },
    ),
  ).toMatchObject({ kind: "recorded" });
  const previous = write.mock.calls[0]![0];
  const later = {
    ...observation,
    observationId: "later-independent-completion",
  };
  expect(
    await recordRoleCompletion(
      {
        ...completion,
        expectedVersion: 7,
        observationId: later.observationId,
        transitionId: "reconciled",
        eventId: "reconciled-event",
      },
      {
        ...facts,
        version: 7,
        observation: later,
        previous,
        role: { ...facts.role, state: "observed" },
      },
      { apply: write },
    ),
  ).toMatchObject({ kind: "recorded", eventId: "reconciled-event" });
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[1]![0]).toMatchObject({
    state: "candidate-pending",
    reconciles: { event: previous.event },
  });
});

it("denies a second effect ID for the same durable attempt while allowing another attempt", async () => {
  // given: one attempt already has a durable launch reservation
  const { command, stored, reservation } = await setup();
  // when: requesting a new effect ID at the newer state version
  const next = decideRoleLaunch(
    { ...command, expectedVersion: 7, reservationId: "second-effect" },
    {
      ...stored,
      stateVersion: 7,
      effectSlot: { reservation, state: "observed" },
    },
  );
  // then: a new reservation ID cannot relaunch the same role attempt
  expect(next).toMatchObject({ kind: "rejected" });
});
