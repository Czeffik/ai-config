import { expect, it, vi } from "vitest";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import { reserveAuthorized } from "../../../src/domain/delivery/authorization.js";
import {
  decideRoleLaunch,
  type OrdinaryJvmRoleLookup,
} from "../../../src/domain/coordination/roles.js";
import {
  type ModelAssignment,
  type Owner,
} from "../../../src/domain/coordination/identity.js";
import {
  requestOrdinaryCorrection,
  reserveOrdinaryReview,
  type OrdinaryCorrectionPort,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import {
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { readyStep, scheduling } from "../delivery/fixtures.js";
import { jvmClaimHistoryFixture } from "../delivery/jvm-claim-fixture.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";
import { jvmOrdinaryReviewFixture } from "./jvm-ordinary-review-fixture.js";

type Launch = Parameters<typeof decideRoleLaunch>[0];
type Facts = NonNullable<Parameters<typeof decideRoleLaunch>[1]>;
type Approval = Extract<Facts["approval"], { intent: unknown }>;
type CurrentRole = NonNullable<
  ReturnType<OrdinaryJvmRoleLookup["ordinaryJvmRole"]>
>;

function launchFixture(
  approval: Approval,
  owner: Owner,
  version: number,
  settings: ModelAssignment["requested"],
  overrides: Partial<ModelAssignment> = {},
) {
  const { intent } = approval;
  const reviewing = approval.kind === "ordinary-review";
  const worktree = {
    ...owner,
    id: "role-worktree",
    claimId: "role-claim",
    generation: intent.step.generation,
    attemptId: intent.attemptId,
    path: "/fixture/role",
    ref: "role-view",
    access: reviewing ? ("read" as const) : ("write" as const),
    head: intent.observedHead,
  };
  const assignment: ModelAssignment = {
    ...owner,
    id: "assignment",
    attemptId: intent.attemptId,
    generation: intent.step.generation,
    profileId: intent.state.history.at(-1)!.profile.id,
    role: "implementer",
    scope: { kind: "card", cardId: "card-2" },
    actor: "role-actor",
    sessionId: "role-session",
    requested: settings,
    worktree,
    files: ["src/**"],
    input: intent.observedHead,
    reviewId: null,
    toolPolicy: "restricted-v1",
    ...overrides,
  };
  const launch: Launch = {
    assignment,
    expectedVersion: version,
    reservationId: "effect-reservation",
    observedHead: intent.observedHead,
    environment: {
      assignmentId: assignment.id,
      worktree,
      settings,
      input: assignment.input,
      mode: "isolated",
      gitWrite: false,
      stateWrite: false,
      restricted: true,
    },
  };
  const facts: Facts = {
    approval,
    assignment,
    registered: worktree,
    stateVersion: version,
    effectSlot: null,
    planReviewId: intent.planReviewId,
    approvalProofId: intent.approvalProofId,
  };
  const current: CurrentRole = {
    owner,
    approval,
    state: intent.state,
    links: intent.links,
    version,
    phase: intent.phase,
    status: "reserved",
    liveRole: "none",
    checkerEffect: null,
    refEffect: null,
    ownerHold: null,
  };
  const task = {
    ...owner,
    ref: intent.state.history.at(-1)!.profile.target.branch,
    version,
    head: intent.observedHead,
    clean: true,
  };
  return { launch, facts, current, task };
}

async function deliveryFixture() {
  const f = jvmClaimHistoryFixture();
  const reserve = f.reservePort.apply;
  expect(
    await reserveAuthorized(f.request, {
      ...f.reservePort,
      apply: reserve,
      integration: f.integration,
      jvmCardProof: () => f.proof,
    }),
  ).toMatchObject({ kind: "reserved" });
  const intent = reserve.mock.calls[0]![0];
  const advance = f.request.expectedVersion + 3;
  const { state, digest, planRef } = f.request;
  const owner = { runId: state.runId, repository: state.repository, planRef };
  const fixture = launchFixture(
    { kind: "delivery", intent },
    owner,
    advance,
    f.active.profile.roles.implementer,
  );
  const approval = f.approval.currentApproval;
  const lookup = {
    ...jvmOrdinaryChecks().port,
    digest,
    authority: () => intent.authority,
    readCurrentApproval: vi.fn(() => ({
      ...approval,
      facts: {
        ...approval.facts,
        review: { ...approval.facts.review, stateVersion: advance },
      },
    })),
    ordinaryJvmRole: vi.fn(() => fixture.current),
    jvmTaskHead: vi.fn(() => fixture.task),
    integration: f.integration,
    jvmCardProof: vi.fn(() => f.proof),
  } satisfies OrdinaryJvmRoleLookup;
  return { ...fixture, lookup };
}

async function correctionFixture() {
  const f = jvmOrdinaryChecks();
  const { owner, subject, port, digest } = f;
  expect(await reserveOrdinaryCheck(f.request(), digest, port)).toMatchObject({
    kind: "reserved",
  });
  expect(
    await recordOrdinaryCheck(f.observe(false), port, digest),
  ).toMatchObject({
    kind: "recorded",
  });
  const record = f.record()!;
  const receipt = record.execution.receipt;
  f.updateRun({ phase: "fixing", corrections: [subject.origin.cardId] });
  const { state, version, links } = f.run();
  const cardId = subject.origin.cardId;
  const command = {
    state,
    digest,
    planRef: owner.planRef,
    operator: state.owner,
    authority: f.request().authority,
    expectedVersion: version,
    phase: "fixing",
    observedHead: subject.head,
    links,
    cardId,
    candidate: subject.tree,
    review: null,
    failedCheck: receipt,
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
    stateVersion: version,
    completed: command.completed,
    started: command.started,
    spentUsd: command.spentUsd,
    ownerHold: null,
  };
  const reserve = vi.fn<
    NonNullable<OrdinaryCorrectionPort["reserveJvmCorrection"]>
  >(async () => ({ kind: "recorded" }));
  expect(
    await requestOrdinaryCorrection(command, digest, {
      ...port,
      activeEffects: () => [],
      schedule: () => scheduling("fixing", [cardId]),
      step: readyStep(),
      correctionStarts: () => ({
        runId: owner.runId,
        planRef: owner.planRef,
        cardId,
        attempts: [],
      }),
      currentCorrection: () => ({
        runId: owner.runId,
        cardId,
        head: subject.head,
        evidence: receipt,
      }),
      jvmCorrectionStatus: () => status,
      reserveCorrection: async () => ({ kind: "conflict" }),
      reserveJvmCorrection: reserve,
    }),
  ).toMatchObject({ kind: "requested" });
  const [intent, basis] = reserve.mock.calls[0]!;
  f.updateRun({ version: version + 2 });
  const fixture = launchFixture(
    { kind: "correction", intent },
    owner,
    f.run().version,
    intent.state.history.at(-1)!.profile.roles.implementer,
    { role: "correction", scope: { kind: "card", cardId } },
  );
  const correction = {
    ...basis.observation,
    status: {
      ...status,
      started: status.started + 1,
      stateVersion: f.run().version,
    },
  };
  const lookup = {
    ...port,
    digest,
    ordinaryJvmRole: vi.fn(() => fixture.current),
    jvmTaskHead: vi.fn(() => fixture.task),
    currentJvmCorrection: vi.fn(() => correction),
  } satisfies OrdinaryJvmRoleLookup;
  return { ...fixture, correction, lookup };
}

async function reviewFixture(scope: "card" | "stage") {
  const f = await jvmOrdinaryReviewFixture(scope);
  const request = f.reserveRequest();
  expect(
    await reserveOrdinaryReview(request, f.f.digest, f.port),
  ).toMatchObject({
    kind: "reserved",
  });
  const stored = f.port.ordinaryReview(request.attemptId)!;
  const { intent } = stored;
  const fixture = launchFixture(
    { kind: "ordinary-review", ...stored },
    f.f.owner,
    f.f.run().version,
    intent.state.history.at(-1)!.profile.roles.reviewer,
    {
      id: intent.assignmentId,
      scope: intent.scope,
      role: "reviewer",
      actor: intent.reviewer,
      input: intent.candidate,
      files: [],
      reviewId: f.current().reviewId,
      reviewSubject: {
        worker: intent.worker,
        head: intent.observedHead,
        ref: intent.candidateRef,
        claimId: intent.reservation?.claimId ?? null,
        generation: intent.reservation?.generation ?? null,
        workerAttemptId: intent.workerAttemptId,
      },
    },
  );
  return {
    ...fixture,
    facts: {
      ...fixture.facts,
      ordinaryCheck: { run: f.f.run(), gate: f.f.gate() },
    },
    git: f.facts,
    lookup: {
      ...f.port,
      digest: f.f.digest,
      ordinaryJvmRole: vi.fn(() => fixture.current),
      jvmTaskHead: vi.fn(() => fixture.task),
    } satisfies OrdinaryJvmRoleLookup,
  };
}

function decide(
  { launch, facts, lookup }: Awaited<ReturnType<typeof deliveryFixture>>,
  source?: Partial<OrdinaryJvmRoleLookup>,
) {
  return decideRoleLaunch(launch, facts, undefined, { ...lookup, ...source });
}

const rejected = { kind: "rejected", reason: "launch-unverified" };

it("requires a trusted lookup and fresh authority for an earlier JVM delivery reservation", async () => {
  // given: a legitimate durable reservation and several subsequent run updates
  const fixture = await deliveryFixture();
  // when: evaluating the exact role with and without independent custody
  expect(decideRoleLaunch(fixture.launch, fixture.facts)).toMatchObject(
    rejected,
  );
  const raw = { ...fixture.launch, ...fixture.lookup };
  expect(decideRoleLaunch(raw, fixture.facts)).toMatchObject(rejected);
  expect(decide(fixture)).toMatchObject({
    kind: "eligible",
    verifiedJvm: fixture.current,
    reservation: { expectedVersion: fixture.current.version },
  });
  // then: the approval and prior direct-child proof were actually read
  expect(fixture.lookup.readCurrentApproval).toHaveBeenCalledTimes(1);
  expect(fixture.lookup.jvmCardProof).toHaveBeenCalledTimes(1);
});

it("rejects model start through the legacy effect entry point for a verified JVM role", async () => {
  const fixture = await deliveryFixture();
  const decision = decide(fixture);
  if (decision.kind !== "eligible") throw Error("No JVM model reservation");
  const { reservation } = decision;
  expect(reservation.target.jvmModel).toBe(true);
  const authority = {
    owner: reservation.owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "lease",
    until: 10,
  };
  const expectedVersion = reservation.expectedVersion + 1;
  const apply = vi.fn(async () => "recorded" as const);
  expect(
    await recordEffect(
      {
        kind: "start",
        expectedVersion,
        reservation,
        authority,
        now: 1,
        observation: null,
      },
      {
        version: expectedVersion,
        reservation,
        state: "reserved",
        slot: { reservation, state: "reserved" },
        authority,
      },
      { apply },
    ),
  ).toEqual({ kind: "rejected", reason: "jvm-model-start-unqualified" });
  expect(apply).not.toHaveBeenCalled();
});

it.each([
  ["a missing history proof", { jvmCardProof: () => null }],
  ["a missing task observation", { jvmTaskHead: () => null }],
  ["a missing approval", { readCurrentApproval: () => null }],
  ["a missing reservation", { ordinaryJvmRole: () => null }],
  ["a missing authenticated actor", { authority: () => null }],
] as const)("refuses JVM delivery with %s", async (_reason, overrides) => {
  // given: one missing trusted fact for an otherwise valid reservation
  const fixture = await deliveryFixture();
  // when / then: the role cannot obtain a model effect reservation
  expect(decide(fixture, overrides)).toMatchObject(rejected);
});

it("refuses an unchanged approval observed at a later run version", async () => {
  // given: a concurrent writer advanced the approval read but left the plan intact
  const fixture = await deliveryFixture();
  const approval = fixture.lookup.readCurrentApproval();
  // when / then: the older effect snapshot cannot use the newer approval
  expect(
    decide(fixture, {
      readCurrentApproval: () => ({
        ...approval,
        facts: {
          ...approval.facts,
          review: {
            ...approval.facts.review,
            stateVersion: fixture.current.version + 1,
          },
        },
      }),
    }),
  ).toMatchObject(rejected);
});

it("refuses an altered reservation or an active hold at the observed version", async () => {
  // given: independent snapshots for the same attempt that disagree with the launch
  const fixture = await deliveryFixture();
  const { current } = fixture;
  if (current.approval.kind !== "delivery")
    throw Error("No delivery reservation");
  const intent = current.approval.intent;
  const changed: CurrentRole[] = [
    {
      ...current,
      approval: {
        kind: "delivery",
        intent: { ...intent, observedHead: "f".repeat(40) },
      },
    },
    {
      ...current,
      state: { ...current.state, revision: current.state.revision + 1 },
    },
    { ...current, status: "running" },
    { ...current, liveRole: "uncertain" },
    { ...current, ownerHold: "disputed" },
  ];
  // when / then: each mismatch independently denies eligibility
  for (const role of changed)
    expect(decide(fixture, { ordinaryJvmRole: () => role })).toMatchObject(
      rejected,
    );
});

it.each(["card", "stage"] as const)(
  "rebuilds the actual JVM %s check proof for reviewer admission",
  async (scope) => {
    // given: the exact reserved independent reviewer and complete checker settlement
    const f = await reviewFixture(scope);
    const run = (source: OrdinaryJvmRoleLookup = f.lookup) =>
      decideRoleLaunch(f.launch, f.facts, undefined, source);
    // when: independently loading the approval, Git, and check records
    expect(run()).toMatchObject({ kind: "eligible" });
    // then: missing trusted reads and changed build metadata each block admission
    expect(
      run({ ...f.lookup, ordinaryJvmBuildFacts: () => null }),
    ).toMatchObject(rejected);
    expect(run({ ...f.lookup, ordinaryCheckRecord: () => null })).toMatchObject(
      rejected,
    );
    expect(
      run({
        ...f.lookup,
        ordinaryJvmBuildFacts: () => ({
          ...f.git,
          source: {
            ...f.git.source,
            revisionCount: f.git.source.revisionCount + 1,
          },
        }),
      }),
    ).toMatchObject(rejected);
    if (scope === "card") {
      expect(run({ ...f.lookup, workerExit: () => null })).toMatchObject(
        rejected,
      );
    } else {
      expect(run({ ...f.lookup, jvmCardProof: () => null })).toMatchObject(
        rejected,
      );
      const movedHead = "f".repeat(40);
      expect(
        run({
          ...f.lookup,
          ordinaryJvmBuildFacts: () => ({
            ...f.git,
            head: movedHead,
            source: {
              ...f.git.source,
              revision: movedHead,
              abbreviatedRevision: "fffffff",
            },
          }),
        }),
      ).toMatchObject(rejected);
    }
  },
);

it("admits a reserved JVM correction only with its current independently verified trigger", async () => {
  // given: a failed check and its authorized, durably reserved correction
  const f = await correctionFixture();
  const run = (source: OrdinaryJvmRoleLookup = f.lookup) =>
    decideRoleLaunch(f.launch, f.facts, undefined, source);
  // when: evaluating the exact isolated correction role
  expect(run()).toMatchObject({ kind: "eligible" });
  expect(f.lookup.currentJvmCorrection).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      trigger: { kind: "check", attemptId: f.correction.evidence.attemptId },
    }),
  );
  // then: a missing settlement, new owner hold, or changed build facts block it
  expect(run({ ...f.lookup, currentJvmCorrection: () => null })).toMatchObject(
    rejected,
  );
  expect(
    run({
      ...f.lookup,
      currentJvmCorrection: () => ({
        ...f.correction,
        status: { ...f.correction.status, ownerHold: "requirement-change" },
      }),
    }),
  ).toMatchObject(rejected);
  expect(
    run({
      ...f.lookup,
      currentJvmCorrection: () => ({
        ...f.correction,
        git: {
          ...f.correction.git,
          source: { ...f.correction.git.source, revisionCount: 1 },
        },
      }),
    }),
  ).toMatchObject(rejected);
});
