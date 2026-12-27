import { expect, it, vi } from "vitest";
import {
  decideStageCheckRetry,
  decideStageConflictRecovery,
  decideSyncCheck,
  decideSyncCommit,
  decideSyncHead,
  decideSyncPreview,
  decideSyncReview,
  recordSyncReview,
  refreshedSyncStageCandidate,
  reserveSyncCommit,
  type SyncReviewPort,
} from "../../../src/domain/conflicts/sync.js";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import {
  decideRoleCompletion,
  decideRoleLaunch,
  reserveJvmSyncReviewLaunch,
  type JvmSyncReviewLaunchLookup,
  type JvmSyncReviewLaunchPort,
} from "../../../src/domain/coordination/roles.js";
import { same } from "../../../src/domain/coordination/identity.js";
import type { JvmBuildFacts } from "../../../src/domain/evidence.js";
import { approvedJvmPlan } from "../../fixtures/jvm-approval.js";
import { port as f7aFacts } from "../review/fixtures.js";
import {
  jvmSyncFixture,
  mergeCommit,
  syncReviewer,
} from "./jvm-sync-fixture.js";

type SyncFixture = ReturnType<typeof jvmSyncFixture>;
type ApprovedReview = Extract<
  ReturnType<typeof decideSyncReview>,
  { kind: "eligible" }
>;
type CurrentReview = NonNullable<
  ReturnType<JvmSyncReviewLaunchLookup["currentJvmSyncReview"]>
>;

function launchSyncReview(fixture: SyncFixture, review: ApprovedReview) {
  const { approval } = review;
  const { assignment, binding } = approval;
  const version = review.expected.version + 1;
  const environment = {
    assignmentId: assignment.id,
    worktree: assignment.worktree,
    settings: assignment.requested,
    input: assignment.input,
    mode: "isolated" as const,
    gitWrite: false,
    stateWrite: false,
    restricted: true,
  };
  const launch = {
    assignment,
    expectedVersion: version,
    reservationId: `model-${assignment.attemptId}`,
    observedHead: binding.taskHead,
    environment,
  };
  const facts = {
    assignment,
    approval,
    registered: assignment.worktree,
    stateVersion: version,
    effectSlot: null,
    sync: binding,
    stageCheckGate: review.expected.stageCheckGate,
    approvalProofId: approval.approvalProofId,
    planReviewId: approval.planReviewId,
  };
  const current: CurrentReview = {
    owner: fixture.owner,
    state: fixture.request.plan.state,
    approval,
    registered: assignment.worktree,
    environment,
    reservedVersion: version,
    version,
    status: "reserved",
    liveRole: "none",
    checkerEffect: null,
    refEffect: null,
    ownerHold: null,
    effectSlot: null,
    sync: binding,
    sessionsStarted: review.expected.sessionsStarted + 1,
    spentUsd: review.expected.spentUsd,
  };
  fixture.readApprovalAt(version);
  const source = {
    ...fixture.source,
    digest: fixture.request.plan.digest,
    currentJvmSyncReview: vi.fn(() => current),
    readCurrentApproval: vi.fn(fixture.source.readCurrentApproval),
    syncJvmBuildFacts: vi.fn(fixture.source.syncJvmBuildFacts),
    syncCheck: vi.fn(fixture.source.syncCheck),
    stageCheckGate: vi.fn(fixture.source.stageCheckGate),
  };
  return { launch, facts, current, source };
}

async function scheduledPreSyncLaunch() {
  const fixture = jvmSyncFixture();
  const { facts, checkCommand, preBuild, request, source } = fixture;
  const check = decideSyncCheck(checkCommand, facts, source);
  if (check.kind !== "eligible") throw Error("No pre-sync check");
  const checked = await fixture.settleCheck(
    check.attempt,
    check.stageCheckGate,
    preBuild,
    facts,
  );
  const review = decideSyncReview(
    {
      request,
      purpose: "pre-sync",
      expectedVersion: checked.stateVersion,
      assignment: syncReviewer(facts.candidate, fixture, "pre-launch"),
    },
    checked,
    source,
  );
  if (review.kind !== "eligible") throw Error("No pre-sync reviewer");
  return launchSyncReview(fixture, review);
}

async function expectNoModelStart(
  reservation: Extract<
    ReturnType<typeof decideRoleLaunch>,
    { kind: "eligible" }
  >["reservation"],
  facts: ReturnType<typeof launchSyncReview>["facts"],
) {
  const authority = {
    owner: reservation.owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "lease",
    until: 10,
  };
  const version = reservation.expectedVersion + 1;
  const apply = vi.fn(async () => "recorded" as const);
  expect(
    await recordEffect(
      {
        kind: "start",
        reservation,
        expectedVersion: version,
        authority,
        now: 1,
        observation: null,
      },
      {
        version,
        reservation,
        state: "reserved",
        slot: { reservation, state: "reserved" },
        authority,
        sync: facts.sync,
        stageCheckGate: facts.stageCheckGate,
      },
      { apply },
    ),
  ).toEqual({ kind: "rejected", reason: "jvm-model-start-unqualified" });
  expect(apply).not.toHaveBeenCalled();
}

it("requires an approval from the independently observed sync state version", () => {
  const { command, currentApproval } = approvedJvmPlan();
  const approved = command.state.history.at(-1)!;
  const branch = {
    repository: command.repository,
    taskRef: "refs/heads/task",
    taskHead: command.head,
    mainRef: "refs/heads/main",
    mainTip: approved.profile.target.mainTip,
  };
  const { repository: _repository, head: _head, ...plan } = command;
  const request = {
    plan,
    branch,
    links: [],
    planTaskIntent: approved.plan.goal,
  };
  const facts = {
    ...branch,
    preview: null,
    ancestors: null,
    stateVersion: currentApproval.facts.review.stateVersion,
    conflictsStarted: 0,
    sessionsStarted: 0,
    spentUsd: "0",
    uncertain: false,
  };
  const readCurrentApproval = vi.fn((_runId: string) => currentApproval);
  const source = { readCurrentApproval, integration: vi.fn() };

  expect(decideSyncPreview(request, facts, {})).toMatchObject({
    kind: "rejected",
    reason: "sync-not-approved",
  });
  expect(
    decideSyncPreview(
      request,
      { ...facts, stateVersion: facts.stateVersion - 1 },
      source,
    ),
  ).toMatchObject({ kind: "rejected", reason: "sync-not-approved" });
  expect(decideSyncPreview(request, facts, source)).toEqual({
    kind: "up-to-date",
  });
  expect(readCurrentApproval.mock.calls).toEqual([
    [command.state.runId],
    [command.state.runId],
  ]);
  expect(source.integration).not.toHaveBeenCalled();
});

it("requires exact current Git facts before reserving a pre-sync attempt and its review", async () => {
  const fixture = jvmSyncFixture();
  const { checkCommand, facts, preBuild, source } = fixture;
  const gitRead = vi.fn(source.syncJvmBuildFacts);
  const port = { ...source, syncJvmBuildFacts: gitRead };
  fixture.readApprovalAt(facts.stateVersion + 1);
  expect(decideSyncCheck(checkCommand, facts, port)).toMatchObject({
    kind: "rejected",
    reason: "sync-not-approved",
  });
  expect(gitRead).not.toHaveBeenCalled();
  fixture.readApprovalAt(facts.stateVersion);
  const { syncJvmBuildFacts: _missingGitRead, ...approvalOnly } = source;
  expect(decideSyncCheck(checkCommand, facts, approvalOnly)).toMatchObject({
    kind: "rejected",
    reason: "sync-check-attempt-unverified",
  });
  fixture.readBuild({ ...preBuild, tree: "0".repeat(40) });
  expect(decideSyncCheck(checkCommand, facts, source)).toMatchObject({
    kind: "rejected",
    reason: "sync-check-attempt-unverified",
  });
  fixture.readBuild(preBuild);
  const check = decideSyncCheck(checkCommand, facts, port);
  expect(check).toMatchObject({
    kind: "eligible",
    attempt: { jvmBuild: preBuild },
    verifiedApproval: {
      state: fixture.request.plan.state,
      stateVersion: facts.stateVersion,
    },
  });
  if (check.kind !== "eligible") throw Error("No pre-sync attempt");
  expect(Object.isFrozen(check.attempt.jvmBuild)).toBe(true);
  expect(gitRead).toHaveBeenLastCalledWith(check.attempt.subject);
  const checked = await fixture.settleCheck(
    check.attempt,
    check.stageCheckGate,
    preBuild,
    facts,
  );
  const review = {
    request: fixture.request,
    purpose: "pre-sync" as const,
    expectedVersion: checked.stateVersion,
    assignment: syncReviewer(facts.candidate, fixture, "pre"),
  };
  fixture.readBuild({
    ...preBuild,
    source: { ...preBuild.source, revisionCount: 23 },
  });
  expect(decideSyncReview(review, checked, source)).toMatchObject({
    kind: "rejected",
    reason: "sync-checks-unverified",
  });
  fixture.readBuild(preBuild);
  fixture.readApprovalAt(facts.stateVersion);
  expect(decideSyncReview(review, checked, source)).toMatchObject({
    kind: "rejected",
    reason: "sync-not-approved",
  });
  fixture.readApprovalAt(checked.stateVersion);
  const scheduled = decideSyncReview(review, checked, source);
  expect(scheduled).toMatchObject({
    kind: "eligible",
    expected: {
      verifiedApproval: {
        state: fixture.request.plan.state,
        stateVersion: checked.stateVersion,
      },
    },
    approval: { stageReview: { subject: check.attempt.subject } },
  });
  if (scheduled.kind !== "eligible") throw Error("No pre-sync reviewer");
  const launch = launchSyncReview(fixture, scheduled);
  const decision = decideRoleLaunch(
    launch.launch,
    launch.facts,
    undefined,
    undefined,
    launch.source,
  );
  expect(decision.kind).toBe("eligible");
  expect(decision).toMatchObject({
    reservation: {
      expectedVersion: checked.stateVersion + 1,
      target: {
        assignment: review.assignment,
        stageReview: scheduled.approval.stageReview,
        jvmModel: true,
      },
    },
    verifiedJvmSyncReview: { current: launch.current, git: preBuild },
  });
  expect(launch.source.currentJvmSyncReview).toHaveBeenCalledExactlyOnceWith(
    fixture.owner,
    review.assignment.attemptId,
  );
  expect(launch.source.readCurrentApproval).toHaveBeenCalledExactlyOnceWith(
    fixture.owner.runId,
  );
  expect(launch.source.syncJvmBuildFacts).toHaveBeenCalledExactlyOnceWith(
    check.attempt.subject,
  );
  expect(launch.source.syncCheck).toHaveBeenCalledExactlyOnceWith(
    check.attempt.id,
  );
  if (decision.kind !== "eligible")
    throw Error("No reviewer effect reservation");
  expect(Object.isFrozen(decision.verifiedJvmSyncReview)).toBe(true);
  await expectNoModelStart(decision.reservation, launch.facts);
});

type ScheduledLaunch = Awaited<ReturnType<typeof scheduledPreSyncLaunch>>;
type LaunchLookupChange = (
  f: ScheduledLaunch,
) => Partial<JvmSyncReviewLaunchLookup>;

it.each<[string, LaunchLookupChange]>([
  [
    "the held reservation is absent",
    () => ({ currentJvmSyncReview: () => null }),
  ],
  [
    "the role is already running",
    ({ current }) => ({
      currentJvmSyncReview: () => ({ ...current, status: "running" }),
    }),
  ],
  [
    "an owner hold was recorded",
    ({ current }) => ({
      currentJvmSyncReview: () => ({ ...current, ownerHold: "owner-decision" }),
    }),
  ],
  [
    "the reservation version advanced",
    ({ current }) => ({
      currentJvmSyncReview: () => ({
        ...current,
        version: current.version + 1,
      }),
    }),
  ],
  [
    "worktree custody changed",
    ({ current }) => ({
      currentJvmSyncReview: () => ({
        ...current,
        registered: { ...current.registered, path: "/fixture/another-view" },
      }),
    }),
  ],
  [
    "the effective settings changed",
    ({ current }) => ({
      currentJvmSyncReview: () => ({
        ...current,
        environment: {
          ...current.environment,
          settings: {
            ...current.environment.settings,
            model: "different-model",
          },
        },
      }),
    }),
  ],
  [
    "the spend is unknown",
    ({ current }) => ({
      currentJvmSyncReview: () => ({ ...current, spentUsd: null }),
    }),
  ],
  [
    "the pin changed",
    ({ current }) => ({
      currentJvmSyncReview: () => ({
        ...current,
        sync: { ...current.sync, targetPinId: "different-pin" },
      }),
    }),
  ],
  ["approval is missing", () => ({ readCurrentApproval: () => null })],
  [
    "approval was read at the scheduling version",
    ({ source }) => ({
      readCurrentApproval: (id) => {
        const current = source.readCurrentApproval(id)!;
        return {
          ...current,
          facts: {
            ...current.facts,
            review: {
              ...current.facts.review,
              stateVersion: current.facts.review.stateVersion - 1,
            },
          },
        };
      },
    }),
  ],
  ["Git build facts are absent", () => ({ syncJvmBuildFacts: () => null })],
  [
    "Git source metadata changed for the same tree",
    ({ source }) => ({
      syncJvmBuildFacts: () => {
        const build = source.syncJvmBuildFacts()!;
        return {
          ...build,
          source: {
            ...build.source,
            revisionCount: build.source.revisionCount + 1,
          },
        };
      },
    }),
  ],
  ["the stage gate disappeared", () => ({ stageCheckGate: () => null })],
  ["the check settlement disappeared", () => ({ syncCheck: () => null })],
  [
    "the exact check settlement changed",
    ({ source }) => ({
      syncCheck: (id) => {
        const record = source.syncCheck(id)!;
        return {
          ...record,
          execution: { ...record.execution, id: "another-exit" },
        };
      },
    }),
  ],
])("cannot reserve a JVM sync reviewer when %s", async (_label, substitute) => {
  const f = await scheduledPreSyncLaunch();
  const apply = vi.fn<JvmSyncReviewLaunchPort["apply"]>(async () => "recorded");
  const original = structuredClone(f.facts);

  expect(
    await reserveJvmSyncReviewLaunch(
      f.launch,
      f.facts,
      { ...f.source, ...substitute(f) },
      { apply },
    ),
  ).toEqual({ kind: "rejected", reason: "launch-unverified" });
  expect(apply).not.toHaveBeenCalled();
  expect(f.facts).toEqual(original);
});

it("checks the reserved JVM reviewer again under the write guard", async () => {
  const { launch, facts, source } = await scheduledPreSyncLaunch();
  expect(decideRoleLaunch(launch, facts)).toEqual({
    kind: "rejected",
    reason: "launch-unverified",
  });
  const held: unknown[] = [];
  const apply = vi.fn<JvmSyncReviewLaunchPort["apply"]>(async (intent) => {
    const currentGit = source.syncJvmBuildFacts()!;
    source.syncJvmBuildFacts.mockReturnValueOnce(null);
    const reread = decideRoleLaunch(
      launch,
      facts,
      undefined,
      undefined,
      source,
    );
    expect(intent.verifiedJvmSyncReview.git).toEqual(currentGit);
    if (!same(reread, intent)) return "conflict";
    held.push(intent.reservation);
    return "recorded";
  });
  expect(
    await reserveJvmSyncReviewLaunch(launch, facts, source, { apply }),
  ).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(held).toEqual([]);
});

it("lets only one writer reserve the held JVM sync reviewer", async () => {
  const { launch, facts, source } = await scheduledPreSyncLaunch();
  let effectSlot: CurrentReview["effectSlot"] = null;
  const apply = vi.fn<JvmSyncReviewLaunchPort["apply"]>(async (intent) => {
    await Promise.resolve();
    const runnable = {
      ...source,
      currentJvmSyncReview: () => ({
        ...source.currentJvmSyncReview(),
        effectSlot,
      }),
    };
    const reread = decideRoleLaunch(
      { ...launch, reservationId: intent.reservation.id },
      facts,
      undefined,
      undefined,
      runnable,
    );
    if (!same(intent, reread)) return "conflict";
    effectSlot = { reservation: intent.reservation, state: "reserved" };
    return "recorded";
  });
  const results = await Promise.all([
    reserveJvmSyncReviewLaunch(launch, facts, source, { apply }),
    reserveJvmSyncReviewLaunch(
      { ...launch, reservationId: "competing-reservation" },
      facts,
      source,
      { apply },
    ),
  ]);
  expect(results.map(({ kind }) => kind)).toEqual(["reserved", "rejected"]);
  expect(results[1]).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(apply).toHaveBeenCalledTimes(2);
  expect(effectSlot).toMatchObject({
    state: "reserved",
    reservation: { id: launch.reservationId, target: { jvmModel: true } },
  });
});

it("binds the post-sync seal to the recorded merge and replaces it on a renewed pin", async () => {
  const fixture = jvmSyncFixture();
  const { source, facts, request, preBuild, checkCommand } = fixture;
  const preCheck = decideSyncCheck(checkCommand, facts, source);
  if (preCheck.kind !== "eligible") throw Error("No pre-sync check");
  const checked = await fixture.settleCheck(
    preCheck.attempt,
    preCheck.stageCheckGate,
    preBuild,
    facts,
  );
  const assignment = syncReviewer(facts.candidate, fixture, "pre-merge");
  const preReview = decideSyncReview(
    {
      request,
      purpose: "pre-sync",
      expectedVersion: checked.stateVersion,
      assignment,
    },
    checked,
    source,
  );
  if (preReview.kind !== "eligible")
    throw Error("No pre-sync review reservation");
  const { approval } = preReview;
  const preLaunch = launchSyncReview(fixture, preReview);
  const decision = decideRoleLaunch(
    preLaunch.launch,
    preLaunch.facts,
    undefined,
    undefined,
    preLaunch.source,
  );
  if (decision.kind !== "eligible")
    throw Error("No pre-sync model reservation");
  const { reservation } = decision;
  // Supply terminal in-memory observations to exercise settlement separately.
  const version = reservation.expectedVersion + 2;
  const observation = {
    assignment,
    reservationId: reservation.id,
    observationId: "review-observation",
    exit: "stopped" as const,
    observed: {
      model: assignment.requested.model,
      effort: assignment.requested.effort,
    },
    result: {
      kind: "review" as const,
      submission: {
        reviewId: assignment.reviewId,
        reviewer: assignment.actor,
        ref: facts.taskRef,
        tree: assignment.input,
        findings: [],
      },
    },
  };
  const completion = decideRoleCompletion(
    {
      assignment,
      expectedVersion: version,
      reservationId: reservation.id,
      transitionId: "review-transition",
      eventId: "review-event",
      observationId: observation.observationId,
    },
    {
      version,
      role: { reservation, state: "executing" },
      observation,
      previous: null,
      review: f7aFacts({
        assignment: {
          worker: request.plan.operator,
          reviewer: assignment.actor,
          ref: facts.taskRef,
          tree: assignment.input,
          scope: "stage",
        },
      }),
    },
  );
  if (completion.kind !== "eligible") throw Error("No settled model review");
  const reviewVersion = version + 1;
  const recordCommand = {
    expectedVersion: reviewVersion,
    reviewId: assignment.reviewId,
  };
  const recordFacts = {
    version: reviewVersion,
    approval,
    completion: completion.intent,
    effect: { reservation, state: "observed" as const },
    previous: null,
    plan: request.plan,
  };
  const apply = vi.fn<SyncReviewPort["apply"]>(async () => "recorded");
  const reviewPort = { ...source, apply };
  fixture.readApprovalAt(reviewVersion);
  fixture.readBuild(null);
  expect(
    await recordSyncReview(recordCommand, recordFacts, reviewPort),
  ).toMatchObject({ kind: "rejected", reason: "sync-review-unverified" });
  expect(apply).not.toHaveBeenCalled();
  fixture.readBuild(preBuild);
  fixture.readApprovalAt(reviewVersion - 1);
  expect(
    await recordSyncReview(recordCommand, recordFacts, reviewPort),
  ).toMatchObject({ kind: "rejected" });
  expect(apply).not.toHaveBeenCalled();
  fixture.readApprovalAt(reviewVersion);
  const { plan: _plan, ...recordWithoutPlan } = recordFacts;
  expect(
    await recordSyncReview(recordCommand, recordWithoutPlan, reviewPort),
  ).toMatchObject({ kind: "rejected" });
  expect(
    await recordSyncReview(recordCommand, recordFacts, reviewPort),
  ).toMatchObject({ kind: "recorded" });
  expect(apply.mock.calls[0]?.[3]).toMatchObject({
    state: request.plan.state,
    stateVersion: reviewVersion,
  });
  const review = apply.mock.calls[0]![0];
  fixture.readBuild(null);
  const { readCurrentApproval: _read, ...historyOnly } = reviewPort;
  expect(
    await recordSyncReview(
      recordCommand,
      { ...recordFacts, previous: review },
      historyOnly,
    ),
  ).toMatchObject({ kind: "duplicate" });
  expect(apply).toHaveBeenCalledTimes(1);
  fixture.readBuild(preBuild);

  const commitVersion = reviewVersion + 1;
  fixture.readApprovalAt(commitVersion);
  const commitFacts = {
    ...checked,
    stateVersion: commitVersion,
    review,
    effectSlot: null,
  };
  const commitCommand = {
    ...request,
    expectedVersion: commitVersion,
    reservationId: "sync-reservation",
    candidate: facts.candidate,
    commit: mergeCommit,
    checkBindings: checked.checks.bindings,
    reviewId: review.id,
  };
  const intent = decideSyncCommit(commitCommand, commitFacts, source);
  if (intent.kind !== "eligible") throw Error("No sync commit reservation");
  const guardedApply = vi.fn(async (proposal: typeof intent) => {
    fixture.readApprovalAt(commitVersion + 1);
    const current = source.readCurrentApproval(fixture.owner.runId);
    expect(proposal.expected.verifiedApproval).toMatchObject({
      state: request.plan.state,
      stateVersion: commitVersion,
    });
    return current?.facts.review.stateVersion ===
      proposal.reservation.expectedVersion
      ? ("recorded" as const)
      : ("conflict" as const);
  });
  expect(
    await reserveSyncCommit(commitCommand, commitFacts, source, {
      apply: guardedApply,
    }),
  ).toMatchObject({ kind: "rejected", reason: "sync-state-conflict" });
  expect(guardedApply).toHaveBeenCalledTimes(1);

  const observedSync = {
    ...facts,
    taskHead: mergeCommit,
    commit: mergeCommit,
    tree: facts.candidate.tree,
    parents: [facts.taskHead, facts.mainTip] as const,
    clean: true,
  };
  const headVersion = commitVersion + 2;
  const head = decideSyncHead(
    {
      expectedVersion: headVersion,
      receiptId: "sync-head",
      reservationId: intent.reservation.id,
    },
    {
      version: headVersion,
      sync: { intent, status: "executing", receipt: null },
      observed: observedSync,
    },
  );
  if (head.kind !== "eligible") throw Error("No verified merge head");
  const syncHead = {
    intent,
    status: "recorded" as const,
    receipt: head.receipt,
  };
  const postCandidate = { ...facts.candidate, taskHead: mergeCommit };
  const postFacts = {
    ...facts,
    taskHead: mergeCommit,
    candidate: postCandidate,
    observedSync,
    syncHead,
    stateVersion: head.receipt.recordedVersion,
  };
  const postBuild: JvmBuildFacts = {
    ...preBuild,
    phase: "post-sync",
    head: mergeCommit,
    sourceId: head.receipt.id,
    generation: head.receipt.recordedVersion,
    sync: { ...preBuild.sync!, receiptId: head.receipt.id },
    syncHead: head.receipt,
    observedParents: observedSync.parents,
    source: {
      kind: "verified-commit",
      revision: mergeCommit,
      abbreviatedRevision: "fffffff",
      revisionCount: 24,
    },
  };
  const postCommand = {
    ...checkCommand,
    purpose: "post-sync" as const,
    expectedVersion: postFacts.stateVersion,
    attemptId: "check-post-sync",
  };
  fixture.readApprovalAt(postFacts.stateVersion);
  fixture.readBuild(postBuild);
  expect(
    decideSyncCheck(
      postCommand,
      {
        ...postFacts,
        observedSync: {
          ...observedSync,
          parents: [...observedSync.parents].reverse(),
        },
      },
      source,
    ),
  ).toMatchObject({ kind: "paused", reason: "sync-head-unverified" });
  fixture.readBuild({
    ...postBuild,
    sync: { ...postBuild.sync!, receiptId: "foreign-merge" },
    syncHead: { ...head.receipt, id: "foreign-merge" },
  });
  expect(decideSyncCheck(postCommand, postFacts, source)).toMatchObject({
    kind: "rejected",
    reason: "sync-check-attempt-unverified",
  });
  const otherHead = "0".repeat(40);
  fixture.readBuild({
    ...postBuild,
    head: otherHead,
    source: {
      ...postBuild.source,
      revision: otherHead,
      abbreviatedRevision: "0000000",
    },
  });
  expect(decideSyncCheck(postCommand, postFacts, source)).toMatchObject({
    kind: "rejected",
    reason: "sync-check-attempt-unverified",
  });
  fixture.readBuild(postBuild);
  const postCheck = decideSyncCheck(postCommand, postFacts, source);
  if (postCheck.kind !== "eligible") throw Error("No post-sync check");
  expect(postCheck.attempt.jvmBuild).toMatchObject({
    head: mergeCommit,
    source: postBuild.source,
    parents: observedSync.parents,
  });
  const postChecked = await fixture.settleCheck(
    postCheck.attempt,
    postCheck.stageCheckGate,
    postBuild,
    postFacts,
  );
  const postReview = {
    request,
    purpose: "post-sync" as const,
    expectedVersion: postChecked.stateVersion,
    assignment: syncReviewer(postCandidate, fixture, "post-merge"),
  };
  const scheduledPost = decideSyncReview(postReview, postChecked, source);
  if (scheduledPost.kind !== "eligible") throw Error("No post-sync reviewer");
  const postLaunch = launchSyncReview(fixture, scheduledPost);
  const postDecision = decideRoleLaunch(
    postLaunch.launch,
    postLaunch.facts,
    undefined,
    undefined,
    postLaunch.source,
  );
  expect(postDecision).toMatchObject({
    kind: "eligible",
    reservation: {
      target: { stageReview: scheduledPost.approval.stageReview },
    },
    verifiedJvmSyncReview: { git: postBuild },
  });
  const applyPost = vi.fn<JvmSyncReviewLaunchPort["apply"]>(async (intent) => {
    const current = decideRoleLaunch(
      postLaunch.launch,
      postLaunch.facts,
      undefined,
      undefined,
      postLaunch.source,
    );
    return same(current, intent) ? "recorded" : "conflict";
  });
  fixture.readBuild({
    ...postBuild,
    observedParents: [...observedSync.parents].reverse(),
  });
  expect(
    await reserveJvmSyncReviewLaunch(
      postLaunch.launch,
      postLaunch.facts,
      postLaunch.source,
      { apply: applyPost },
    ),
  ).toEqual({ kind: "rejected", reason: "launch-unverified" });
  fixture.readBuild({
    ...postBuild,
    syncHead: { ...head.receipt, id: "substituted-merge" },
  });
  expect(
    await reserveJvmSyncReviewLaunch(
      postLaunch.launch,
      postLaunch.facts,
      postLaunch.source,
      { apply: applyPost },
    ),
  ).toEqual({ kind: "rejected", reason: "launch-unverified" });
  expect(applyPost).not.toHaveBeenCalled();
  fixture.readBuild(postBuild);
  const postReservation = await reserveJvmSyncReviewLaunch(
    postLaunch.launch,
    postLaunch.facts,
    postLaunch.source,
    { apply: applyPost },
  );
  expect(applyPost).toHaveBeenCalledExactlyOnceWith(postDecision);
  expect(postReservation.kind).toBe("reserved");
  if (postReservation.kind !== "reserved")
    throw Error("No post-sync model reservation");
  await expectNoModelStart(postReservation.reservation, postLaunch.facts);

  const renewedVersion = postChecked.stateVersion + 1;
  const renewedPin = {
    ...facts.targetPin,
    id: "renewed-pin",
    taskHead: mergeCommit,
    mainTip: mergeCommit,
    previousMainTip: facts.mainTip,
  };
  const renewedCandidate = refreshedSyncStageCandidate(
    syncHead,
    renewedPin,
    renewedVersion,
  );
  if (!renewedCandidate) throw Error("No renewed sync subject");
  const renewed = {
    ...postChecked,
    stateVersion: renewedVersion,
    targetPin: renewedPin,
    mainTip: mergeCommit,
    candidate: renewedCandidate,
    checks: { ...postChecked.checks, candidate: renewedCandidate },
  };
  const renewedRequest = {
    ...request,
    targetPinId: renewedPin.id,
    branch: { ...request.branch, taskHead: mergeCommit, mainTip: mergeCommit },
  };
  const renewedReview = {
    ...postReview,
    request: renewedRequest,
    expectedVersion: renewedVersion,
  };
  fixture.readApprovalAt(renewedVersion);
  expect(decideSyncReview(renewedReview, renewed, source)).toMatchObject({
    kind: "paused",
    reason: "stage-check-subject-stale",
  });
  const renewedCommand = {
    ...postCommand,
    request: renewedRequest,
    expectedVersion: renewedVersion,
    attemptId: "check-renewed-post-sync",
  };
  expect(decideSyncCheck(renewedCommand, renewed, source)).toMatchObject({
    kind: "rejected",
    reason: "sync-check-attempt-unverified",
  });
  const renewedBuild = {
    ...postBuild,
    sourceId: renewedPin.id,
    generation: renewedVersion,
    sync: {
      previewId: renewedPin.id,
      targetPinId: renewedPin.id,
      receiptId: head.receipt.id,
    },
  };
  fixture.readBuild(renewedBuild);
  const renewedCheck = decideSyncCheck(renewedCommand, renewed, source);
  if (renewedCheck.kind !== "eligible") throw Error("No renewed merge check");
  expect(renewedCheck.stageCheckGate.current).toEqual([]);
  const renewedChecked = await fixture.settleCheck(
    renewedCheck.attempt,
    renewedCheck.stageCheckGate,
    renewedBuild,
    renewed,
  );
  const finalReview = {
    ...renewedReview,
    expectedVersion: renewedChecked.stateVersion,
  };
  expect(
    decideSyncReview(
      finalReview,
      { ...renewedChecked, checks: renewed.checks },
      source,
    ),
  ).toMatchObject({ kind: "rejected", reason: "sync-checks-unverified" });
  expect(decideSyncReview(finalReview, renewedChecked, source)).toMatchObject({
    kind: "eligible",
    approval: { subjectId: renewedPin.id },
  });
});

it("verifies a superseded failed check at its original pin before authorizing a retry at the current pin", async () => {
  const fixture = jvmSyncFixture();
  const { facts, request, preBuild, checkCommand, source } = fixture;
  const first = decideSyncCheck(checkCommand, facts, source);
  if (first.kind !== "eligible") throw Error("No original check attempt");
  const failed = await fixture.settleCheck(
    first.attempt,
    first.stageCheckGate,
    preBuild,
    facts,
    false,
  );
  const mainTip = "1".repeat(40);
  const pin = {
    ...facts.targetPin,
    id: "retry-pin",
    previousMainTip: facts.mainTip,
    mainTip,
  };
  const nextVersion = failed.stateVersion + 1;
  const preview = {
    ...facts.preview,
    mainTip,
    previewId: "retry-preview",
    observedVersion: nextVersion,
  };
  const renewed = {
    ...failed,
    mainTip,
    targetPin: pin,
    preview,
    ancestors: { ...facts.ancestors, mainTip },
    stateVersion: nextVersion,
    checks: null,
  };
  const retryRequest = {
    ...request,
    branch: { ...request.branch, mainTip },
    targetPinId: pin.id,
  };
  fixture.readApprovalAt(nextVersion);
  const prepared = decideSyncPreview(retryRequest, renewed, source);
  if (prepared.kind !== "prepare-checks")
    throw Error("No renewed retry preview");
  const subject = {
    ...first.attempt.subject,
    binding: {
      ...first.attempt.subject.binding,
      mainTip,
      previewId: preview.previewId,
      targetPinId: pin.id,
    },
    sourceId: preview.previewId,
    generation: nextVersion,
  };
  const currentBuild = {
    ...preBuild,
    sync: { targetPinId: pin.id, previewId: preview.previewId },
    sourceId: preview.previewId,
    generation: nextVersion,
  };
  const decision = {
    kind: "retry-stage-check" as const,
    id: "owner-retry",
    actor: request.plan.operator,
    proofId: "owner-retry-proof",
    attemptId: "retry-check-attempt",
    failureReceiptId: failed.checks.receipts[0]!.id,
    subject,
  };
  const retryCommand = {
    request: retryRequest,
    expectedVersion: nextVersion,
    decision,
  };
  const retryFacts = {
    ...renewed,
    candidate: prepared.candidate,
    ownerDecision: decision,
  };
  const history = vi.fn((_attempt: typeof first.attempt) => preBuild);
  const retryPort = { ...source, historicalSyncJvmBuildFacts: history };
  fixture.readBuild(currentBuild);
  expect(decideStageCheckRetry(retryCommand, retryFacts, source)).toMatchObject(
    { kind: "rejected", reason: "stage-retry-unverified" },
  );
  expect(
    decideStageCheckRetry(retryCommand, retryFacts, {
      ...retryPort,
      historicalSyncJvmBuildFacts: () => currentBuild,
    }),
  ).toMatchObject({ kind: "rejected", reason: "stage-retry-unverified" });
  fixture.readBuild(preBuild);
  expect(
    decideStageCheckRetry(retryCommand, retryFacts, retryPort),
  ).toMatchObject({ kind: "rejected", reason: "stage-retry-unverified" });
  fixture.readBuild(currentBuild);
  expect(
    decideStageCheckRetry(retryCommand, retryFacts, retryPort),
  ).toMatchObject({
    kind: "eligible",
    verifiedApproval: { state: request.plan.state, stateVersion: nextVersion },
    failure: { attempt: first.attempt },
    next: {
      subject,
      retry: {
        attemptId: decision.attemptId,
        failureReceiptId: decision.failureReceiptId,
      },
    },
  });
  expect(history).toHaveBeenLastCalledWith(first.attempt);

  const { tree: _tree, ...conflictPreview } = preview;
  const conflictFacts = {
    ...renewed,
    preview: {
      ...conflictPreview,
      kind: "conflict" as const,
      targetHistory: [mainTip],
      hunks: [{ path: "src/Current.java", content: "conflicting context" }],
      ambiguous: false,
    },
    conflictSlot: null,
  };
  const conflict = decideSyncPreview(retryRequest, conflictFacts, source);
  if (conflict.kind !== "resolve") throw Error("No conflict preview");
  const recovery = {
    kind: "resolve-stage-conflict" as const,
    id: "owner-conflict-recovery",
    actor: request.plan.operator,
    proofId: "owner-conflict-proof",
    binding: subject.binding,
    packet: conflict.packet,
    assignmentId: "resolver-assignment",
    attemptId: "resolver-attempt",
    checkAttemptId: "resolved-check",
    failureReceiptId: decision.failureReceiptId,
  };
  const recoveryCommand = {
    request: retryRequest,
    expectedVersion: nextVersion,
    decision: recovery,
  };
  const recoveryFacts = { ...conflictFacts, ownerConflictDecision: recovery };
  expect(
    decideStageConflictRecovery(recoveryCommand, recoveryFacts, source),
  ).toMatchObject({ kind: "rejected", reason: "conflict-recovery-unverified" });
  expect(
    decideStageConflictRecovery(recoveryCommand, recoveryFacts, retryPort),
  ).toMatchObject({
    kind: "eligible",
    failure: { attempt: first.attempt },
    preview: { verifiedApproval: { stateVersion: nextVersion } },
    next: { conflictRecovery: { state: "authorized" } },
  });
});
