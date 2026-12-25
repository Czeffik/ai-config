import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import {
  recordDelivery,
  type DeliveryIntent,
} from "../../../src/domain/coordination/delivery.js";
import {
  recordEffect,
  type EffectIntent,
} from "../../../src/domain/coordination/effects.js";
import {
  decideRoleLaunch,
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import {
  reserveAuthorized,
  type DeliveryReservationIntent,
} from "../../../src/domain/delivery/authorization.js";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import {
  authorizeRecordedPlan,
  type PlanAuthorizationIntent,
} from "../../../src/domain/plans/transition.js";
import {
  fixture,
  h0,
  h1,
  readyStep,
  scheduling,
} from "../delivery/fixtures.js";

type EffectState = NonNullable<Parameters<typeof recordEffect>[1]>;

function approvedRun(runId: string) {
  const template = fixture();
  const active = template.state.history[0]!;
  const common = {
    operator: template.operator,
    digest: template.digest,
    at: "2026-01-01T00:00:00Z",
  };
  const saved = savePlan({
    ...common,
    state: { ...template.state, runId, history: [], revision: 0 },
    profile: {
      ...active.profile,
      target: { ...active.profile.target, branch: `task-${runId}` },
    },
    plan: active.plan,
  });
  if (saved.kind !== "saved") throw Error("expected saved plan");
  const planRef = saved.state.history[0]!.ref;
  const reviewed = reviewPlan({
    ...common,
    state: saved.state,
    planRef,
    author: active.plan.author,
    reviewer: "plan reviewer",
    findings: [],
    reviewReceiptId: `review-${runId}`,
  });
  if (reviewed.kind !== "reviewed") throw Error("expected reviewed plan");
  const approved = approvePlan({
    ...common,
    state: reviewed.state,
    planRef,
    approvalProofId: `approval-${runId}`,
  });
  if (approved.kind !== "approved") throw Error("expected approved plan");
  return { ...template, state: approved.state, planRef };
}

async function reserveRun(runId: string) {
  const command = approvedRun(runId);
  let approval: DeliveryReservationIntent | undefined;
  const store = {
    schedule: () => scheduling(),
    activeEffects: () => [],
    step: readyStep(),
    async apply(intent: DeliveryReservationIntent) {
      if (
        approval ||
        !isDeepStrictEqual(intent.state, command.state) ||
        !isDeepStrictEqual(intent.authority, command.authority) ||
        intent.expectedVersion !== command.expectedVersion
      )
        return { kind: "conflict" as const };
      approval = intent;
      return { kind: "recorded" as const };
    },
  };
  expect((await reserveAuthorized(command, store)).kind).toBe("reserved");
  expect((await reserveAuthorized(command, store)).kind).toBe("rejected");
  if (!approval) throw Error("missing durable approval");
  const owner = {
    runId,
    planRef: command.planRef,
    repository: command.state.repository,
  };
  const active = command.state.history[0]!;
  const worktree = {
    ...owner,
    id: `view-${runId}`,
    claimId: `claim-${runId}`,
    generation: 1,
    attemptId: command.attemptId,
    path: `/workers/${runId}`,
    ref: `refs/heads/codex/${runId}`,
    head: h0,
    access: "write" as const,
  };
  const assignment = {
    ...owner,
    id: `assignment-${runId}`,
    attemptId: command.attemptId,
    generation: worktree.generation,
    role: "implementer" as const,
    scope: { kind: "card" as const, cardId: command.cardId },
    actor: `worker-${runId}`,
    sessionId: `session-${runId}`,
    profileId: active.profile.id,
    requested: active.profile.roles.implementer,
    worktree,
    files: ["src/**"],
    input: h0,
    reviewId: null,
    toolPolicy: "restricted-v1" as const,
  };
  const launch = {
    assignment,
    expectedVersion: 4,
    reservationId: `launch-${runId}`,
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
  const facts = {
    assignment,
    registered: worktree,
    stateVersion: launch.expectedVersion,
    effectSlot: null,
    approval: { kind: "delivery" as const, intent: approval },
    approvalProofId: active.approval!.proofId,
    planReviewId: active.review!.receiptId,
  };
  return { command, owner, launch, facts };
}

it("isolates two runs while replacement owners, interrupted writes and lost event hints leave durable effects intact", async () => {
  // given: two human-approved plans in one repository, using the same logical attempt ID
  const [a, b] = await Promise.all([reserveRun("A"), reserveRun("B")]);
  expect(a.owner.repository).toBe(b.owner.repository);
  expect(a.owner.planRef).not.toBe(b.owner.planRef);
  expect(a.launch.assignment.attemptId).toBe(b.launch.assignment.attemptId);
  const aEffect = decideRoleLaunch(a.launch, a.facts);
  const bEffect = decideRoleLaunch(b.launch, b.facts);
  if (aEffect.kind !== "eligible" || bEffect.kind !== "eligible")
    throw Error("expected exact launch reservations");
  expect(aEffect.effectKey).toEqual(["A", "model", "attempt"]);
  expect(bEffect.effectKey).toEqual(["B", "model", "attempt"]);
  expect(aEffect.reservation.target.assignment.worktree.path).not.toBe(
    bEffect.reservation.target.assignment.worktree.path,
  );
  expect(
    decideRoleLaunch(b.launch, { ...b.facts, registered: a.facts.registered })
      .kind,
  ).toBe("rejected");
  expect(
    decideRoleLaunch(b.launch, { ...b.facts, approval: a.facts.approval }).kind,
  ).toBe("rejected");
  expect(
    decideRoleLaunch(b.launch, {
      ...b.facts,
      registered: { ...b.facts.registered, claimId: "other" },
    }).kind,
  ).toBe("rejected");

  // when: A starts and its owner disappears, B still starts independently
  const effects = new Map<string, EffectState>();
  for (const { reservation } of [aEffect, bEffect]) {
    const { owner } = reservation;
    effects.set(owner.runId, {
      version: 5,
      reservation,
      state: "reserved",
      slot: { reservation, state: "reserved" },
      authority: {
        owner,
        reservationId: reservation.id,
        executor: `supervisor-${owner.runId}`,
        leaseId: "first",
        until: 20,
      },
    });
  }
  const journal: string[] = [];
  const effectPort = {
    async apply(intent: EffectIntent) {
      const expected = intent.expected;
      const runId = expected.reservation.owner.runId;
      if (!isDeepStrictEqual(effects.get(runId), expected))
        return "conflict" as const;
      effects.set(runId, {
        ...expected,
        version: expected.version + 1,
        state: intent.next,
        slot: { reservation: expected.reservation, state: intent.next },
      });
      journal.push(`${runId}:${intent.disposition}`);
      return "recorded" as const;
    },
  };
  const start = (snapshot: EffectState, now: number) => ({
    kind: "start" as const,
    expectedVersion: snapshot.version,
    reservation: snapshot.reservation,
    authority: snapshot.authority!,
    now,
    observation: null,
  });
  const aReserved = effects.get("A")!;
  expect(
    await recordEffect(start(aReserved, 10), aReserved, effectPort),
  ).toMatchObject({ kind: "started" });
  expect(
    await recordEffect(start(aReserved, 10), aReserved, effectPort),
  ).toMatchObject({ kind: "rejected", reason: "state-conflict" });
  const bReserved = effects.get("B")!;
  expect(
    await recordEffect(start(bReserved, 10), bReserved, effectPort),
  ).toMatchObject({ kind: "started" });
  expect(journal).toEqual(["A:start", "B:start"]);

  // given: explicit resume, with a replacement epoch from the independent authority boundary
  const aLost = effects.get("A")!;
  const aCurrent = {
    ...aLost,
    authority: {
      ...aLost.authority!,
      executor: "replacement-A",
      leaseId: "second",
      until: 40,
    },
  };
  const resumeAuthority = { actor: a.command.operator, proofId: "resume-A" };
  const ownership = {
    async verify(intent: PlanAuthorizationIntent) {
      return {
        kind:
          isDeepStrictEqual(intent.state, a.command.state) &&
          intent.head === h0 &&
          intent.approvalProofId === a.facts.approvalProofId &&
          intent.reviewReceiptId === a.facts.planReviewId &&
          intent.expectedStateVersion === aCurrent.version &&
          isDeepStrictEqual(intent.authority, resumeAuthority)
            ? ("verified" as const)
            : ("conflict" as const),
      };
    },
  };
  const resume = {
    command: {
      state: a.command.state,
      digest: a.command.digest,
      planRef: a.command.planRef,
      operator: a.command.operator,
      repository: a.owner.repository,
      head: h0,
    },
    expectedStateVersion: aCurrent.version,
    authority: resumeAuthority,
  };
  expect(
    (
      await authorizeRecordedPlan(
        { ...resume, authority: a.command.authority },
        ownership,
      )
    ).kind,
  ).toBe("rejected");
  expect((await authorizeRecordedPlan(resume, ownership)).kind).toBe(
    "authorized",
  );
  effects.set("A", aCurrent);
  // then: former authority fails; replacement authority can examine the existing slot but cannot relaunch it
  expect(
    await recordEffect(start(aLost, 21), aCurrent, effectPort),
  ).toMatchObject({ kind: "rejected", reason: "authority-unverified" });
  expect(
    await recordEffect(start(aCurrent, 21), aCurrent, effectPort),
  ).toMatchObject({ kind: "paused", reason: "effect-uncertain" });
  expect(
    decideRoleLaunch(a.launch, { ...a.facts, effectSlot: aCurrent.slot }).kind,
  ).toBe("rejected");

  const completed = new Map<string, RoleCompletionIntent>();
  const wakeups: string[] = [];
  const droppedWakeups: string[] = [];
  const notifyWhenConnected = (eventId: string, connected: boolean) => {
    (connected ? wakeups : droppedWakeups).push(eventId);
  };
  let interrupt = true;
  const rolePort = {
    async apply(intent: RoleCompletionIntent) {
      const key = intent.event.runId;
      const current = effects.get(key);
      if (
        completed.has(key) ||
        !current ||
        current.version !== intent.transition.expectedStateVersion ||
        !isDeepStrictEqual(current.slot, intent.expected)
      )
        return "conflict" as const;
      if (interrupt) {
        interrupt = false;
        throw Error("interrupted atomic write");
      }
      // A single ledger entry supplies disposition, attempt evidence and the outbox event.
      completed.set(key, intent);
      effects.set(key, {
        ...current,
        version: current.version + 1,
        state: intent.effect,
        slot: { reservation: current.reservation, state: intent.effect },
      });
      journal.push(`${key}:completed`);
      notifyWhenConnected(intent.event.id, false);
      return "recorded" as const;
    },
  };
  const complete = (
    run: typeof a,
    observed: { model: string | null; effort: string | null },
  ) => {
    const effect = effects.get(run.owner.runId)!;
    const { assignment } = run.launch;
    const previous = completed.get(run.owner.runId) ?? null;
    const { reservation, state } = effect;
    if (
      reservation.target.kind !== "model" ||
      (state !== "executing" && state !== "observed" && state !== "uncertain")
    )
      throw Error("expected a launched model");
    const role = {
      reservation: { ...reservation, target: reservation.target },
      state,
    };
    const observation = {
      assignment,
      reservationId: effect.reservation.id,
      observationId: `exit-${run.owner.runId}`,
      exit: "stopped" as const,
      observed,
      result: {
        kind: "candidate" as const,
        tree: h1,
        changedPaths: ["src/feature.ts"],
      },
    };
    return recordRoleCompletion(
      {
        assignment,
        expectedVersion:
          previous?.transition.expectedStateVersion ?? effect.version,
        reservationId: effect.reservation.id,
        transitionId: `transition-${run.owner.runId}`,
        eventId: `event-${run.owner.runId}`,
        observationId: observation.observationId,
      },
      { version: effect.version, role, observation, previous },
      rolePort,
    );
  };

  // when: B returns first and the atomic outcome write is interrupted
  await expect(complete(b, b.launch.assignment.requested)).rejects.toThrow(
    "interrupted atomic write",
  );
  expect(completed.size).toBe(0);
  expect(journal).toEqual(["A:start", "B:start"]);
  // then: resubmitting the observed exit writes B once and does not launch a new model
  expect(await complete(b, b.launch.assignment.requested)).toEqual({
    kind: "recorded",
    eventId: "event-B",
  });
  expect(await complete(b, b.launch.assignment.requested)).toEqual({
    kind: "duplicate",
    eventId: "event-B",
  });

  // and: explicit recovery classifies only the independently observed A effect
  const observation = {
    id: "inspection-A",
    owner: a.owner,
    reservationId: aCurrent.reservation.id,
    target: aCurrent.reservation.target,
    status: "observed" as const,
    result: {
      kind: "model-started" as const,
      assignment: a.launch.assignment,
      sessionId: a.launch.assignment.sessionId,
    },
  };
  const recovery = {
    kind: "recover" as const,
    expectedVersion: aCurrent.version,
    reservation: aCurrent.reservation,
    observation,
  };
  effects.set("A", { ...aCurrent, observation });
  expect(
    await recordEffect(recovery, effects.get("A")!, effectPort),
  ).toMatchObject({ kind: "reconciled", disposition: "recover" });
  expect(await complete(a, { model: null, effort: null })).toEqual({
    kind: "recorded",
    eventId: "event-A",
  });
  expect(completed.get("A")?.evidence.observation.observed).toEqual({
    model: null,
    effort: null,
  });
  expect(completed.get("B")?.evidence.observation.observed).toMatchObject({
    model: b.launch.assignment.requested.model,
    effort: b.launch.assignment.requested.effort,
  });
  expect(journal).toEqual([
    "A:start",
    "B:start",
    "B:completed",
    "A:recover",
    "A:completed",
  ]);

  // given: event signals are dropped, so a restarted subscriber reads the committed outbox
  const deliveries = new Map<string, DeliveryIntent["next"]>();
  expect(wakeups).toEqual([]);
  expect(droppedWakeups).toEqual(["event-B", "event-A"]);
  const outbox = [...completed.values()];
  expect(outbox.map(({ event }) => event.id)).toEqual(["event-B", "event-A"]);
  const deliver = (
    stored: RoleCompletionIntent,
    command: Parameters<typeof recordDelivery>[0],
  ) => {
    const key = `${stored.event.id}:${command.consumer}`;
    return recordDelivery(
      command,
      {
        event: stored.event,
        result: stored.state,
        enabled: true,
        row: deliveries.get(key) ?? null,
        usage: null,
      },
      {
        async apply(intent: DeliveryIntent) {
          if (!isDeepStrictEqual(deliveries.get(key) ?? null, intent.expected))
            return "conflict";
          deliveries.set(key, intent.next);
          return "recorded";
        },
      },
    );
  };
  const [bEntry, aEntry] = outbox;
  if (!bEntry || !aEntry) throw Error("expected both durable events");
  const usage = {
    kind: "claim" as const,
    consumer: "usage" as const,
    eventId: bEntry.event.id,
    worker: "usage-old",
    leaseId: "lease-1",
    now: 10,
    until: 20,
  };
  expect((await deliver(bEntry, usage)).kind).toBe("recorded");
  // when: a slow usage subscriber holds a lease, candidate work for both runs still advances
  for (const entry of outbox) {
    const candidate = {
      ...usage,
      consumer: "candidate" as const,
      eventId: entry.event.id,
      worker: "candidate",
    };
    expect((await deliver(entry, candidate)).kind).toBe("recorded");
    expect(
      (
        await deliver(entry, {
          ...candidate,
          kind: "finish",
          generation: 1,
          now: 11,
          outcome: "acknowledged",
        })
      ).kind,
    ).toBe("recorded");
    expect((await deliver(entry, candidate)).kind).toBe("duplicate");
  }
  // then: expiry permits a replacement read, but the stale subscriber cannot acknowledge it
  expect(
    (
      await deliver(bEntry, {
        ...usage,
        worker: "usage-new",
        leaseId: "lease-2",
        now: 20,
        until: 30,
      })
    ).kind,
  ).toBe("recorded");
  expect(
    await deliver(bEntry, {
      ...usage,
      kind: "finish",
      generation: 1,
      now: 21,
      outcome: "acknowledged",
    }),
  ).toEqual({ kind: "rejected", reason: "stale-lease" });
  expect(deliveries.get("event-B:usage")).toMatchObject({
    worker: "usage-new",
    generation: 2,
    status: "leased",
  });
  expect(deliveries.get("event-A:usage")).toBeUndefined();
});
