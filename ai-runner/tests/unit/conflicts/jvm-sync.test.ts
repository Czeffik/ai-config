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
import { decideRoleCompletion } from "../../../src/domain/coordination/roles.js";
import type { JvmBuildFacts } from "../../../src/domain/evidence.js";
import { approvedJvmPlan } from "../../fixtures/jvm-approval.js";
import { port as f7aFacts } from "../review/fixtures.js";
import {
  jvmSyncFixture,
  mergeCommit,
  syncReviewer,
} from "./jvm-sync-fixture.js";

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
  expect(decideSyncReview(review, checked, source)).toMatchObject({
    kind: "eligible",
    expected: {
      verifiedApproval: {
        state: fixture.request.plan.state,
        stateVersion: checked.stateVersion,
      },
    },
    approval: { stageReview: { subject: check.attempt.subject } },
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
  // Model custody is supplied as settled in-memory evidence for the sync decisions.
  const { approval } = preReview;
  const reservation = {
    id: "model-reservation",
    owner: fixture.owner,
    expectedVersion: checked.stateVersion + 1,
    target: {
      kind: "model" as const,
      assignment,
      sync: approval.binding,
      stageReview: approval.stageReview,
    },
  };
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
  expect(decideSyncReview(postReview, postChecked, source)).toMatchObject({
    kind: "eligible",
    approval: { purpose: "post-sync" },
  });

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
