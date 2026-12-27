import { expect, it, vi } from "vitest";
import {
  recordEffect,
  type EffectPort,
} from "../../../src/domain/coordination/effects.js";
import { jvmSyncStart, reservedJvmSync } from "./jvm-sync-commit-fixture.js";

it("refuses START of a genuine JVM sync reservation without current approval or build facts", async () => {
  // given: a persisted sync reservation after the check and review, with both live reads lost
  const f = await reservedJvmSync();
  const apply = vi.fn<EffectPort["apply"]>(async () => "recorded");
  f.readBuild(null);
  const source = { ...f.source, readCurrentApproval: () => null, apply };
  expect(f.reservation.expectedVersion).toBe(26);
  expect(f.effectFacts().version).toBe(27);

  // when: requesting START with the matching slot and active executor
  const result = await recordEffect(f.command(), f.effectFacts(), source);

  // then: it confers no authority to write the task ref
  expect(result).toEqual({
    kind: "rejected",
    reason: "sync-commit-source-stale",
  });
  expect(apply).not.toHaveBeenCalled();
});

it("starts the reserved merge with fresh authority and a rederived commit before it exists", async () => {
  // given: the exact original merge reservation still holds the ref at a later run version
  const f = await jvmSyncStart();
  const version = f.reservedVersion + 1;
  f.updateVersion(version);

  // when: both the admission and guarded write can verify the exact merge
  const result = await f.start();

  // then: it allows one START and retains its current evidence with the original preparation
  expect(result).toEqual({
    kind: "started",
    reservationId: f.reservation.id,
    state: "executing",
    disposition: "start",
  });
  expect(f.port.apply).toHaveBeenCalledTimes(1);
  expect(f.lookup.syncCommitGit).toHaveBeenCalledTimes(2);
  expect(f.lookup.syncCommitIntent).toHaveBeenCalledTimes(2);
  expect(f.writes).toHaveLength(1);
  expect(f.reservation.target.jvmSyncCommit?.expected).toEqual(
    f.intent.expected,
  );
  expect(f.writes[0]?.verifiedApproval).toEqual({
    state: f.request.plan.state,
    stateVersion: version,
  });
  expect(f.writes[0]?.jvmSyncCommitStart).toMatchObject({
    original: f.intent,
    git: f.git,
    review: f.review,
    records: f.intent.expected.checkRecords,
    build: f.preBuild,
  });
  expect(f.writes[0]?.jvmSyncCommitStart?.slot.generation).toBe(
    f.reservedVersion,
  );
  expect(f.effectFacts().refHold?.state).toBe("executing");
});

type Fixture = Awaited<ReturnType<typeof jvmSyncStart>>;

it.each<[string, (fixture: Fixture) => void]>([
  ["missing current run", (f) => f.lookup.syncCommitRun.mockReturnValue(null)],
  [
    "a paused run",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        phase: "paused",
      }),
  ],
  [
    "an active role",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        liveRole: "running",
      }),
  ],
  [
    "a run version from another observation",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        version: f.reservedVersion - 1,
      }),
  ],
  [
    "unavailable approval",
    (f) => f.lookup.readCurrentApproval.mockReturnValue(null),
  ],
  [
    "the old approval version after an intervening transition",
    (f) => {
      const current = f.lookup.readCurrentApproval(f.owner.runId);
      f.updateVersion(f.reservedVersion + 1);
      f.lookup.readCurrentApproval.mockReturnValue(current);
    },
  ],
  ["unavailable build observations", (f) => f.readBuild(null)],
  [
    "changed parent build metadata for the same tree",
    (f) =>
      f.readBuild({
        ...f.preBuild,
        source: { ...f.preBuild.source, revisionCount: 23 },
      }),
  ],
  [
    "a missing independent stage gate",
    (f) => f.lookup.stageCheckGate.mockReturnValue(null),
  ],
  ["a missing check record", (f) => f.lookup.syncCheck.mockReturnValue(null)],
  [
    "a replaced check record",
    (f) =>
      f.lookup.syncCheck.mockReturnValue({
        ...f.intent.expected.checkRecords[0]!,
        recordedVersion: f.effectFacts().version,
      }),
  ],
  [
    "a missing passing review",
    (f) => f.lookup.syncCommitReview.mockReturnValue(null),
  ],
  [
    "changed settlement for the same review",
    (f) => {
      const changed = {
        ...f.review,
        completion: { ...f.review.completion, state: "blocked" },
      };
      f.lookup.syncCommitReview.mockReturnValue(changed);
    },
  ],
  [
    "a missing original intent",
    (f) => f.lookup.syncCommitIntent.mockReturnValue(null),
  ],
  [
    "a substituted original intent",
    (f) =>
      f.lookup.syncCommitIntent.mockReturnValue({
        ...f.intent,
        expected: { ...f.intent.expected, pin: null },
      }),
  ],
  [
    "an absent independently read slot",
    (f) => f.lookup.syncCommitSlot.mockReturnValue(null),
  ],
  [
    "the wrong held slot ordinal",
    (f) => f.updateSlot({ generation: f.reservedVersion - 1 }),
  ],
  [
    "the ref hold belongs to someone else",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        refEffect: { ...f.currentRun().refEffect!, id: "another-reservation" },
      }),
  ],
  [
    "a current checker hold",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        checkerEffect: {
          attemptId: "another-check",
          generation: f.reservedVersion,
          state: "executing",
        },
      }),
  ],
  [
    "a replaced target pin",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        pin: { ...f.facts.targetPin, id: "renewed-pin" },
      }),
  ],
  [
    "a replaced preview of the same tree",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        preview: { ...f.facts.preview, previewId: "renewed-preview" },
      }),
  ],
  [
    "an incomplete current card chain",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({ ...f.currentRun(), links: [] }),
  ],
  [
    "unavailable Git observations",
    (f) => f.lookup.syncCommitGit.mockReturnValue(null),
  ],
  [
    "the same candidate tree at a moved task HEAD",
    (f) =>
      f.lookup.syncCommitGit.mockReturnValue({
        ...f.git,
        taskHead: "1".repeat(40),
      }),
  ],
  [
    "the same candidate tree at a moved main tip",
    (f) =>
      f.lookup.syncCommitGit.mockReturnValue({
        ...f.git,
        mainTip: "2".repeat(40),
      }),
  ],
  [
    "a different merge base",
    (f) =>
      f.lookup.syncCommitGit.mockReturnValue({
        ...f.git,
        base: "3".repeat(40),
      }),
  ],
  [
    "a dirty checkout",
    (f) => f.lookup.syncCommitGit.mockReturnValue({ ...f.git, clean: false }),
  ],
  [
    "unverified linked checkout custody",
    (f) =>
      f.lookup.syncCommitRun.mockReturnValue({
        ...f.currentRun(),
        custody: { ...f.currentRun().custody, ref: null },
      }),
  ],
  [
    "a changed merge commit with the same tree and parents",
    (f) =>
      f.lookup.syncCommitGit.mockReturnValue({
        ...f.git,
        expectedMerge: { ...f.git.expectedMerge, commit: "4".repeat(40) },
      }),
  ],
  [
    "reversed merge parents",
    (f) =>
      f.lookup.syncCommitGit.mockReturnValue({
        ...f.git,
        expectedMerge: {
          ...f.git.expectedMerge,
          parents: [f.git.mainTip, f.git.taskHead],
        },
      }),
  ],
  [
    "an independently observed JVM run with a legacy-shaped reservation",
    (f) => {
      const { jvmSyncCommit: _removed, ...target } = f.reservation.target;
      f.updateSlot({ reservation: { ...f.reservation, target } });
    },
  ],
])(
  "rejects START with %s without requesting a write",
  async (_case, change) => {
    // given: a genuine reservation with one altered or missing source of authority
    const f = await jvmSyncStart();
    change(f);

    // when: requesting START
    const result = await f.start();

    // then: the slot remains held for the exact reservation
    expect(result).toEqual({
      kind: "rejected",
      reason: "sync-commit-source-stale",
    });
    expect(f.port.apply).not.toHaveBeenCalled();
    expect(f.writes).toEqual([]);
    expect(f.effectFacts().state).toBe("reserved");
  },
);

it.each<[string, (fixture: Fixture) => void]>([
  [
    "Git",
    (f) => f.lookup.syncCommitGit.mockReturnValue({ ...f.git, clean: false }),
  ],
  [
    "the held reservation",
    (f) => f.lookup.syncCommitSlot.mockReturnValue(null),
  ],
  ["approval", (f) => f.lookup.readCurrentApproval.mockReturnValue(null)],
  [
    "the START fence",
    (f) =>
      f.lookup.syncCommitStartFence.mockReturnValue("reconciliation-required"),
  ],
])("reobserves %s under the guarded START write", async (_case, change) => {
  // given: current evidence becomes stale after admission and before comparison
  const f = await jvmSyncStart();
  f.beforeCompare.mockImplementationOnce(() => change(f));

  // when: requesting START
  const result = await f.start();

  // then: the guarded comparison refuses the write
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(f.port.apply).toHaveBeenCalledTimes(1);
  expect(f.writes).toEqual([]);
  expect(f.effectFacts().state).toBe("reserved");
});

it("admits a single START for consumers racing over one reservation", async () => {
  // given: a shared slot and current independent evidence
  const f = await jvmSyncStart();

  // when: both consumers request START before either reaches the guard
  const results = await Promise.all([f.start(), f.start()]);

  // then: exactly one write authorizes the merge
  expect(results.map(({ kind }) => kind)).toEqual(["started", "rejected"]);
  expect(f.port.apply).toHaveBeenCalledTimes(2);
  expect(f.writes).toHaveLength(1);
  expect(f.effectFacts().refHold?.state).toBe("executing");
});

it("holds an unconfirmed START for reconciliation of the same reservation", async () => {
  // given: the guarded write succeeds and its response is lost
  const f = await jvmSyncStart();
  f.afterWrite.mockImplementationOnce(() => {
    throw Error("Sync transaction outcome unconfirmed");
  });
  await expect(f.start()).rejects.toThrow(
    "Sync transaction outcome unconfirmed",
  );

  // when: the supervisor inspects the exact reservation and still cannot tell its outcome
  f.lookup.readCurrentApproval.mockReturnValue(null);
  f.readBuild(null);
  const observation = {
    id: "sync-uncertain",
    reservationId: f.reservation.id,
    owner: f.owner,
    target: f.reservation.target,
    status: "unknown" as const,
  };
  f.observe(observation);
  const recovered = await recordEffect(
    {
      kind: "recover",
      reservation: f.reservation,
      expectedVersion: f.effectFacts().version,
      observation,
    },
    f.effectFacts(),
    f.port,
  );

  // then: reconciliation records the unknown result without granting another START
  expect(recovered).toEqual({
    kind: "reconciled",
    reservationId: f.reservation.id,
    state: "uncertain",
    disposition: "pause",
  });
  expect(await f.start()).toEqual({
    kind: "paused",
    reason: "effect-uncertain",
  });
  expect(f.port.apply).toHaveBeenCalledTimes(2);
  expect(f.writes.map(({ disposition }) => disposition)).toEqual([
    "start",
    "pause",
  ]);
  expect(f.effectFacts().refHold?.state).toBe("uncertain");
});

it("fences an unconfirmed START whose slot still reads reserved", async () => {
  // given: the writer fences the original reservation when START fails before recording
  const f = await jvmSyncStart();
  const launch = vi.fn();
  async function deliver(port: EffectPort) {
    const result = await recordEffect(f.command(), f.effectFacts(), port);
    if (result.kind === "started") launch(result.reservationId);
    return result;
  }
  f.loseStartBeforeWrite();
  await expect(deliver(f.port)).rejects.toThrow(
    "Sync transaction outcome unconfirmed",
  );

  // when: redelivery sees the same held slot and an independent reconciliation fence
  expect(f.effectFacts().slot).toEqual({
    reservation: f.reservation,
    generation: f.reservedVersion,
    state: "reserved",
  });
  const held = [f.owner, f.reservation.id, f.reservedVersion] as const;
  expect(f.lookup.syncCommitStartFence(...held)).toBe(
    "reconciliation-required",
  );
  f.lookup.syncCommitStartFence.mockClear();
  const redelivery = await deliver(f.port);

  // then: it grants no new apply or launch while the exact reservation is fenced
  expect(redelivery).toEqual({
    kind: "rejected",
    reason: "sync-commit-source-stale",
  });
  expect(f.lookup.syncCommitStartFence).toHaveBeenCalledExactlyOnceWith(
    ...held,
  );
  // and: a delivery without access to the fence also leaves it held
  const { syncCommitStartFence: _unavailable, ...lookupWithoutFence } =
    f.lookup;
  expect(
    await deliver({ ...f.port, syncCommitLookup: lookupWithoutFence }),
  ).toEqual(redelivery);
  expect(f.effectFacts().slot).toEqual({
    reservation: f.reservation,
    generation: f.reservedVersion,
    state: "reserved",
  });
  expect(f.port.apply).toHaveBeenCalledTimes(1);
  expect(f.writes).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
});
