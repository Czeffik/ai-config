import { expect, it } from "vitest";
import type { JvmSyncCheckDispatchObservation } from "../../../src/domain/conflicts/jvm-check-dispatch.js";
import {
  mergedCheck,
  pausedRetryCheck,
  reservedCheck,
} from "./jvm-check-dispatch-fixture.js";

it("starts and dispatches the same reserved attempt in two guarded writes", async () => {
  // given: sync reservation is durable and approval is observed after reservation
  const f = reservedCheck();

  // when: the current foreground starts the exact reserved JVM checker
  const starts = await Promise.all([f.record(f.start), f.record(f.start)]);

  // then: START holds the run at its new generation and leaves dispatch pending
  expect(starts).toEqual([
    {
      kind: "started",
      attemptId: f.start.attempt.id,
      generation: f.dispatch.generation,
    },
    { kind: "rejected", reason: "sync-state-conflict" },
  ]);
  expect(f.read()).toMatchObject({
    facts: { stateVersion: f.dispatch.generation },
    dispatch: { supervisor: f.start.supervisor, state: "pending" },
    holds: {
      checker: {
        attemptId: f.start.attempt.id,
        generation: f.dispatch.generation,
        state: "executing",
      },
    },
  });
  expect(
    f.apply.mock.calls[0]?.[1].expected.verifiedApproval.stateVersion,
  ).toBe(f.start.expectedVersion);

  // when: two dispatchers contend for the same started generation
  const outcomes = await Promise.all([
    f.record(f.dispatch),
    f.record(f.dispatch),
  ]);

  // then: one transition grants dispatch and a later replay cannot grant it again
  expect(outcomes.map(({ kind }) => kind).sort()).toEqual([
    "authorized",
    "rejected",
  ]);
  expect(f.read().dispatch?.state).toBe("authorized");
  expect(f.writes).toEqual(["start", "dispatch"]);
  expect(f.apply).toHaveBeenCalledTimes(4);
  expect(
    f.apply.mock.calls[2]?.[1].expected.verifiedApproval.stateVersion,
  ).toBe(f.dispatch.expectedVersion);
  expect(Object.isFrozen(f.apply.mock.calls[2]?.[1].expected)).toBe(true);
  expect(await f.record(f.dispatch)).toMatchObject({ kind: "rejected" });
  expect(f.writes).toEqual(["start", "dispatch"]);
});

it.each([
  ["start", "before-write"],
  ["start", "after-write"],
  ["dispatch", "before-write"],
  ["dispatch", "after-write"],
] as const)(
  "holds the original attempt if the %s result is unknown %s",
  async (kind, mode) => {
    // given: the same reserved checker reaches this transition
    const f = reservedCheck();
    if (kind === "dispatch")
      expect(await f.record(f.start)).toMatchObject({ kind: "started" });
    const writes = mode === "after-write" ? [...f.writes, kind] : [...f.writes];
    f.loseResult(mode);

    // when: the guarded writer cannot establish the exact result
    const result = await f.record(f[kind]);

    // then: it returns a hold and cannot try that transition or another one
    expect(result).toMatchObject({
      kind: "paused",
      reason: "sync-check-effect-uncertain",
      attemptId: f.start.attempt.id,
    });
    expect(f.read()).toMatchObject({
      dispatch: { state: "uncertain" },
      holds: { checker: { attemptId: f.start.attempt.id, state: "uncertain" } },
    });
    const calls = f.apply.mock.calls.length;
    const refreshed = {
      ...f[kind],
      expectedVersion: f.read().facts.stateVersion,
    };
    expect(await f.record(refreshed)).toMatchObject({ kind: "paused" });
    expect((await f.record(f.dispatch)).kind).not.toBe("authorized");
    expect(f.apply).toHaveBeenCalledTimes(calls);
    expect(f.writes).toEqual(writes);
  },
);

const changedObservation = {
  "another owner": (o) => ({ ...o, owner: { ...o.owner, planRef: "other" } }),
  "another foreground": (o) => ({
    ...o,
    supervisor: { ...o.supervisor, token: "other" },
  }),
  "another dispatch supervisor": (o) => ({
    ...o,
    dispatch: {
      ...o.dispatch!,
      supervisor: { ...o.supervisor, token: "other" },
    },
  }),
  "another lease": (o) => ({
    ...o,
    authority: { ...o.authority!, leaseId: "other" },
  }),
  "an expired lease": (o) => ({ ...o, now: o.authority!.leaseUntil }),
  "missing authority": (o) => ({ ...o, authority: null }),
  "an accepted run": (o) => ({ ...o, phase: "accepted" }),
  "a run still in planning": (o) => ({ ...o, phase: "planning" }),
  "a missing slot": (o) => ({ ...o, dispatch: null }),
  "a moved task ref": (o) => ({
    ...o,
    facts: { ...o.facts, taskHead: "1".repeat(40) },
  }),
  "a moved main ref": (o) => ({
    ...o,
    facts: { ...o.facts, mainTip: "1".repeat(40) },
  }),
  "a changed pin": (o) => ({
    ...o,
    facts: {
      ...o.facts,
      targetPin: { ...o.facts.targetPin!, id: "renewed-pin" },
    },
  }),
  "a substituted binding": (o) => ({
    ...o,
    binding: { ...o.binding!, previewId: "another-preview" },
  }),
  "another live role": (o) => ({
    ...o,
    holds: { ...o.holds, role: "running" },
  }),
  "an unsettled writer": (o) => ({
    ...o,
    holds: {
      ...o.holds,
      ref: {
        state: "executing",
        id: "writer",
        repository: o.owner.repository,
        parent: o.facts.taskHead,
        ref: o.facts.taskRef,
      },
    },
  }),
  "missing checkout custody": (o) => ({
    ...o,
    checkout: {
      ...o.checkout!,
      custody: { ...o.checkout!.custody, ref: null },
    },
  }),
  "a dirty task checkout": (o) => ({
    ...o,
    checkout: {
      ...o.checkout!,
      observed: { ...o.checkout!.observed, clean: false },
    },
  }),
  "a changed observed attempt": (o) => ({
    ...o,
    facts: {
      ...o.facts,
      checkSlot: { ...o.facts.checkSlot!, id: "another-attempt" },
    },
  }),
} satisfies Record<
  string,
  (o: JvmSyncCheckDispatchObservation) => JvmSyncCheckDispatchObservation
>;

it.each(Object.entries(changedObservation))(
  "refuses both writes for %s",
  async (_name, change) => {
    // given: a genuine reservation or start under the current version
    for (const kind of ["start", "dispatch"] as const) {
      const f = reservedCheck();
      if (kind === "dispatch")
        expect(await f.record(f.start)).toMatchObject({ kind: "started" });
      f.apply.mockClear();
      f.replace(change(f.read()));
      const before = f.read();

      // when: the current foreground requests the next transition
      const result = await f.record(f[kind]);

      // then: it refuses before a write even when the command is still unchanged
      expect(result).toMatchObject({ kind: "rejected" });
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.read()).toBe(before);
    }
  },
);

it.each(["start", "dispatch"] as const)(
  "revalidates approval, the gate, and fresh build evidence before %s",
  async (kind) => {
    // given: a stage gate contains the exact held attempt under one approval
    const f = reservedCheck();
    if (kind === "dispatch")
      expect(await f.record(f.start)).toMatchObject({ kind: "started" });
    f.apply.mockClear();
    const command = f[kind];

    // when: approval, live build evidence or the held stage gate no longer agrees
    f.source.readCurrentApproval.mockReturnValueOnce(null);
    expect(await f.record(command)).toMatchObject({ kind: "rejected" });
    f.fixture.readApprovalAt(command.expectedVersion - 1);
    expect(await f.record(command)).toMatchObject({ kind: "rejected" });
    f.fixture.readApprovalAt(command.expectedVersion);
    f.fixture.readBuild(null);
    expect(await f.record(command)).toMatchObject({ kind: "rejected" });
    f.fixture.readBuild({
      ...f.preBuild,
      source: { ...f.preBuild.source, revisionCount: 23 },
    });
    expect(await f.record(command)).toMatchObject({ kind: "rejected" });
    f.fixture.readBuild(f.preBuild);
    f.replaceGate({ ...f.stageCheckGate, pending: [] });
    expect(await f.record(command)).toMatchObject({ kind: "rejected" });
    f.replaceGate({
      ...f.stageCheckGate,
      failures: [
        {
          recipeId: command.attempt.recipe.recipeId,
          attemptId: "old-check",
          receiptId: "old-failure",
          recordedVersion: command.expectedVersion,
        },
      ],
    });
    expect(await f.record(command)).toMatchObject({ kind: "rejected" });

    // then: none of the stale or missing observations reaches the writer
    expect(f.apply).not.toHaveBeenCalled();
  },
);

it("rejects dispatch before START and with a substituted start generation", async () => {
  // given: the dispatch command cannot stand in for the durable start row or hold
  const f = reservedCheck();
  expect(
    await f.record({ ...f.dispatch, expectedVersion: f.start.expectedVersion }),
  ).toMatchObject({ kind: "rejected" });
  expect(f.apply).not.toHaveBeenCalled();
  expect(await f.record(f.start)).toMatchObject({ kind: "started" });
  f.apply.mockClear();
  const current = f.read();

  // when: either observed generation or the command generation changes
  f.replace({ ...current, startedVersion: f.dispatch.generation - 1 });
  expect(await f.record(f.dispatch)).toMatchObject({ kind: "rejected" });
  f.replace(current);
  expect(
    await f.record({ ...f.dispatch, generation: f.dispatch.generation - 1 }),
  ).toMatchObject({ kind: "rejected" });
  f.replace({ ...current, holds: { ...current.holds, checker: null } });
  expect(await f.record(f.dispatch)).toMatchObject({ kind: "rejected" });

  // then: no failed attempt can acquire a dispatch write
  expect(f.apply).not.toHaveBeenCalled();
});

it.each(["start", "dispatch"] as const)(
  "rejects a CAS when live build evidence changes after the %s decision",
  async (kind) => {
    // given: the read-side decision can see the exact held and approved basis
    const f = reservedCheck();
    if (kind === "dispatch")
      expect(await f.record(f.start)).toMatchObject({ kind: "started" });
    f.apply.mockClear();
    const before = f.read();
    f.beforeWrite(() => f.fixture.readBuild(null));

    // when: withdrawal of the trusted Git observation races the guarded write
    const result = await f.record(f[kind]);

    // then: it recomputes from current facts and refuses without changing state
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "sync-state-conflict",
    });
    expect(f.apply).toHaveBeenCalledTimes(1);
    expect(f.read()).toBe(before);
  },
);

it("binds a post-sync dispatch to the recovered merge and ordered parents", async () => {
  // given: a genuine post-sync reservation on an independently recovered merge
  const f = await mergedCheck();
  expect(f.start.attempt.subject).toMatchObject({
    phase: "post-sync",
    sourceId: f.build.syncHead!.id,
    binding: { taskHead: f.observedSync.commit },
  });
  expect(await f.record(f.start)).toMatchObject({ kind: "started" });
  f.apply.mockClear();

  // when: the independent Git read reverses the commit's parents
  f.fixture.readBuild({
    ...f.build,
    observedParents: [f.observedSync.parents[1], f.observedSync.parents[0]],
  });

  // then: it cannot authorize dispatch until the exact merge is verified again
  expect(await f.record(f.dispatch)).toMatchObject({ kind: "rejected" });
  expect(f.apply).not.toHaveBeenCalled();
  f.fixture.readBuild(f.build);
  expect(await f.record(f.dispatch)).toMatchObject({ kind: "authorized" });
  expect(f.writes).toEqual(["start", "dispatch"]);
});

it("uses approval at the current run version while dispatch keeps the START ordinal", async () => {
  // given: another run write happens after START without changing the checker hold
  const f = reservedCheck();
  expect(await f.record(f.start)).toMatchObject({ kind: "started" });
  f.apply.mockClear();
  const current = f.read();
  const version = current.facts.stateVersion + 1;
  f.replace({ ...current, facts: { ...current.facts, stateVersion: version } });
  const dispatch = { ...f.dispatch, expectedVersion: version };

  // when: authorization is observed only at the old version
  expect(await f.record(dispatch)).toMatchObject({ kind: "rejected" });

  // then: fresh approval permits only the same durable START ordinal
  expect(f.apply).not.toHaveBeenCalled();
  f.fixture.readApprovalAt(version);
  expect(await f.record(dispatch)).toEqual({
    kind: "authorized",
    attemptId: dispatch.attempt.id,
    generation: f.dispatch.generation,
  });
  expect(f.read().facts.stateVersion).toBe(version);
  expect(f.read().startedVersion).toBe(f.dispatch.generation);
});

it("compares the exact checkout identity again even when a new checkout is valid", async () => {
  // given: the checker was reserved against the current clean task checkout
  const f = reservedCheck();
  const initial = f.read();
  const checkout = initial.checkout!;
  const worktree = {
    ...checkout.worktree,
    id: "another-owned-checkout",
    path: "/owned/another-checkout",
  };
  const registration = {
    worktree,
    gitCommonDirectory: checkout.gitCommonDirectory,
    state: "linked" as const,
  };
  f.beforeWrite(() =>
    f.replace({
      ...initial,
      checkout: {
        ...checkout,
        worktree,
        custody: { path: registration, ref: registration },
      },
    }),
  );

  // when: custody changes to an also valid clean checkout at the write guard
  const result = await f.record(f.start);

  // then: the CAS fails because it must match the captured checkout, slot and version
  expect(result).toMatchObject({
    kind: "rejected",
    reason: "sync-state-conflict",
  });
  expect(f.apply).toHaveBeenCalledTimes(1);
  expect(f.writes).toEqual([]);
});

it.each(["start", "dispatch"] as const)(
  "does not %s a held check when the run is paused without an owner retry",
  async (kind) => {
    // given: an exact reserved or started check with a live approval
    const f = reservedCheck();
    if (kind === "dispatch")
      expect(await f.record(f.start)).toMatchObject({ kind: "started" });
    f.apply.mockClear();
    const paused = { ...f.read(), phase: "paused" as const };
    f.replace(paused);
    const writes = [...f.writes];

    // when: the foreground requests the next transition
    const result = await f.record(f[kind]);

    // then: a pending slot cannot bypass the owner pause
    expect(result).toMatchObject({ kind: "rejected" });
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.read()).toBe(paused);
    expect(f.writes).toEqual(writes);
  },
);

it("starts and dispatches the exact owner-authorized retry while the run is paused", async () => {
  // given: an owner authorized one retry after a genuine failure paused the stage
  const f = await pausedRetryCheck();
  const retry = f.stageCheckGate.retry!;
  expect(f.start.attempt.retryId).toBe(retry.id);
  expect(f.start.attempt.id).toBe(retry.attemptId);

  // when: both transitions re-read the same owner decision and held attempt
  expect(await f.record(f.start)).toMatchObject({ kind: "started" });
  expect(await f.record(f.dispatch)).toMatchObject({ kind: "authorized" });

  // then: only that retry advances and the pause stays in place for settlement
  expect(f.writes).toEqual(["start", "dispatch"]);
  expect(f.read().phase).toBe("paused");
  expect(f.apply.mock.calls[1]?.[1].expected.stageCheckGate.retry).toEqual(
    retry,
  );
});

it.each(["start", "dispatch"] as const)(
  "does not %s a paused retry with substituted owner authorization or scope",
  async (kind) => {
    // given: one exact retry is durable and no broader owner approval was granted
    const f = await pausedRetryCheck();
    const gate = f.stageCheckGate;
    const retry = gate.retry!;
    if (kind === "dispatch")
      expect(await f.record(f.start)).toMatchObject({ kind: "started" });
    f.apply.mockClear();
    const writes = [...f.writes];

    // when: each read supplies a different owner, missing proof, or different scope
    for (const change of [
      { actor: "other-actor" },
      { proofId: "" },
      { attemptId: "other-attempt" },
      { recipeId: "other-recipe" },
      { failureReceiptId: "other-receipt" },
    ]) {
      f.replaceGate({ ...gate, retry: { ...retry, ...change } });
      expect(await f.record(f[kind])).toMatchObject({ kind: "rejected" });
    }

    // then: no changed scope or implicit retry reaches the writer
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.writes).toEqual(writes);
  },
);
