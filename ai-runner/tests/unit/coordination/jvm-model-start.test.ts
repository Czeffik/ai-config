import { expect, it } from "vitest";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import { recordOrdinaryModelStart } from "../../../src/domain/coordination/model-start.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";
import { ordinaryModelStartFixture } from "./jvm-model-start-fixture.js";

it("records the unchanged v1 intent through the guarded write and grants one winner", async () => {
  // given: an independently classified pending v1 model effect
  const { command, facts, source, port, writes, assignment } =
    await ordinaryModelStartFixture();
  const legacy = await ordinaryModelStartFixture();
  const receipt = await recordEffect(legacy.command, legacy.facts, legacy.port);

  // when: both consumers start from the same observation
  const results = await Promise.all([
    recordOrdinaryModelStart(command, facts, port, source),
    recordOrdinaryModelStart(command, facts, port, source),
  ]);

  // then: only the winning compare-and-set records the legacy receipt and intent
  expect(receipt).toEqual({
    kind: "started",
    reservationId: "model-effect",
    state: "executing",
    disposition: "start",
  });
  expect(results).toEqual([
    receipt,
    { kind: "rejected", reason: "state-conflict" },
  ]);
  expect(source.currentOrdinaryModelStart.mock.calls).toEqual([
    [facts.reservation.owner, assignment.attemptId],
    [facts.reservation.owner, assignment.attemptId],
  ]);
  expect(port.applyClassifiedStart).toHaveBeenCalledTimes(2);
  expect(port.apply).toHaveBeenCalledTimes(2);
  expect(writes).toEqual(legacy.writes);
  expect(writes).toHaveLength(1);
  expect(Object.isFrozen(writes[0])).toBe(true);
});

it.each(["implementer", "correction"] as const)(
  "denies a v2 %s even with the legacy reservation shape",
  async (role) => {
    // given: a v2 profile in trusted custody and an effect without a version marker
    const { command, facts, source, port } = await ordinaryModelStartFixture(
      2,
      role,
    );

    // when: a start omits classification, or appends a caller-controlled downgrade
    const request = { ...command, profileVersion: 1 };
    expect(await recordOrdinaryModelStart(request, facts, port)).toEqual({
      kind: "rejected",
      reason: "model-start-classification-unverified",
    });
    const result = await recordOrdinaryModelStart(request, facts, port, source);

    // then: even a complete v2 classification grants no start write
    expect(result).toEqual({
      kind: "rejected",
      reason: "jvm-model-start-unqualified",
    });
    expect(port.applyClassifiedStart).not.toHaveBeenCalled();
    expect(port.apply).not.toHaveBeenCalled();
  },
);

it("does not classify a missing or substituted lookup result as v1", async () => {
  // given: a start with no independent classification
  const { command, facts, classification, source, port, assignment } =
    await ordinaryModelStartFixture();
  const rejected = {
    kind: "rejected",
    reason: "model-start-classification-unverified",
  };
  expect(await recordOrdinaryModelStart(command, facts, port)).toEqual(
    rejected,
  );
  const wrongReservation = { ...facts.reservation, id: "other-effect" };
  const wrongAssignment = {
    ...facts.reservation,
    target: {
      kind: "model" as const,
      assignment: { ...assignment, actor: "other-actor" },
    },
  };

  // when: supplying absent proof or replacing an identity, state or ordinal
  for (const observed of [
    null,
    {
      ...classification,
      owner: { ...classification.owner, runId: "other-run" },
    },
    {
      ...classification,
      owner: { ...classification.owner, planRef: "old-plan" },
    },
    {
      ...classification,
      owner: { ...classification.owner, repository: "/other-repo" },
    },
    {
      ...classification,
      profile: { ...classification.profile, id: "other-profile" },
    },
    { ...classification, version: classification.version - 1 },
    {
      ...classification,
      slot: { ...classification.slot, reservation: wrongReservation },
    },
    {
      ...classification,
      slot: { ...classification.slot, reservation: wrongAssignment },
    },
    {
      ...classification,
      slot: { ...classification.slot, state: "executing" as const },
    },
    { ...classification, slot: { ...classification.slot, generation: 1 } },
  ]) {
    source.currentOrdinaryModelStart.mockReturnValue(observed);
    expect(
      await recordOrdinaryModelStart(command, facts, port, source),
    ).toEqual(rejected);
  }

  // then: no unverified classification reaches the writer
  expect(port.applyClassifiedStart).not.toHaveBeenCalled();
  expect(port.apply).not.toHaveBeenCalled();
});

it("rejects a v1 classification that contradicts the JVM profile observed for this run", async () => {
  // given: a model effect and current run that carry independent JVM evidence
  const { command, facts, classification, source, port } =
    await ordinaryModelStartFixture(2);
  const jvm = jvmOrdinaryChecks();
  const ordinaryCheck = {
    run: { ...jvm.run(), version: facts.version },
    gate: null,
  };
  source.currentOrdinaryModelStart.mockReturnValue({
    ...classification,
    profile: { ...classification.profile, version: 1 },
  });

  // when: the supplied classification conflicts with known execution policy
  const result = await recordOrdinaryModelStart(
    command,
    { ...facts, ordinaryCheck },
    port,
    source,
  );

  // then: the observed JVM profile cannot be downgraded into legacy authority
  expect(result).toEqual({
    kind: "rejected",
    reason: "model-start-classification-unverified",
  });
  expect(port.applyClassifiedStart).not.toHaveBeenCalled();
  expect(port.apply).not.toHaveBeenCalled();
});

it("passes v1 lease and interrupted-start decisions to the legacy gate", async () => {
  // given: exact classification for a v1 reservation
  const { command, facts, classification, source, port } =
    await ordinaryModelStartFixture();

  // when: a start uses expired authority, or the effect might already be running
  expect(
    await recordOrdinaryModelStart(
      { ...command, now: facts.authority.until },
      facts,
      port,
      source,
    ),
  ).toEqual({ kind: "rejected", reason: "authority-unverified" });
  for (const state of ["executing", "uncertain"] as const) {
    const slot = { ...facts.slot, state };
    source.currentOrdinaryModelStart.mockReturnValue({
      ...classification,
      slot,
    });
    expect(
      await recordOrdinaryModelStart(
        command,
        { ...facts, state, slot },
        port,
        source,
      ),
    ).toEqual({ kind: "paused", reason: "effect-uncertain" });
  }

  // then: observational outcomes do not start an effect
  expect(port.applyClassifiedStart).not.toHaveBeenCalled();
  expect(port.apply).not.toHaveBeenCalled();
});

it("compares the independently read profile again under the effect write guard", async () => {
  // given: a v1 classification read just before the current profile changes
  const { command, facts, classification, source, port, writes, classify } =
    await ordinaryModelStartFixture();
  source.currentOrdinaryModelStart.mockImplementationOnce(() => {
    const read = structuredClone(classification);
    classify({
      ...classification,
      profile: { ...classification.profile, version: 2 },
    });
    return read;
  });

  // when: trying to record the start against that earlier classification
  const result = await recordOrdinaryModelStart(command, facts, port, source);

  // then: the guarded writer receives the exact proof and refuses the stale write
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(port.applyClassifiedStart).toHaveBeenCalledTimes(1);
  const [, verified] = port.applyClassifiedStart.mock.calls[0]!;
  expect(verified).toEqual(classification);
  expect(Object.isFrozen(verified.profile)).toBe(true);
  expect(port.apply).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});
