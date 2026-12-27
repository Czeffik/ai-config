import { expect, it, vi } from "vitest";
import {
  recordOrdinaryReview,
  requestOrdinaryCorrection,
  reserveOrdinaryReview,
  type OrdinaryCorrectionPort,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import { reviewResultEvidence } from "../../../src/domain/delivery/review-result.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { readyStep, scheduling } from "../delivery/fixtures.js";
import { jvmOrdinaryReviewFixture } from "./jvm-ordinary-review-fixture.js";

function finding(
  id: string,
  priority: "must-fix" | "should-fix" | "nice-to-have",
) {
  return {
    id,
    duplicateKey: id,
    origin: "independent reviewer",
    scope: "card",
    location: "src/Main.java",
    severity: priority === "nice-to-have" ? "minor" : "major",
    priority,
    rule: "approved behavior",
    trigger: "invalid input",
    impact: "invalid value accepted",
    evidence: "input was stored",
    reproduction: "submit an invalid value",
    resolution: "reject invalid input",
  };
}

async function reviewCorrectionFixture(
  priority: "must-fix" | "should-fix" = "must-fix",
) {
  const {
    f,
    port: reviews,
    reserveRequest,
    resultRequest,
    reviewFacts,
  } = await jvmOrdinaryReviewFixture("card");
  const reservationRequest = reserveRequest();
  expect(
    await reserveOrdinaryReview(reservationRequest, f.digest, reviews),
  ).toMatchObject({ kind: "reserved" });
  expect(
    await recordOrdinaryReview(
      resultRequest([
        finding("missing-validation", priority),
        finding("wrong-error", priority),
        finding("readability", "nice-to-have"),
      ]),
      f.digest,
      reviewFacts,
      reviews,
    ),
  ).toMatchObject({ kind: "blocked" });

  const reservation = reviews.ordinaryReview(reservationRequest.attemptId)!;
  const settlement = reviews.ordinaryReviewSettlement(
    reservationRequest.attemptId,
  )!;
  const evidence = reviewResultEvidence(settlement.intent)!;
  f.updateRun({ phase: "fixing", corrections: ["card-1"] });
  const command = {
    state: f.run().state,
    digest: f.digest,
    planRef: f.owner.planRef,
    operator: f.run().state.owner,
    authority: reservationRequest.authority,
    expectedVersion: f.run().version,
    phase: "fixing",
    observedHead: f.subject.head,
    links: f.run().links,
    cardId: "card-1",
    candidate: f.subject.tree,
    review: evidence,
    failedCheck: null,
    failedAttemptId: null,
    recheckId: "independent-recheck",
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
  const port = {
    ...reviews,
    schedule: () => scheduling("fixing", [command.cardId]),
    step: readyStep(),
    correctionStarts: () => ({
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      cardId: command.cardId,
      attempts: [],
    }),
    currentCorrection: () => ({
      runId: f.owner.runId,
      cardId: command.cardId,
      head: f.subject.head,
      evidence,
    }),
    jvmCorrectionStatus: () => status,
    reserveCorrection: vi.fn<OrdinaryCorrectionPort["reserveCorrection"]>(
      async () => ({ kind: "conflict" }),
    ),
    reserveJvmCorrection: vi.fn<
      NonNullable<OrdinaryCorrectionPort["reserveJvmCorrection"]>
    >(async (intent, basis) => {
      if (
        !same(basis.run, f.run()) ||
        !same(basis.gate, f.gate()) ||
        !same(
          basis.observation.git,
          f.port.ordinaryJvmBuildFacts(f.run().subject),
        )
      )
        return { kind: "conflict" };
      f.updateRun({ version: intent.expectedVersion + 1 });
      return { kind: "recorded" };
    }),
  } satisfies OrdinaryCorrectionPort;
  return { f, port, command, status, evidence, reservation, settlement };
}

it.each(["must-fix", "should-fix"] as const)(
  "reserves a bounded correction carrying every %s finding from a settled JVM card review",
  async (priority) => {
    // given: an independent review blocked the fully checked, stopped worker
    const { f, port, command, reservation, settlement } =
      await reviewCorrectionFixture(priority);
    // when: a correction supplies a new independent recheck ID
    expect(
      await requestOrdinaryCorrection(command, f.digest, port),
    ).toMatchObject({ kind: "requested", evidenceIds: [command.review.id] });
    // then: the full settled evidence and every blocking ID reach the guarded writer
    expect(port.reserveJvmCorrection).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        requiredFindings: ["missing-validation", "wrong-error"],
        sourceFindingIds: ["missing-validation", "wrong-error"],
        recheckId: command.recheckId,
      }),
      expect.objectContaining({
        kind: "review",
        reservation,
        settlement,
        observation: expect.objectContaining({
          git: f.facts,
          evidence: command.review,
        }),
      }),
    );
    const [, basis] = port.reserveJvmCorrection.mock.calls[0]!;
    expect(Object.isFrozen(basis)).toBe(true);
    expect(port.reserveCorrection).not.toHaveBeenCalled();
  },
);

it("cannot omit the independent recheck of the blocking findings", async () => {
  // given: a settled blocker on the current subject
  const { f, port, command } = await reviewCorrectionFixture();
  // when: the correction has no recheck identity
  const result = await requestOrdinaryCorrection(
    { ...command, recheckId: null },
    f.digest,
    port,
  );
  // then: the request never reaches a reservation writer
  expect(result).toEqual({ kind: "rejected", reason: "invalid-state" });
  expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
});

it.each([
  ["the blocking review", (fixture: Fixture) => fixture.command.review.id],
  [
    "the current check",
    (fixture: Fixture) => fixture.f.record()!.execution.receipt.id,
  ],
  [
    "the approved plan review",
    (fixture: Fixture) =>
      fixture.command.state.history.at(-1)!.review!.receiptId,
  ],
] as const)(
  "rejects a recheck ID that reuses %s evidence",
  async (_label, reused) => {
    // given: a genuine blocker and an already occupied receipt ID
    const fixture = await reviewCorrectionFixture();
    const { f, port, command } = fixture;
    const previous = structuredClone({
      run: f.run(),
      gate: f.gate(),
      starts: port.correctionStarts(),
    });
    // when: the correction tries to reserve that same ID for its recheck
    const result = await requestOrdinaryCorrection(
      { ...command, recheckId: reused(fixture) },
      f.digest,
      port,
    );
    // then: both writers remain idle and the original evidence stays current
    expect(result).toEqual({ kind: "rejected", reason: "invalid-recheck" });
    expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
    expect(port.reserveCorrection).not.toHaveBeenCalled();
    expect({
      run: f.run(),
      gate: f.gate(),
      starts: port.correctionStarts(),
    }).toEqual(previous);
    // when: the owner submits a fresh ID against the same snapshot
    const corrected = await requestOrdinaryCorrection(command, f.digest, port);
    // then: the distinct recheck can be reserved without additional remediation
    expect(corrected.kind).toBe("requested");
    expect(port.reserveJvmCorrection).toHaveBeenCalledTimes(1);
  },
);

type Fixture = Awaited<ReturnType<typeof reviewCorrectionFixture>>;
const missingEvidence = [
  ["missing reservation", () => ({ ordinaryReview: () => null })],
  [
    "missing independent settlement",
    () => ({ ordinaryReviewSettlement: () => null }),
  ],
  [
    "the wrong approval at review settlement",
    ({ settlement }: Fixture) => ({
      ordinaryReviewSettlement: () => ({
        ...settlement,
        intent: { ...settlement.intent, approvalProofId: "other-approval" },
      }),
    }),
  ],
  [
    "a reviewer different from the one reserved",
    ({ reservation }: Fixture) => ({
      ordinaryReview: () => ({
        ...reservation,
        intent: { ...reservation.intent, reviewer: "replacement-reviewer" },
      }),
    }),
  ],
  [
    "a reviewer listed among the card contributors",
    ({ reservation, settlement }: Fixture) => {
      const contributors = [
        ...settlement.intent.contributors,
        {
          ...settlement.intent.contributors[0]!,
          actor: settlement.intent.assignment.reviewer,
          attemptId: "another-contribution",
        },
      ];
      return {
        ordinaryReview: () => ({
          ...reservation,
          intent: { ...reservation.intent, contributors },
        }),
        ordinaryReviewSettlement: () => ({
          ...settlement,
          intent: { ...settlement.intent, contributors },
        }),
      };
    },
  ],
  [
    "a review outcome routed to an owner hold",
    ({ settlement }: Fixture) => ({
      ordinaryReviewSettlement: () => ({
        ...settlement,
        intent: { ...settlement.intent, disposition: "pause" as const },
      }),
    }),
  ],
  [
    "a review recorded after the current run version",
    ({ settlement }: Fixture) => ({
      ordinaryReviewSettlement: () => ({
        ...settlement,
        recordedVersion: settlement.recordedVersion + 1,
      }),
    }),
  ],
  ["a missing check record", () => ({ ordinaryCheckRecord: () => null })],
  ["a missing check reservation", () => ({ ordinaryCheckAttempt: () => null })],
  [
    "a check result replaced after review",
    ({ f }: Fixture) => ({
      ordinaryCheckRecord: () => {
        const record = f.record()!;
        return { ...record, recordedVersion: record.recordedVersion + 1 };
      },
    }),
  ],
  [
    "a changed Git version source for the same tree and head",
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
    "a different current blocker",
    ({ port }: Fixture) => ({
      currentCorrection: () => {
        const current = port.currentCorrection();
        return {
          ...current,
          evidence: { ...current.evidence, id: "superseding-review" },
        };
      },
    }),
  ],
] satisfies readonly (readonly [
  string,
  (fixture: Fixture) => Partial<OrdinaryCorrectionPort>,
])[];

it.each(missingEvidence)(
  "rejects a JVM review correction with %s",
  async (_label, change) => {
    // given: one missing or changed observation of a settled blocker
    const fixture = await reviewCorrectionFixture();
    const { f, port, command } = fixture;
    // when: a correction is requested against that blocker
    const result = await requestOrdinaryCorrection(command, f.digest, {
      ...port,
      ...change(fixture),
    });
    // then: neither writer receives a reservation
    expect(result.kind).toBe("rejected");
    expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
    expect(port.reserveCorrection).not.toHaveBeenCalled();
  },
);

it("does not reserve a correction against an incomplete copy of the settled findings", async () => {
  // given: the command omits one blocking finding while keeping the review identity
  const { f, port, command } = await reviewCorrectionFixture();
  const review = {
    ...command.review,
    findings: command.review.findings.slice(1),
  };
  // when: the caller requests a correction
  const result = await requestOrdinaryCorrection(
    { ...command, review },
    f.digest,
    port,
  );
  // then: the independent review evidence takes precedence
  expect(result.kind).toBe("rejected");
  expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
});

it.each(["disputed", "requirement-change"] as const)(
  "holds the settled JVM blocker for an owner decision when %s",
  async (ownerHold) => {
    // given: the current run records an owner hold on a genuine blocker
    const { f, port, command, status } = await reviewCorrectionFixture();
    // when: a correction is requested while that hold is still recorded
    const result = await requestOrdinaryCorrection(command, f.digest, {
      ...port,
      jvmCorrectionStatus: () => ({ ...status, ownerHold }),
    });
    // then: no correction reservation advances the run
    expect(result).toEqual({
      kind: "paused",
      reason: "review-decision-required",
    });
    expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
  },
);

it("pauses a JVM review correction when the verified allowance is exhausted", async () => {
  // given: the independently loaded correction count reaches the approved limit
  const { f, port, command, status } = await reviewCorrectionFixture();
  const completed = f.profile.limits.corrections;
  // when: the caller requests another reservation at that count
  const result = await requestOrdinaryCorrection(
    { ...command, completed },
    f.digest,
    { ...port, jvmCorrectionStatus: () => ({ ...status, completed }) },
  );
  // then: the approved bound keeps the writer idle
  expect(result).toEqual({ kind: "paused", reason: "correction-unavailable" });
  expect(port.reserveJvmCorrection).not.toHaveBeenCalled();
});

it("keeps a JVM review correction closed without its guarded writer", async () => {
  // given: a genuine blocker and an adapter without JVM correction writes
  const { f, port, command } = await reviewCorrectionFixture();
  const { reserveJvmCorrection: _writer, ...unwired } = port;
  // when: a correction would otherwise be eligible
  const result = await requestOrdinaryCorrection(command, f.digest, unwired);
  // then: the legacy writer never receives substitute authority
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(port.reserveCorrection).not.toHaveBeenCalled();
});

it("supplies the frozen Git observation to the guarded writer when custody changes", async () => {
  // given: a settled blocker with a current Git observation at admission
  const { f, port, command } = await reviewCorrectionFixture();
  // when: the Git observation becomes unavailable before the write
  const result = await requestOrdinaryCorrection(command, f.digest, {
    ...port,
    step(...args) {
      f.port.ordinaryJvmBuildFacts.mockReturnValue(null);
      return port.step(...args);
    },
  });
  // then: the guard rejects and never advances the run
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(port.reserveJvmCorrection).toHaveBeenCalledTimes(1);
  expect(f.run().version).toBe(command.expectedVersion);
});
