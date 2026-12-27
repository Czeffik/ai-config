import { expect, it, vi } from "vitest";
import {
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  requestOrdinaryCorrection,
  type OrdinaryCorrectionPort,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import {
  requestAuthorizedCorrection,
  type AuthorizedCorrectionPort,
} from "../../../src/domain/delivery/correction.js";
import { savePlan } from "../../../src/domain/plans/lifecycle.js";
import { approvedJvmPlan, jvmPlanTime } from "../../fixtures/jvm-approval.js";
import { checkAttemptMatchesBuild } from "../../../src/domain/conflicts/checks.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { readyStep, scheduling } from "../delivery/fixtures.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";

async function correctionFixture() {
  const f = jvmOrdinaryChecks();
  expect((await reserveOrdinaryCheck(f.request(), f.digest, f.port)).kind).toBe(
    "reserved",
  );
  expect(
    (await recordOrdinaryCheck(f.observe(false), f.port, f.digest)).kind,
  ).toBe("recorded");
  const record = f.record()!;
  const authority = f.request().authority;
  f.updateRun({ phase: "fixing", corrections: ["card-1"] });
  const command = {
    state: f.run().state,
    digest: f.digest,
    planRef: f.owner.planRef,
    operator: f.run().state.owner,
    authority,
    expectedVersion: f.run().version,
    phase: "fixing",
    observedHead: f.subject.head,
    links: f.run().links,
    cardId: "card-1",
    candidate: f.subject.tree,
    review: null,
    failedCheck: record.execution.receipt,
    failedAttemptId: record.attempt.id,
    recheckId: null,
    completed: 0,
    started: 2,
    spentUsd: "0",
    workerEffects: [],
    attemptId: "correction-attempt",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "correction-reserved",
    uncertain: false,
  };
  const status = {
    stateVersion: command.expectedVersion,
    completed: command.completed,
    started: command.started,
    spentUsd: command.spentUsd,
    ownerHold: null,
  };
  const reserveJvmCorrection = vi.fn<
    NonNullable<OrdinaryCorrectionPort["reserveJvmCorrection"]>
  >(async (intent, basis) => {
    if (
      !same(basis.run, f.run()) ||
      !same(basis.gate, f.gate()) ||
      !checkAttemptMatchesBuild(
        record.attempt,
        f.port.ordinaryJvmBuildFacts(f.run().subject),
      )
    )
      return { kind: "conflict" };
    f.updateRun({ version: intent.expectedVersion + 1 });
    return { kind: "recorded" };
  });
  const port = {
    ...f.port,
    activeEffects: () => [],
    schedule: () => scheduling("fixing", ["card-1"]),
    step: readyStep(),
    correctionStarts: () => ({
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      cardId: "card-1",
      attempts: [],
    }),
    currentCorrection: () => ({
      runId: f.owner.runId,
      cardId: "card-1",
      head: f.subject.head,
      evidence: record.execution.receipt,
    }),
    jvmCorrectionStatus: () => status,
    reserveCorrection: vi.fn<OrdinaryCorrectionPort["reserveCorrection"]>(
      async () => ({ kind: "conflict" }),
    ),
    reserveJvmCorrection,
  } satisfies OrdinaryCorrectionPort;
  return {
    f,
    command,
    status,
    port,
    record,
    reserveJvmCorrection,
  };
}

it("reserves a bounded JVM card correction from a settled check", async () => {
  // given: the checker settled a failure for the live card subject
  const { f, command, port, reserveJvmCorrection } = await correctionFixture();
  // when: the owner requests a correction against that exact failure
  expect(
    await requestOrdinaryCorrection(command, f.digest, port),
  ).toMatchObject({
    kind: "requested",
    attemptId: command.attemptId,
    evidenceIds: [port.currentCorrection().evidence.id],
  });
  // then: the guarded writer sees the verified state and owns the only reservation
  expect(reserveJvmCorrection).toHaveBeenCalledTimes(1);
  expect(reserveJvmCorrection).toHaveBeenLastCalledWith(
    expect.objectContaining({
      expectedVersion: command.expectedVersion,
      state: command.state,
      requiredFindings: [],
    }),
    expect.objectContaining({
      run: expect.objectContaining({ version: command.expectedVersion }),
    }),
  );
  expect((await requestOrdinaryCorrection(command, f.digest, port)).kind).toBe(
    "rejected",
  );
  expect(reserveJvmCorrection).toHaveBeenCalledTimes(1);
  expect(port.reserveCorrection).not.toHaveBeenCalled();
});

it("accepts reordered keys in both the command and settled failure receipt", async () => {
  // given: the same failed receipt was serialized in a different key order
  const { f, command, port, record } = await correctionFixture();
  const { id, ...fields } = record.execution.receipt;
  const reordered = { ...fields, id };
  expect(Object.keys(reordered)).not.toEqual(
    Object.keys(record.execution.receipt),
  );
  const reloaded = {
    ...record,
    execution: { ...record.execution, receipt: reordered },
  };
  // when: both the command and independently loaded record use those keys
  const result = await requestOrdinaryCorrection(
    { ...command, failedCheck: reordered },
    f.digest,
    { ...port, ordinaryCheckRecord: () => reloaded },
  );
  // then: the reservation writer receives the exact normalized receipt
  expect(result.kind).toBe("requested");
  expect(port.reserveJvmCorrection).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ failedCheck: record.execution.receipt }),
    expect.objectContaining({ record: reloaded }),
  );
});

it("rejects unexpected receipt fields in the command and trusted record", async () => {
  // given: an otherwise current receipt contains an unknown field
  const { f, command, port, record } = await correctionFixture();
  const receipt = { ...record.execution.receipt, unexpected: true };
  const reloaded = { ...record, execution: { ...record.execution, receipt } };
  // when: either source supplies the extra field
  expect(
    await requestOrdinaryCorrection(
      { ...command, failedCheck: receipt },
      f.digest,
      port,
    ),
  ).toEqual({ kind: "rejected", reason: "invalid-command" });
  expect(
    (
      await requestOrdinaryCorrection(command, f.digest, {
        ...port,
        ordinaryCheckRecord: () => reloaded,
      })
    ).kind,
  ).toBe("rejected");
  // then: neither source authorizes a reservation
  expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
});

type Fixture = Awaited<ReturnType<typeof correctionFixture>>;
const rejectedEvidence = [
  ["missing approval", () => ({ readCurrentApproval: () => null })],
  [
    "approval from an advanced version",
    ({ f }: Fixture) => ({
      readCurrentApproval: () => ({
        ...f.currentApproval,
        facts: {
          ...f.currentApproval.facts,
          review: {
            ...f.currentApproval.facts.review,
            stateVersion: f.run().version + 1,
          },
        },
      }),
    }),
  ],
  ["unverified current actor", () => ({ authority: () => null })],
  ["missing worker exit", () => ({ workerExit: () => null })],
  [
    "stage subject",
    ({ f }: Fixture) => ({
      ordinaryRun: () => ({
        ...f.run(),
        subject: {
          ...f.subject,
          phase: "ordinary-stage" as const,
          origin: null,
        },
      }),
    }),
  ],
  ["missing live Git", () => ({ ordinaryJvmBuildFacts: () => null })],
  [
    "changed Git revision count",
    ({ f }: Fixture) => ({
      ordinaryJvmBuildFacts: () => ({
        ...f.facts,
        source: {
          ...f.facts.source,
          revisionCount: f.facts.source.revisionCount + 1,
        },
      }),
    }),
  ],
  [
    "stale Git generation",
    ({ f }: Fixture) => ({
      ordinaryJvmBuildFacts: () => ({
        ...f.facts,
        generation: f.subject.generation + 1,
      }),
    }),
  ],
  ["missing settled failure", () => ({ ordinaryCheckRecord: () => null })],
  [
    "different sealed attempt",
    ({ record }: Fixture) => ({
      ordinaryCheckAttempt: () => ({ ...record.attempt, reservedVersion: 1 }),
    }),
  ],
  [
    "different settled recipe",
    ({ record }: Fixture) => ({
      ordinaryCheckRecord: () => ({
        ...record,
        attempt: {
          ...record.attempt,
          recipe: { ...record.attempt.recipe, recipeId: "another-recipe" },
        },
      }),
    }),
  ],
  [
    "superseded failure receipt",
    ({ port }: Fixture) => ({
      currentCorrection: () => {
        const current = port.currentCorrection();
        return {
          ...current,
          evidence: { ...current.evidence, id: "other-receipt" },
        };
      },
    }),
  ],
  [
    "stale accounting",
    ({ status }: Fixture) => ({
      jvmCorrectionStatus: () => ({
        ...status,
        stateVersion: status.stateVersion - 1,
      }),
    }),
  ],
  [
    "underreported sessions",
    ({ status }: Fixture) => ({
      jvmCorrectionStatus: () => ({ ...status, started: status.started + 1 }),
    }),
  ],
  ["missing correction history", () => ({ correctionStarts: () => null })],
] satisfies readonly (readonly [
  string,
  (fixture: Fixture) => Partial<OrdinaryCorrectionPort>,
])[];

it.each(rejectedEvidence)(
  "rejects %s before the JVM correction writer",
  async (_label, change) => {
    // given: one otherwise valid correction input with altered trusted evidence
    const fixture = await correctionFixture();
    const { f, command, port } = fixture;
    // when: the correction is requested
    expect(
      (
        await requestOrdinaryCorrection(command, f.digest, {
          ...port,
          ...change(fixture),
        })
      ).kind,
    ).toBe("rejected");
    // then: no reservation is attempted
    expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
    expect(port.reserveCorrection).not.toHaveBeenCalled();
  },
);

it.each(["disputed", "requirement-change"] as const)(
  "keeps the %s owner hold in place",
  async (ownerHold) => {
    const { f, command, status, port } = await correctionFixture();
    expect(
      await requestOrdinaryCorrection(command, f.digest, {
        ...port,
        jvmCorrectionStatus: () => ({ ...status, ownerHold }),
      }),
    ).toEqual({ kind: "paused", reason: "review-decision-required" });
    expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
  },
);

it("counts a reserved attempt against the correction limit even before completion", async () => {
  const { f, command, port } = await correctionFixture();
  const limit = f.profile.limits.corrections;
  const attempts = Array.from(
    { length: limit },
    (_, index) => `correction-${index}`,
  );
  expect(
    await requestOrdinaryCorrection(
      {
        ...command,
        stepGeneration: limit + 1,
        previousAttemptId: attempts.at(-1),
      },
      f.digest,
      {
        ...port,
        correctionStarts: () => ({ ...port.correctionStarts(), attempts }),
      },
    ),
  ).toEqual({ kind: "paused", reason: "correction-unavailable" });
  expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
});

it("keeps JVM correction closed without the guarded writer", async () => {
  const { f, command, port } = await correctionFixture();
  const { reserveJvmCorrection: _writer, ...unwired } = port;
  expect(await requestOrdinaryCorrection(command, f.digest, unwired)).toEqual({
    kind: "rejected",
    reason: "state-conflict",
  });
  expect(port.reserveCorrection).not.toHaveBeenCalled();
});

it("rejects at the write guard when the run advances after verification", async () => {
  const { f, command, port } = await correctionFixture();
  const result = await requestOrdinaryCorrection(command, f.digest, {
    ...port,
    step(...args) {
      f.updateRun({ version: f.run().version + 1 });
      return port.step(...args);
    },
  });
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(port.reserveJvmCorrection).toHaveBeenCalledTimes(1);
  expect(f.run().version).toBe(command.expectedVersion + 1);
  expect(port.reserveCorrection).not.toHaveBeenCalled();
});

it("retains every older review finding when a later JVM check fails", async () => {
  // given: a current failed check and allowance for a second correction
  const { f, command, status, port, record } = await correctionFixture();
  const previous = command.state.history.at(-1)!;
  const saved = savePlan({
    state: { ...command.state, revision: 0, history: [] },
    operator: command.operator,
    digest: f.digest,
    at: jvmPlanTime(0),
    plan: previous.plan,
    profile: {
      ...previous.profile,
      limits: { ...previous.profile.limits, corrections: 2 },
    },
  });
  if (saved.kind !== "saved") throw Error("No plan for a second correction");
  const approval = approvedJvmPlan(saved.state);
  const { state, planRef } = approval.command;
  const { expectedStateVersion } = approval.context;
  const sealedBuild = { ...record.attempt.jvmBuild!, planRef };
  const failedCheck = { ...record.execution.receipt, planRef };
  const prior = {
    kind: "correction-reservation",
    runId: state.runId,
    planRef,
    cardId: command.cardId,
    attemptId: "first-correction",
    originalTree: "d".repeat(40),
    sourceReceiptId: "first-blocking-review",
    sourceFindingIds: ["older-f1", "older-f2"],
    requiredFindingIds: ["older-f1", "older-f2"],
    recheckId: "first-recheck",
  };
  const retry = {
    ...command,
    state,
    planRef,
    expectedVersion: expectedStateVersion,
    failedCheck,
    stepGeneration: 2,
    previousAttemptId: prior.attemptId,
    recheckId: "second-recheck",
  };
  const apply = vi.fn<AuthorizedCorrectionPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const source = {
    ...approval.context,
    activeEffects: port.activeEffects,
    schedule: port.schedule,
    step: readyStep(2, prior.attemptId),
    priorAttempt: () => ({
      runId: state.runId,
      planRef,
      role: "correction",
      scope: "card",
      cardId: command.cardId,
      generation: 1,
      status: "completed",
      attemptId: prior.attemptId,
    }),
    currentCorrection: () => ({
      ...port.currentCorrection(),
      evidence: failedCheck,
    }),
    currentJvmCorrection: () => ({
      status: { ...status, stateVersion: expectedStateVersion },
      git: { ...f.facts, planRef },
      evidence: failedCheck,
      sealedBuild,
      currentCheckReceiptIds: [],
    }),
    checkAttempt: () => ({
      id: record.attempt.id,
      kind: "check-attempt",
      runId: state.runId,
      planRef,
      cardId: command.cardId,
      candidate: command.candidate,
      recipeId: failedCheck.recipeId,
    }),
    correctionStarts: () => ({
      ...port.correctionStarts(),
      planRef,
      attempts: [prior.attemptId],
    }),
    correctionReservation: (attemptId: string) =>
      attemptId === prior.attemptId ? prior : null,
    apply,
  } satisfies AuthorizedCorrectionPort;

  // when: a retry drops or reuses the required independent recheck
  for (const recheckId of [
    null,
    prior.recheckId,
    prior.sourceReceiptId,
    failedCheck.id,
  ]) {
    expect(
      await requestAuthorizedCorrection({ ...retry, recheckId }, source),
    ).toEqual({ kind: "rejected", reason: "invalid-recheck" });
  }
  expect(apply).not.toHaveBeenCalled();
  // then: the fresh reservation keeps the entire older finding set and the current failure
  expect((await requestAuthorizedCorrection(retry, source)).kind).toBe(
    "requested",
  );
  expect(apply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      requiredFindings: prior.requiredFindingIds,
      sourceFindingIds: [],
      earlierCorrections: [prior],
      trigger: expect.objectContaining({ evidence: failedCheck }),
    }),
  );
});
