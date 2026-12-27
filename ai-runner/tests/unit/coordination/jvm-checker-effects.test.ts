import { expect, it, vi } from "vitest";
import {
  recordEffect,
  type EffectIntent,
  type EffectPort,
  type EffectSlot,
} from "../../../src/domain/coordination/effects.js";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  reserveOrdinaryCheck,
  type OrdinaryCheckLookup,
  type OrdinaryCheckSubject,
} from "../../../src/domain/coordination/ordinary-checks.js";
import type { JvmBuildFacts } from "../../../src/domain/evidence.js";
import { jvmChainFixture } from "../delivery/jvm-links-fixture.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";

async function reservedChecker(scope: "card" | "stage" = "card") {
  const f = jvmOrdinaryChecks();
  const inputs =
    scope === "stage"
      ? stageInputs(f)
      : {
          checks: f.port,
          subject: f.subject,
          build: f.facts,
        };
  const { checks, subject, build } = inputs;
  const recipe = f.profile.checks.find((entry) => entry.scope === scope)!;
  const result = await reserveOrdinaryCheck(
    { ...f.request(), subject, recipeId: recipe.recipeId },
    f.digest,
    checks,
  );
  if (result.kind !== "reserved") throw Error("No checker reservation");

  const reservation = result.effect;
  let slot: EffectSlot = {
    reservation,
    state: "reserved",
    generation: result.attempt.reservedVersion,
  };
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
      reservation,
      state: slot.state,
      slot,
      authority,
      ordinaryChecker: f.checkerObservation(),
      checkerHold: run.checkerEffect,
      refHold: run.refEffect,
    };
  }
  function command(now = 1) {
    return {
      kind: "start" as const,
      reservation,
      expectedVersion: f.run().version,
      authority,
      now,
      observation: null,
    };
  }
  const beforeCompare = vi.fn<() => void>();
  const afterWrite = vi.fn<() => void>();
  const writes: EffectIntent[] = [];
  const apply = vi.fn<EffectPort["apply"]>(async (intent) => {
    await Promise.resolve();
    beforeCompare();
    if (
      intent.effectGeneration === undefined ||
      !same(facts(), intent.expected)
    )
      return "conflict";
    if (intent.disposition === "start") {
      const current = checks.readCurrentApproval(f.owner.runId);
      if (
        !current ||
        !same(intent.verifiedApproval, {
          state: current.state,
          stateVersion: current.facts.review.stateVersion,
        }) ||
        !same(checks.ordinaryJvmBuildFacts(subject), build)
      )
        return "conflict";
    }
    slot = { ...slot, state: intent.next, generation: intent.effectGeneration };
    f.updateRun({
      version: f.run().version + 1,
      checkerEffect: intent.checkerHold ?? null,
    });
    writes.push(intent);
    afterWrite();
    return "recorded";
  });
  const port = {
    digest: f.digest,
    ordinaryCheckLookup: checks,
    apply,
  } satisfies EffectPort;
  return {
    ...f,
    build,
    facts,
    checks,
    port,
    command,
    reservation,
    beforeCompare,
    afterWrite,
    writes,
  };
}

function stageInputs(f: ReturnType<typeof jvmOrdinaryChecks>) {
  const { link, historical } = jvmChainFixture();
  const subject: OrdinaryCheckSubject = {
    ...f.subject,
    phase: "ordinary-stage",
    origin: null,
    clean: true,
    sourceId: "committed-stage",
    head: link.commit,
    tree: link.candidate,
    ref: f.profile.target.branch,
  };
  const build: JvmBuildFacts = {
    ...f.facts,
    phase: subject.phase,
    sourceId: subject.sourceId,
    head: subject.head,
    tree: subject.tree,
    source: {
      kind: "verified-commit",
      revision: subject.head,
      abbreviatedRevision: "ccccccc",
      revisionCount: 21,
    },
  };
  const mainTip = f.profile.target.mainTip;
  f.updateRun({
    subject,
    links: [link],
    phase: "checking",
    target: {
      owner: f.owner,
      pin: null,
      observedVersion: f.run().version,
      branches: {
        repository: f.owner.repository,
        taskRef: `refs/heads/${subject.ref}`,
        taskHead: subject.head,
        mainRef: "refs/heads/main",
        mainTip,
      },
      ancestors: { taskHead: subject.head, mainTip, base: mainTip },
    },
  });
  f.port.ordinaryJvmBuildFacts.mockReturnValue(build);
  return { checks: { ...f.port, ...historical }, subject, build };
}

it("starts the reserved JVM card with fresh approval, Git and worker evidence", async () => {
  // given: a real reservation advanced the run version
  const f = await reservedChecker();
  const before = f.facts();
  f.checks.readCurrentApproval.mockClear();
  f.checks.ordinaryJvmBuildFacts.mockClear();

  // when: the same reserved attempt reaches the effect gate
  const result = await recordEffect(f.command(), before, f.port);

  // then: the writer received approval at the independently observed version
  expect(result).toMatchObject({ kind: "started", state: "executing" });
  expect(f.port.apply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      expected: before,
      verifiedApproval: { state: f.run().state, stateVersion: before.version },
      checkerHold: {
        attemptId: f.reservation.id,
        generation: before.version + 1,
        state: "executing",
      },
    }),
  );
  expect(f.checks.readCurrentApproval).toHaveBeenCalledTimes(2);
  expect(f.checks.ordinaryJvmBuildFacts).toHaveBeenCalledTimes(2);
});

it.each([
  "missing lookup",
  "missing approval reader",
  "later approval version",
  "earlier approval version",
  "different approved state",
  "missing worker exit",
  "missing Git facts",
  "changed Git metadata",
  "missing attempt row",
  "changed gate row",
  "changed run snapshot",
] as const)(
  "rejects JVM checker start with %s before the writer",
  async (change) => {
    // given: one observation changes after reservation
    const f = await reservedChecker();
    const before = f.facts();
    const observed = f.checks.readCurrentApproval(f.owner.runId)!;
    const lookup: OrdinaryCheckLookup = { ...f.checks };
    const port: EffectPort = { ...f.port, ordinaryCheckLookup: lookup };
    switch (change) {
      case "missing lookup":
        delete port.ordinaryCheckLookup;
        break;
      case "missing approval reader":
        delete lookup.readCurrentApproval;
        break;
      case "later approval version":
      case "earlier approval version":
        f.checks.readCurrentApproval.mockReturnValue({
          ...observed,
          facts: {
            ...observed.facts,
            review: {
              ...observed.facts.review,
              stateVersion:
                before.version + (change === "later approval version" ? 1 : -1),
            },
          },
        });
        break;
      case "different approved state":
        f.checks.readCurrentApproval.mockReturnValue({
          ...observed,
          state: { ...observed.state, revision: observed.state.revision + 1 },
        });
        break;
      case "missing worker exit":
        lookup.workerExit = () => null;
        break;
      case "missing Git facts":
        f.checks.ordinaryJvmBuildFacts.mockReturnValue(null);
        break;
      case "changed Git metadata":
        f.checks.ordinaryJvmBuildFacts.mockReturnValue({
          ...f.build,
          source: {
            ...f.build.source,
            revisionCount: f.build.source.revisionCount + 1,
          },
        });
        break;
      case "missing attempt row":
        lookup.ordinaryCheckAttempt = () => null;
        break;
      case "changed gate row":
        lookup.ordinaryCheckGate = () => ({
          ...f.checkerObservation().gate,
          pending: [],
        });
        break;
      case "changed run snapshot":
        f.updateRun({ version: before.version + 1 });
        break;
    }

    // when: a start still claims the original snapshot
    const result = await recordEffect(
      { ...f.command(), expectedVersion: before.version },
      before,
      port,
    );

    // then: no start or hold is written
    expect(result).toEqual({
      kind: "rejected",
      reason: "ordinary-check-source-stale",
    });
    expect(f.port.apply).not.toHaveBeenCalled();
    expect(f.writes).toEqual([]);
    expect(f.run().checkerEffect).toBeNull();
  },
);

it("requires the verified card history and exact stage commit again at effect start", async () => {
  // given: the stage reservation checked a committed child and its history
  const f = await reservedChecker("stage");
  const before = f.facts();
  const noHistory = {
    ...f.port,
    ordinaryCheckLookup: { ...f.checks, jvmCardProof: () => null },
  };

  // when: the history is lost, or Git sees the same tree at a different commit
  expect(await recordEffect(f.command(), before, noHistory)).toMatchObject({
    kind: "rejected",
    reason: "ordinary-check-source-stale",
  });
  const head = "d".repeat(40);
  f.checks.ordinaryJvmBuildFacts.mockReturnValue({
    ...f.build,
    head,
    source: {
      ...f.build.source,
      revision: head,
      abbreviatedRevision: "ddddddd",
    },
  });
  expect(await recordEffect(f.command(), before, f.port)).toMatchObject({
    kind: "rejected",
    reason: "ordinary-check-source-stale",
  });
  expect(f.port.apply).not.toHaveBeenCalled();

  // then: only restoring both observations lets the exact reservation start
  f.checks.ordinaryJvmBuildFacts.mockReturnValue(f.build);
  expect(await recordEffect(f.command(), before, f.port)).toMatchObject({
    kind: "started",
  });
  expect(f.writes).toHaveLength(1);
});

it.each(["run version", "approval proof", "Git revision"] as const)(
  "rejects a JVM checker start when the %s changes before the guarded write",
  async (change) => {
    // given: the decision reads the approved reservation
    const f = await reservedChecker();
    const before = f.facts();
    f.beforeCompare.mockImplementationOnce(() => {
      if (change === "run version")
        f.updateRun({ version: before.version + 1 });
      else if (change === "approval proof")
        f.checks.readCurrentApproval.mockReturnValue(null);
      else f.checks.ordinaryJvmBuildFacts.mockReturnValue(null);
    });

    // when: the writer compares the updated version or evidence
    const result = await recordEffect(f.command(), before, f.port);

    // then: the reservation stays held and no start succeeds
    expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
    expect(f.port.apply).toHaveBeenCalledOnce();
    expect(f.writes).toEqual([]);
    expect(f.facts().state).toBe("reserved");
  },
);

it.each([1, 2])(
  "admits only checker contender %i from the same JVM reservation",
  async (winner) => {
    // given: both contenders have the same valid decision snapshot
    const f = await reservedChecker();
    const before = f.facts();

    // when: both attempt the guarded transition
    const results = await Promise.all([
      recordEffect(f.command(winner), before, f.port),
      recordEffect(f.command(3 - winner), before, f.port),
    ]);

    // then: a single start is recorded, and its attempt remains held
    expect(results.map((result) => result.kind).sort()).toEqual([
      "rejected",
      "started",
    ]);
    expect(results).toContainEqual({
      kind: "rejected",
      reason: "state-conflict",
    });
    expect(f.port.apply).toHaveBeenCalledTimes(2);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0]?.at).toBe(winner);
    expect(f.run().checkerEffect?.attemptId).toBe(f.reservation.id);
  },
);

it.each(["before", "after"] as const)(
  "does not allow another JVM checker start after losing the response %s the write",
  async (lost) => {
    // given: the caller loses the response around the guarded write
    const f = await reservedChecker();
    const fail = lost === "before" ? f.beforeCompare : f.afterWrite;
    fail.mockImplementationOnce(() => {
      throw Error("start result unknown");
    });

    // when: recovery cannot prove whether the checker ran
    await expect(recordEffect(f.command(), f.facts(), f.port)).rejects.toThrow(
      "start result unknown",
    );
    expect(
      await recordEffect(
        {
          kind: "recover",
          expectedVersion: f.run().version,
          reservation: f.reservation,
          observation: null,
        },
        f.facts(),
        f.port,
      ),
    ).toMatchObject({ disposition: "pause", state: "uncertain" });

    // then: even current authority cannot restart it or reserve a replacement
    expect(await recordEffect(f.command(), f.facts(), f.port)).toEqual({
      kind: "paused",
      reason: "effect-uncertain",
    });
    expect(
      await reserveOrdinaryCheck(
        { ...f.request(), attemptId: "replacement" },
        f.digest,
        f.checks,
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(f.writes.map((intent) => intent.disposition)).toEqual(
      lost === "before" ? ["pause"] : ["start", "pause"],
    );
    expect(f.checkerObservation().gate.pending).toHaveLength(1);
    expect(f.run().checkerEffect?.state).toBe("uncertain");
  },
);
