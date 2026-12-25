import { expect, it } from "vitest";
import { recordDelivery } from "../../../src/domain/coordination/delivery.js";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import { recordRoleCompletion } from "../../../src/domain/coordination/roles.js";
import { reserveStart } from "../../../src/domain/delivery/reservation.js";
import { registerClaim } from "../../../src/domain/delivery/claim.js";
import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { approvedRun, temporaryHome } from "./fixtures.js";

it("settles one role, keeps missing usage unknown, and independently replays delivery after a lost response", async () => {
  // given: an approved reservation, a linked worktree and a started isolated role
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const { f, active, owner, scope } = await approvedRun(store);
  const version = () => store.readRun(owner.runId)!.version;
  expect(await reserveStart(f, scope.reservations)).toMatchObject({
    kind: "reserved",
  });
  const worktree = {
    ...owner,
    id: "view",
    claimId: "claim",
    generation: 1,
    attemptId: f.attemptId,
    path: "/workers/one",
    ref: "refs/heads/codex/view",
    head: f.observedHead,
    access: "write" as const,
  };
  expect(scope.effects.declareWorktree(worktree)).toBe("recorded");
  expect(
    scope.effects.reserveWorktree(
      {
        kind: "materialize",
        owner,
        worktree,
        expectedVersion: version(),
        reservationId: "create",
        observed: { kind: "absent", canonicalPath: worktree.path },
        proof: null,
      },
      "/workers",
      "/fixture/repo/.git",
    ),
  ).toBe("recorded");
  async function start(id: string) {
    const authority = {
      owner,
      reservationId: id,
      executor: "executor",
      leaseId: `lease:${id}`,
      until: 10,
    };
    expect(scope.effects.authorize(authority)).toBe("recorded");
    const facts = scope.effects.facts(id)!;
    const command = {
      reservation: facts.reservation,
      expectedVersion: facts.version,
      kind: "start" as const,
      observation: null,
      authority,
      now: 1,
    };
    expect(
      await recordEffect(command, facts, scope.effects.port),
    ).toMatchObject({ kind: "started" });
    expect(
      await recordEffect(command, facts, scope.effects.port),
    ).toMatchObject({ kind: "rejected" });
  }
  await start("create");
  const create = scope.effects.facts("create")!;
  const linked = {
    id: "linked",
    reservationId: "create",
    owner,
    target: create.reservation.target,
    status: "observed" as const,
    result: { kind: "worktree-created" as const, worktree },
  };
  expect(scope.effects.observe(linked)).toBe("recorded");
  expect(
    await recordEffect(
      {
        kind: "recover",
        reservation: create.reservation,
        expectedVersion: version(),
        observation: linked,
      },
      scope.effects.facts("create"),
      scope.effects.port,
    ),
  ).toMatchObject({ kind: "reconciled" });
  expect(
    await registerClaim(
      {
        state: f.state,
        digest: f.digest,
        planRef: f.planRef,
        operator: f.operator,
        authority: f.authority,
        expectedVersion: version(),
        observedHead: f.observedHead,
        links: [],
        cardId: f.cardId,
        attemptId: f.attemptId,
        claimId: worktree.claimId,
        generation: 1,
        observedGeneration: 1,
        path: worktree.path,
        observedPath: worktree.path,
        phase: "pending",
        uncertain: false,
      },
      scope.recovery.claim,
    ),
  ).toMatchObject({ kind: "registered" });
  const assignment: ModelAssignment = {
    ...owner,
    id: "assignment",
    attemptId: f.attemptId,
    generation: 1,
    role: "implementer",
    scope: { kind: "card", cardId: f.cardId },
    actor: "worker",
    sessionId: "session",
    profileId: active.profile.id,
    requested: active.profile.roles.implementer,
    worktree,
    files: ["src/**"],
    input: worktree.head,
    reviewId: null,
    toolPolicy: "restricted-v1",
  };
  expect(scope.roles.bindAssignment(assignment)).toBe("recorded");
  expect(
    scope.roles.reserveLaunch({
      assignment,
      expectedVersion: version(),
      reservationId: "launch",
      observedHead: worktree.head,
      environment: {
        assignmentId: assignment.id,
        settings: assignment.requested,
        worktree,
        input: assignment.input,
        mode: "isolated",
        gitWrite: false,
        stateWrite: false,
        restricted: true,
      },
    }),
  ).toBe("recorded");
  await start("launch");
  const observation = {
    assignment,
    reservationId: "launch",
    observationId: "stopped",
    exit: "stopped" as const,
    observed: { model: null, effort: null },
    result: {
      kind: "candidate" as const,
      tree: "b".repeat(40),
      changedPaths: ["src/change.ts"],
    },
  };
  expect(scope.roles.observe(observation)).toBe("recorded");
  const complete = {
    assignment,
    expectedVersion: version(),
    reservationId: "launch",
    transitionId: "result",
    eventId: "role-result",
    observationId: "stopped",
  };
  const before = scope.roles.completionFacts(complete)!;
  // when: role completion is committed, delivery races expiry, and one response is lost
  expect(
    await recordRoleCompletion(complete, before, scope.roles.completionPort()),
  ).toMatchObject({ kind: "recorded" });
  expect(
    await recordRoleCompletion(complete, before, scope.roles.completionPort()),
  ).toMatchObject({ kind: "rejected" });
  expect(
    await recordRoleCompletion(
      complete,
      scope.roles.completionFacts(complete)!,
      scope.roles.completionPort(),
    ),
  ).toMatchObject({ kind: "duplicate" });
  const candidate = {
    kind: "claim" as const,
    eventId: complete.eventId,
    consumer: "candidate" as const,
    worker: "first",
    leaseId: "first",
    now: 1,
    until: 3,
  };
  const usage = { ...candidate, consumer: "usage" as const, until: 10 };
  const deliver = <C extends Parameters<typeof recordDelivery>[0]>(
    command: C,
    work?: Parameters<typeof store.outbox.port>[1],
  ) =>
    recordDelivery(
      command,
      store.outbox.facts(command)!,
      store.outbox.port(command, work),
    );
  expect(store.outbox.setEnabled("candidate", false)).toBe("recorded");
  expect(await deliver(candidate)).toMatchObject({
    kind: "paused",
    reason: "consumer-paused",
  });
  expect(await deliver(usage)).toMatchObject({ kind: "recorded" });
  expect(store.outbox.setEnabled("candidate", true)).toBe("recorded");
  expect(await deliver(candidate)).toMatchObject({ kind: "recorded" });
  const second = {
    ...candidate,
    worker: "second",
    leaseId: "second",
    now: 3,
    until: 10,
  };
  expect(await deliver(second)).toMatchObject({
    kind: "recorded",
    delivery: { generation: 2 },
  });
  const finish = {
    ...second,
    kind: "finish" as const,
    generation: 2,
    outcome: "acknowledged" as const,
    now: 4,
  };
  expect(
    await deliver({
      ...candidate,
      kind: "finish",
      generation: 1,
      outcome: "acknowledged",
      now: 4,
    }),
  ).toMatchObject({ kind: "rejected", reason: "stale-lease" });
  // and: a duplicate follow-up ID rolls back a subscriber's local effect and acknowledgement
  const work = {
    changes: [
      {
        key: "projection",
        previous: null,
        value: { tree: observation.result.tree },
      },
    ],
    followUps: [{ id: complete.eventId, payload: {} }],
  };
  expect(await deliver(finish, work)).toMatchObject({
    kind: "rejected",
    reason: "state-conflict",
  });
  expect(store.outbox.state("candidate", owner.runId, "projection")).toBeNull();
  expect(
    await deliver(finish, {
      ...work,
      followUps: [{ id: "candidate-indexed", payload: {} }],
    }),
  ).toMatchObject({ kind: "recorded" });
  // then: a new process connection observes the committed acknowledgement and separate pending usage
  using resumed = openSqliteRunner(temp.home);
  expect(
    await recordDelivery(
      second,
      resumed.outbox.facts(second)!,
      resumed.outbox.port(second),
    ),
  ).toMatchObject({ kind: "duplicate" });
  expect(resumed.outbox.pending("candidate")).toEqual([]);
  expect(resumed.outbox.pending("worktree")).toHaveLength(1);
  const bill = {
    ...usage,
    kind: "finish" as const,
    generation: 1,
    outcome: "acknowledged" as const,
    now: 2,
  };
  expect(await deliver(bill)).toMatchObject({
    kind: "paused",
    reason: "usage-pending",
  });
  expect(store.readRun(owner.runId)?.spentUsd).toBeNull();
  // and: later trusted usage attaches only to the exact completed attempt and session
  const amount = {
    identity: {
      runId: owner.runId,
      approvedRef: owner.planRef,
      attemptId: assignment.attemptId,
      assignmentId: assignment.id,
      role: assignment.role,
      scope: "card" as const,
      scopeId: f.cardId,
      segmentId: "segment",
    },
    receiptId: "trusted-usage",
    mode: "incremental" as const,
    epoch: "initial",
    sequence: 0,
    input: 20,
    cachedInput: 0,
    output: 4,
    reasoning: 0,
    context: null,
    chargeUsd: "3",
  };
  const inventory = {
    id: "closed-inventory",
    assignment,
    phase: "closed" as const,
    segments: [
      {
        id: "segment",
        sessionId: assignment.sessionId,
        evidenceId: amount.receiptId,
        state: "observed" as const,
      },
    ],
    observations: [amount],
  };
  expect(
    scope.roles.recordUsage({
      ...inventory,
      assignment: { ...assignment, sessionId: "unrelated" },
    }),
  ).toBe("conflict");
  expect(scope.roles.recordUsage(inventory)).toBe("recorded");
  expect(scope.roles.recordUsage(inventory)).toBe("recorded");
  expect(store.outbox.usage(owner.runId)).toEqual([]);
  expect(store.outbox.pending("usage")).toContainEqual(
    expect.objectContaining({ id: bill.eventId }),
  );
  expect(await deliver(bill)).toMatchObject({ kind: "recorded" });
  expect(store.outbox.usage(owner.runId)).toMatchObject([{ chargeUsd: "3" }]);
  expect(store.readRun(owner.runId)?.spentUsd).toBe("3");
});
