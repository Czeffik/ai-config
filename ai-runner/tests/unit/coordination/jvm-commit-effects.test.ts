import { expect, it, vi } from "vitest";
import {
  decideEffect,
  recordEffect,
  refEffectHold,
  type EffectIntent,
  type EffectPort,
  type EffectSlot,
} from "../../../src/domain/coordination/effects.js";
import { same } from "../../../src/domain/coordination/identity.js";
import type { OrdinaryCommitStartLookup } from "../../../src/domain/coordination/ordinary-delivery.js";
import { jvmOrdinaryCommitFixture } from "./jvm-ordinary-commit-fixture.js";

async function reservedCommit() {
  const {
    f,
    port: evidence,
    guard,
    decide,
    settlement,
  } = await jvmOrdinaryCommitFixture();
  const decision = decide();
  if (decision.kind !== "eligible") throw Error(decision.reason);
  const reservation = decision.reservation;
  const reservedVersion = reservation.expectedVersion + 1;
  let slot: EffectSlot = {
    reservation,
    state: "reserved",
    generation: reservedVersion,
  };
  f.updateRun({
    refEffect: refEffectHold(reservation, "reserved"),
    version: reservedVersion,
  });
  const authority = {
    owner: f.owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "lease",
    until: 100,
  };
  function facts(): EffectIntent["expected"] {
    const run = f.run();
    return {
      version: run.version,
      reservation: slot.reservation,
      state: slot.state,
      slot,
      authority,
      ordinaryCheck: { run, gate: f.gate() },
      checkerHold: run.checkerEffect,
      refHold: run.refEffect,
    };
  }
  function command(observed = facts()) {
    return {
      kind: "start" as const,
      reservation: observed.reservation,
      expectedVersion: observed.version,
      authority,
      now: 1,
      observation: null,
    };
  }
  const {
    expectedVersion: _version,
    reservationId: _id,
    effectSlot: _slot,
    ...live
  } = guard;
  const git = { ...live, expectedChild: decision.update };
  const lookup = {
    ...evidence,
    ordinaryCommitSlot: vi.fn((): EffectSlot | null => slot),
    ordinaryCommitGit: vi.fn((): typeof git | null => git),
    workerExit: vi.fn<OrdinaryCommitStartLookup["workerExit"]>(
      evidence.workerExit,
    ),
    ordinaryCheckRecord: vi.fn(evidence.ordinaryCheckRecord),
    jvmCardProof: vi.fn<NonNullable<OrdinaryCommitStartLookup["jvmCardProof"]>>(
      evidence.jvmCardProof,
    ),
  };
  const beforeCompare = vi.fn<() => void>();
  const afterWrite = vi.fn<() => void>();
  const writes: EffectIntent[] = [];
  const apply = vi.fn<EffectPort["apply"]>(async (intent) => {
    await Promise.resolve();
    beforeCompare();
    const current = facts();
    const decision = decideEffect(command(current), current, port);
    if (decision.kind !== "eligible" || !same(decision.intent, intent))
      return "conflict";
    slot = { ...slot, state: intent.next };
    f.updateRun({
      version: current.version + 1,
      refEffect: intent.refHold ?? null,
    });
    writes.push(intent);
    afterWrite();
    return "recorded";
  });
  const port = { digest: f.digest, ordinaryCommitLookup: lookup, apply };
  return {
    ...f,
    lookup,
    git,
    facts,
    port,
    command,
    reservation,
    reservedVersion,
    settlement,
    beforeCompare,
    afterWrite,
    writes,
    start: () => recordEffect(command(), facts(), port),
    updateSlot(next: Partial<EffectSlot>) {
      slot = { ...slot, ...next };
    },
  };
}

it("starts the exact prepared JVM commit with current approval at a later run version", async () => {
  const f = await reservedCommit();
  const laterVersion = f.reservedVersion + 1;
  f.updateRun({ version: laterVersion });

  expect(await f.start()).toEqual({
    kind: "started",
    reservationId: f.reservation.id,
    state: "executing",
    disposition: "start",
  });
  expect(f.writes).toHaveLength(1);
  expect(f.writes[0]?.expected.reservation).toEqual(f.reservation);
  expect(f.writes[0]?.verifiedApproval).toEqual({
    state: f.run().state,
    stateVersion: laterVersion,
  });
  expect(f.writes[0]?.jvmCommitStart?.git).toEqual(f.git);
  expect(f.reservation.target.jvmCommit?.jvmReview.settlement).toEqual(
    f.settlement,
  );
});

type Fixture = Awaited<ReturnType<typeof reservedCommit>>;

it.each<[string, (fixture: Fixture) => void]>([
  [
    "missing reservation",
    (f) => f.lookup.ordinaryCommitSlot.mockReturnValue(null),
  ],
  [
    "wrong reserved ordinal in both observations",
    (f) => f.updateSlot({ generation: f.reservedVersion + 1 }),
  ],
  [
    "substituted durable binding",
    (f) => {
      const current = f.facts().slot!;
      const binding = f.reservation.target.jvmCommit!;
      f.lookup.ordinaryCommitSlot.mockReturnValue({
        ...current,
        reservation: {
          ...f.reservation,
          target: {
            ...f.reservation.target,
            jvmCommit: {
              ...binding,
              delivery: { ...binding.delivery, eventId: "replacement-event" },
            },
          },
        },
      });
    },
  ],
  ["missing live Git", (f) => f.lookup.ordinaryCommitGit.mockReturnValue(null)],
  [
    "same tree at a shifted task HEAD",
    (f) =>
      f.lookup.ordinaryCommitGit.mockReturnValue({
        ...f.git,
        taskHead: "e".repeat(40),
      }),
  ],
  [
    "different expected child",
    (f) =>
      f.lookup.ordinaryCommitGit.mockReturnValue({
        ...f.git,
        expectedChild: { ...f.git.expectedChild, commit: "e".repeat(40) },
      }),
  ],
  [
    "missing checked Git build",
    (f) => f.lookup.ordinaryJvmBuildFacts.mockReturnValue(null),
  ],
  [
    "a worker still running",
    (f) => {
      const exit = f.lookup.workerExit(f.git.worktree.attemptId);
      if (!exit) throw Error("No stopped worker");
      f.lookup.workerExit.mockReturnValue({ ...exit, status: "running" });
    },
  ],
  [
    "a missing check record",
    (f) => f.lookup.ordinaryCheckRecord.mockReturnValue(null),
  ],
  [
    "a substituted prepare-mode commit seal",
    (f) => {
      const seal = f.reservation.target.jvmCommit?.delivery.jvmProof;
      if (!seal || seal.git.kind !== "candidate")
        throw Error("No prepared seal");
      f.lookup.jvmCardProof.mockReturnValue({
        ...seal,
        git: { ...seal.git, clean: !seal.git.clean },
      });
    },
  ],
  [
    "unavailable current authorization",
    (f) => f.lookup.readCurrentApproval.mockReturnValue(null),
  ],
  [
    "stale approval after a version change",
    (f) => {
      const approval = f.lookup.readCurrentApproval(f.owner.runId);
      f.updateRun({ version: f.reservedVersion + 1 });
      f.lookup.readCurrentApproval.mockReturnValue(approval);
    },
  ],
  [
    "a missing passing settlement",
    (f) => f.lookup.ordinaryReviewSettlement.mockReturnValue(null),
  ],
  [
    "a replaced passing settlement",
    (f) =>
      f.lookup.ordinaryReviewSettlement.mockReturnValue({
        ...f.settlement,
        intent: { ...f.settlement.intent, eventId: "replacement-review-event" },
      }),
  ],
])("refuses START with %s", async (_case, change) => {
  const f = await reservedCommit();
  change(f);

  expect(await f.start()).toEqual({
    kind: "rejected",
    reason: "ordinary-commit-source-stale",
  });
  expect(f.port.apply).not.toHaveBeenCalled();
  expect(f.writes).toEqual([]);
});

it("refuses START while another ref reservation owns the hold", async () => {
  const f = await reservedCommit();
  const hold = f.run().refEffect!;
  f.updateRun({ refEffect: { ...hold, id: "another-reservation" } });

  expect(await f.start()).toEqual({
    kind: "rejected",
    reason: "ref-or-checker-activity-unresolved",
  });
  expect(f.port.apply).not.toHaveBeenCalled();
});

it("refuses a legacy-shaped v2 reservation even with a matching effect slot", async () => {
  const f = await reservedCommit();
  const { kind, update, ordinaryChecks } = f.reservation.target;
  f.updateSlot({
    reservation: {
      ...f.reservation,
      target: { kind, update, ordinaryChecks },
    },
  });

  expect(await f.start()).toEqual({
    kind: "rejected",
    reason: "ordinary-commit-source-stale",
  });
  expect(f.port.apply).not.toHaveBeenCalled();
});

it.each(["Git observation", "durable reservation"] as const)(
  "compares the %s under the write guard before recording START",
  async (changed) => {
    const f = await reservedCommit();
    f.beforeCompare.mockImplementationOnce(() => {
      if (changed === "Git observation") {
        f.lookup.ordinaryCommitGit.mockReturnValue({
          ...f.git,
          observation: { ...f.git.observation, dirtyPaths: ["src/another.ts"] },
        });
      } else {
        f.lookup.ordinaryCommitSlot.mockReturnValue(null);
      }
    });

    expect(await f.start()).toEqual({
      kind: "rejected",
      reason: "state-conflict",
    });
    expect(f.port.apply).toHaveBeenCalledTimes(1);
    expect(f.writes).toEqual([]);
    expect(f.facts().state).toBe("reserved");
  },
);

it("permits one guarded START for competing consumers", async () => {
  const f = await reservedCommit();
  const outcomes = await Promise.all([f.start(), f.start()]);
  expect(outcomes.map((outcome) => outcome.kind)).toEqual([
    "started",
    "rejected",
  ]);
  expect(f.port.apply).toHaveBeenCalledTimes(2);
  expect(f.writes).toHaveLength(1);
  expect(f.facts().refHold?.state).toBe("executing");
});

it("preserves an unconfirmed START and refuses another attempt", async () => {
  const f = await reservedCommit();
  f.afterWrite.mockImplementationOnce(() => {
    throw Error("Commit effect transaction outcome unconfirmed");
  });

  await expect(f.start()).rejects.toThrow("transaction outcome unconfirmed");
  expect(await f.start()).toEqual({
    kind: "paused",
    reason: "effect-uncertain",
  });
  expect(f.port.apply).toHaveBeenCalledTimes(1);
  expect(f.writes).toHaveLength(1);
});
