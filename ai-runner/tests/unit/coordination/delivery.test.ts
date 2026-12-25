import { decideRoleCompletion } from "../../../src/domain/coordination/roles.js";
import { describe, expect, it, vi } from "vitest";
import {
  decideDelivery,
  recordDelivery,
  type DeliveryIntent,
} from "../../../src/domain/coordination/delivery.js";

const event = {
  version: 1 as const,
  id: "event",
  runId: "run",
  planRef: "plan",
  transitionId: "transition",
  attemptId: "attempt",
  kind: "role-result" as const,
  evidenceIds: ["result"],
};
const base = {
  event,
  result: "candidate-pending" as const,
  enabled: true,
  row: null,
  usage: null,
};
const claim = {
  kind: "claim" as const,
  eventId: event.id,
  consumer: "candidate" as const,
  worker: "consumer-1",
  now: 10,
  leaseId: "lease-1",
  until: 20,
};

describe("outbox delivery", () => {
  it("uses event plus consumer identity and deduplicates replay without blocking other subscribers", async () => {
    // given: a committed candidate event and no prior consumer work
    const write = vi.fn(async (_intent: DeliveryIntent) => "recorded" as const);
    // when: one consumer claims and acknowledges the event
    const first = decideDelivery(claim, base);
    if (first.kind !== "eligible") throw Error("claim");
    expect(await recordDelivery(claim, base, { apply: write })).toMatchObject({
      kind: "recorded",
    });
    const finish = {
      kind: "finish" as const,
      eventId: event.id,
      consumer: claim.consumer,
      worker: claim.worker,
      leaseId: claim.leaseId,
      generation: 1,
      now: 15,
      outcome: "acknowledged" as const,
    };
    const ack = decideDelivery(finish, { ...base, row: first.intent.next });
    if (ack.kind !== "eligible") throw Error("ack");
    // then: acknowledgement is durable for this pair only
    expect(ack.intent.next).toMatchObject({
      eventId: "event",
      consumer: "candidate",
      status: "acknowledged",
    });
    expect(
      await recordDelivery(
        claim,
        { ...base, row: ack.intent.next },
        { apply: write },
      ),
    ).toEqual({ kind: "duplicate" });
    expect(write).toHaveBeenCalledTimes(1);
    expect(decideDelivery({ ...claim, consumer: "usage" }, base)).toMatchObject(
      { kind: "eligible" },
    );
    expect(decideDelivery(claim, { ...base, enabled: false })).toMatchObject({
      kind: "paused",
    });
  });

  it("expires the old lease before accepting another worker and keeps unknown effects paused", () => {
    // given: a leased event
    const first = decideDelivery(claim, base);
    if (first.kind !== "eligible") throw Error("claim");
    const facts = { ...base, row: first.intent.next };
    const finish = {
      kind: "finish" as const,
      eventId: event.id,
      consumer: claim.consumer,
      worker: claim.worker,
      leaseId: claim.leaseId,
      generation: 1,
      now: 20,
      outcome: "acknowledged" as const,
    };
    // when: a worker reports after its deadline or a replacement claims
    expect(decideDelivery(finish, facts)).toMatchObject({
      kind: "rejected",
      reason: "stale-lease",
    });
    expect(
      decideDelivery(
        {
          ...claim,
          worker: "consumer-2",
          leaseId: "lease-2",
          now: 20,
          until: 30,
        },
        facts,
      ),
    ).toMatchObject({
      kind: "eligible",
      intent: { next: { generation: 2, worker: "consumer-2" } },
    });
    const uncertain = decideDelivery(
      { ...finish, now: 19, outcome: "uncertain" },
      facts,
    );
    if (uncertain.kind !== "eligible") throw Error("uncertain");
    // then: another lease cannot erase effect uncertainty
    expect(
      decideDelivery(
        { ...claim, now: 20, until: 30 },
        { ...base, row: uncertain.intent.next },
      ),
    ).toMatchObject({ kind: "paused", reason: "effect-uncertain" });
  });
});

it("commits an F2a usage projection with the acknowledgement and rejects conflicting observations", async () => {
  // given: two copies of one independently observed usage receipt
  const owner = {
    runId: event.runId,
    planRef: event.planRef,
    repository: "/repo",
  };
  const assignment = {
    ...owner,
    id: "assignment",
    attemptId: event.attemptId,
    role: "implementer" as const,
    actor: "worker",
    generation: 1,
    scope: { kind: "card" as const, cardId: "card" },
    sessionId: "session",
    profileId: "profile",
    worktree: {
      ...owner,
      id: "view",
      claimId: "claim",
      generation: 1,
      attemptId: event.attemptId,
      path: "/workers/view",
      ref: "refs/heads/codex/view",
      head: "a".repeat(40),
      access: "write" as const,
    },
    requested: {
      provider: "provider",
      client: "client",
      model: "model",
      effort: "effort",
    },
    files: ["src/**"],
    input: "a".repeat(40),
    reviewId: null,
    toolPolicy: "restricted-v1" as const,
  };
  const observation = {
    identity: {
      runId: event.runId,
      approvedRef: event.planRef,
      attemptId: event.attemptId,
      assignmentId: assignment.id,
      segmentId: "segment",
      role: "implementer" as const,
      scope: "card" as const,
      scopeId: "card",
    },
    receiptId: "usage",
    epoch: "epoch",
    sequence: 1,
    mode: "incremental" as const,
    input: 10,
    output: 4,
    cachedInput: 0,
    reasoning: 1,
    context: 12,
    chargeUsd: "3",
  };
  const start = decideDelivery({ ...claim, consumer: "usage" }, base);
  if (start.kind !== "eligible") throw Error("claim");
  const reservation = {
    id: "launch",
    expectedVersion: 0,
    owner,
    target: { kind: "model" as const, assignment },
  };
  const complete = decideRoleCompletion(
    {
      assignment,
      expectedVersion: 1,
      reservationId: "launch",
      transitionId: event.transitionId,
      eventId: event.id,
      observationId: event.evidenceIds[0]!,
    },
    {
      version: 1,
      role: { reservation, state: "executing" },
      previous: null,
      observation: {
        assignment,
        reservationId: "launch",
        observationId: event.evidenceIds[0]!,
        exit: "stopped",
        observed: { model: null, effort: null },
        result: {
          kind: "candidate",
          tree: "b".repeat(40),
          changedPaths: ["src/done"],
        },
      },
    },
  );
  if (complete.kind !== "eligible") throw Error("role result");
  const segments = [
    {
      id: "segment",
      sessionId: assignment.sessionId,
      evidenceId: "segment-observation",
      state: "observed" as const,
    },
  ];
  const input = {
    ...base,
    row: start.intent.next,
    completion: complete.intent,
    usageInventory: {
      id: "closed-inventory",
      assignment,
      phase: "closed" as const,
      segments,
      observations: [observation],
    },
    usage: { assignment, segments, observations: [observation, observation] },
  };
  const finish = {
    kind: "finish" as const,
    eventId: event.id,
    consumer: "usage" as const,
    worker: claim.worker,
    leaseId: claim.leaseId,
    generation: 1,
    now: 12,
    outcome: "acknowledged" as const,
  };
  const pending = {
    id: "known-second",
    sessionId: assignment.sessionId,
    evidenceId: "known-second-proof",
    state: "pending" as const,
  };
  const inventory = {
    id: "declared-inventory",
    assignment,
    phase: "closed" as const,
    segments: [...segments, pending],
    observations: [observation],
  };
  // The trusted declaration still contains an unfinished segment even if a caller omits it.
  expect(
    decideDelivery(finish, { ...input, usageInventory: inventory }),
  ).toMatchObject({ kind: "paused", reason: "usage-pending" });
  expect(
    decideDelivery(finish, {
      ...input,
      usageInventory: inventory,
      usage: {
        ...input.usage,
        segments: [...segments, { ...pending, state: "unavailable" }],
      },
    }),
  ).toMatchObject({ kind: "paused", reason: "usage-pending" });
  const later = {
    ...observation,
    receiptId: "later-usage",
    sequence: 2,
    chargeUsd: "7",
  };
  const completeInventory = {
    ...input.usageInventory,
    observations: [observation, later],
  };
  // A complete declared segment still requires every authoritative incremental receipt.
  expect(
    decideDelivery(finish, { ...input, usageInventory: completeInventory }),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideDelivery(finish, {
      ...input,
      usageInventory: completeInventory,
      usage: { ...input.usage, observations: [observation, later] },
    }),
  ).toMatchObject({
    kind: "eligible",
    intent: { usage: { result: { segments: [{ chargeUsd: "10" }] } } },
  });
  expect(
    decideDelivery(finish, {
      ...input,
      usageInventory: completeInventory,
      usage: {
        ...input.usage,
        observations: [observation, { ...later, chargeUsd: "8" }],
      },
    }),
  ).toMatchObject({ kind: "rejected" });
  const apply = vi.fn(async (_intent: DeliveryIntent) => "recorded" as const);
  // when: recording usage and replaying its acknowledged delivery
  const first = await recordDelivery(finish, input, { apply });
  if (first.kind !== "recorded") throw Error("ack");
  expect(
    await recordDelivery(finish, { ...input, row: first.delivery }, { apply }),
  ).toEqual({ kind: "duplicate" });
  // then: a single acknowledgement includes one normalized segment charged USD 3
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0]![0]).toMatchObject({
    next: { status: "acknowledged" },
    usage: { result: { segments: [{ chargeUsd: "3", input: 10 }] } },
  });
  // and: even internally consistent alternative assignment or session facts are rejected
  const alternate = { ...assignment, id: "other", sessionId: "other-session" };
  expect(
    decideDelivery(finish, {
      ...input,
      usage: {
        assignment: alternate,
        segments: [{ ...segments[0]!, sessionId: alternate.sessionId }],
        observations: [
          {
            ...observation,
            identity: { ...observation.identity, assignmentId: alternate.id },
          },
        ],
      },
    }),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideDelivery(finish, {
      ...input,
      usage: { assignment, segments: [], observations: [] },
    }),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideDelivery(finish, {
      ...input,
      usageInventory: {
        ...input.usageInventory,
        segments: [{ ...segments[0]!, state: "pending" }],
      },
      usage: {
        assignment,
        segments: [{ ...segments[0]!, state: "pending" }],
        observations: [],
      },
    }),
  ).toMatchObject({ kind: "paused" });
  expect(
    decideDelivery(finish, {
      ...input,
      usageInventory: {
        ...input.usageInventory,
        segments: [{ ...segments[0]!, state: "unavailable" }],
        observations: [],
      },
      usage: {
        assignment,
        segments: [{ ...segments[0]!, state: "unavailable" }],
        observations: [],
      },
    }),
  ).toMatchObject({
    kind: "eligible",
    intent: {
      usage: {
        inputs: { segments: [{ state: "unavailable" }] },
        result: { segments: [] },
      },
    },
  });
  // and: a closed declaration cannot omit even a verified unavailable segment
  const unavailable = { ...pending, state: "unavailable" as const };
  const closed = { ...inventory, segments: [...segments, unavailable] };
  expect(
    decideDelivery(finish, { ...input, usageInventory: closed }),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideDelivery(finish, {
      ...input,
      usageInventory: closed,
      usage: { ...input.usage, segments: closed.segments },
    }),
  ).toMatchObject({
    kind: "eligible",
    intent: {
      usage: {
        unavailableSegments: [unavailable.id],
        result: { segments: [{ chargeUsd: "3" }] },
      },
    },
  });
  expect(
    decideDelivery(finish, {
      ...input,
      usageInventory: { ...input.usageInventory, phase: "open" },
    }),
  ).toMatchObject({ kind: "paused", reason: "usage-pending" });
  // and: contradictions and wrong attempts cannot leave a partial acknowledgement
  for (const bad of [
    { ...observation, chargeUsd: "5" },
    {
      ...observation,
      identity: { ...observation.identity, attemptId: "other" },
    },
  ])
    expect(
      await recordDelivery(
        finish,
        {
          ...input,
          usage: { assignment, segments, observations: [observation, bad] },
        },
        { apply },
      ),
    ).toMatchObject({ kind: "rejected" });
  expect(apply).toHaveBeenCalledTimes(1);
});
