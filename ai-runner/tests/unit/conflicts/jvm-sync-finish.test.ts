import { expect, it, vi } from "vitest";
import {
  decideSyncCheck,
  decideSyncCommit,
  decideSyncHead,
  decideSyncReview,
  finishSyncedStage,
  recordSyncedStageVerification,
  recordSyncReview,
  type SyncedFinishPort,
  type SyncedStagePort,
  type SyncReviewPort,
} from "../../../src/domain/conflicts/sync.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { decideRoleCompletion } from "../../../src/domain/coordination/roles.js";
import type { JvmBuildFacts } from "../../../src/domain/evidence.js";
import { port as f7aFacts } from "../review/fixtures.js";
import {
  jvmSyncFixture,
  mergeCommit,
  syncReviewer,
} from "./jvm-sync-fixture.js";

type Scenario = ReturnType<typeof jvmSyncFixture>;
type Checked = Parameters<typeof decideSyncReview>[1] & {
  checks: NonNullable<Parameters<typeof decideSyncReview>[1]["checks"]>;
};

async function settleReview(
  f: Scenario,
  checked: Checked,
  purpose: "pre-sync" | "post-sync",
) {
  const { request, source } = f;
  const assignment = syncReviewer(checked.checks.candidate, f, purpose);
  const decision = decideSyncReview(
    {
      request,
      purpose,
      expectedVersion: checked.stateVersion,
      assignment,
    },
    checked,
    source,
  );
  if (decision.kind !== "eligible") throw Error("No sync review reservation");
  const { approval } = decision;
  const reservation = {
    id: `review-reservation-${purpose}`,
    owner: f.owner,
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
    observationId: `review-observation-${purpose}`,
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
        ref: checked.taskRef,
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
      transitionId: `review-transition-${purpose}`,
      eventId: `review-event-${purpose}`,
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
          ref: checked.taskRef,
          tree: assignment.input,
          scope: "stage",
        },
      }),
    },
  );
  if (completion.kind !== "eligible") throw Error("No settled sync review");
  const reviewVersion = version + 1;
  f.readApprovalAt(reviewVersion);
  const apply = vi.fn<SyncReviewPort["apply"]>(async () => "recorded");
  const result = await recordSyncReview(
    { expectedVersion: reviewVersion, reviewId: assignment.reviewId },
    {
      version: reviewVersion,
      approval,
      completion: completion.intent,
      effect: { reservation, state: "observed" },
      previous: null,
      plan: request.plan,
    },
    { ...source, apply },
  );
  if (result.kind !== "recorded")
    throw Error(`Sync review was not recorded ${JSON.stringify(result)}`);
  return { review: apply.mock.calls[0]![0], version: reviewVersion + 1 };
}

async function handoff() {
  const f = jvmSyncFixture();
  const { facts, request, preBuild, checkCommand, source } = f;
  const pre = decideSyncCheck(checkCommand, facts, source);
  if (pre.kind !== "eligible") throw Error("No pre-sync check");
  const checked = await f.settleCheck(
    pre.attempt,
    pre.stageCheckGate,
    preBuild,
    facts,
  );
  const preReview = await settleReview(f, checked, "pre-sync");
  f.readApprovalAt(preReview.version);
  const commit = decideSyncCommit(
    {
      ...request,
      expectedVersion: preReview.version,
      reservationId: "sync-commit",
      candidate: facts.candidate,
      commit: mergeCommit,
      checkBindings: checked.checks.bindings,
      reviewId: preReview.review.id,
    },
    {
      ...checked,
      stateVersion: preReview.version,
      review: preReview.review,
      effectSlot: null,
    },
    source,
  );
  if (commit.kind !== "eligible") throw Error("No sync commit intent");
  const observedSync = {
    ...facts,
    taskHead: mergeCommit,
    commit: mergeCommit,
    tree: facts.candidate.tree,
    parents: [facts.taskHead, facts.mainTip] as const,
    clean: true,
  };
  const headVersion = preReview.version + 2;
  const head = decideSyncHead(
    {
      expectedVersion: headVersion,
      receiptId: "recorded-sync-head",
      reservationId: commit.reservation.id,
    },
    {
      version: headVersion,
      sync: { intent: commit, status: "executing", receipt: null },
      observed: observedSync,
    },
  );
  if (head.kind !== "eligible") throw Error("No verified merge head");
  const syncHead = {
    intent: commit,
    status: "recorded" as const,
    receipt: head.receipt,
  };
  const candidate = { ...facts.candidate, taskHead: mergeCommit };
  const postFacts = {
    ...facts,
    taskHead: mergeCommit,
    candidate,
    observedSync,
    syncHead,
    stateVersion: head.receipt.recordedVersion,
  };
  const build: JvmBuildFacts = {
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
  f.readApprovalAt(postFacts.stateVersion);
  f.readBuild(build);
  const post = decideSyncCheck(
    {
      ...checkCommand,
      purpose: "post-sync",
      expectedVersion: postFacts.stateVersion,
      attemptId: "post-merge-check",
    },
    postFacts,
    source,
  );
  if (post.kind !== "eligible") throw Error("No post-sync check");
  const postChecked = await f.settleCheck(
    post.attempt,
    post.stageCheckGate,
    build,
    postFacts,
  );
  const postReview = await settleReview(f, postChecked, "post-sync");
  const stage = {
    ...postChecked,
    stateVersion: postReview.version,
    review: postReview.review,
  };
  f.readApprovalAt(stage.stateVersion);
  const apply = vi.fn<SyncedStagePort["apply"]>(async () => "recorded");
  const recorded = await recordSyncedStageVerification(
    {
      request,
      expectedVersion: stage.stateVersion,
      verificationId: "verified-sync-stage",
      eventId: "verified-event",
    },
    stage,
    source,
    {
      syncedVerification: () => null,
      verificationPosition: () => ({ currentId: null, readyId: null }),
      apply,
    },
  );
  if (recorded.kind !== "recorded")
    throw Error(`No stage verification ${JSON.stringify(recorded)}`);
  const { record } = apply.mock.calls[0]![0];
  return { f, stage, build, record };
}

it("binds synced JVM handoff to the post-merge check, review, live run and authenticated decision", async () => {
  // given a recovered merge with passing post-sync verification and a clean checkout
  const { f, stage, record, build } = await handoff();
  const { request, source, owner } = f;
  const readyVersion = record.recordedVersion;
  let version = readyVersion;
  let phase: "verified" | "ready" = "verified";
  let readyId: string | null = null;
  const { verification } = record;
  const authority = {
    actor: request.plan.operator,
    proofId: "authenticated-owner",
  };
  const port = {
    syncedVerification: vi.fn(() => record),
    verificationPosition: vi.fn(() => ({
      currentId: verification.id,
      readyId,
    })),
    currentJvmHandoff: vi.fn<
      NonNullable<SyncedFinishPort["currentJvmHandoff"]>
    >((scope, proofId) =>
      same(scope, owner) && proofId === authority.proofId
        ? { runId: owner.runId, version, phase, authority }
        : null,
    ),
    authenticatedAcceptance: vi.fn<
      NonNullable<SyncedFinishPort["authenticatedAcceptance"]>
    >(() => null),
    apply: vi.fn<SyncedFinishPort["apply"]>(async (intent, expected) => {
      if (
        intent.expectedVersion !== version ||
        expected.verifiedApproval?.stateVersion !== version ||
        !same(expected.record, record) ||
        !same(intent.jvm?.observation.authority, authority)
      )
        return { kind: "conflict" };
      phase = "ready";
      readyId = verification.id;
      version += 1;
      return { kind: "recorded" };
    }),
  } satisfies SyncedFinishPort;
  const ready = {
    ...request.plan,
    authority,
    expectedVersion: readyVersion,
    observedHead: mergeCommit,
    observedTree: verification.candidate,
    observedRef: f.active.profile.target.branch,
    clean: true,
    phase: "verified" as const,
    action: "ready" as const,
    acceptance: null,
    eventId: "ready-event",
    verification,
  };
  const run = (command: Parameters<typeof finishSyncedStage>[0]) => {
    f.readApprovalAt(command.expectedVersion);
    return finishSyncedStage(
      command,
      { ...stage, stateVersion: command.expectedVersion },
      request,
      source,
      port,
    );
  };
  // when current proof, merge metadata or independently observed version changes
  port.syncedVerification.mockReturnValueOnce({
    ...record,
    evidence: {
      ...record.evidence,
      review: { ...record.evidence.review, id: "superseded-review" },
    },
  });
  expect((await run(ready)).kind).toBe("rejected");
  f.readBuild({ ...build, source: { ...build.source, revisionCount: 25 } });
  expect((await run(ready)).kind).toBe("rejected");
  f.readBuild(build);
  expect(
    (await run({ ...ready, expectedVersion: readyVersion + 1 })).kind,
  ).toBe("rejected");
  expect((await run({ ...ready, observedHead: "e".repeat(40) })).kind).toBe(
    "rejected",
  );
  expect(port.apply).not.toHaveBeenCalled();
  // then the current merge can become ready but an automatic accept is refused
  expect((await run(ready)).kind).toBe("ready");
  expect((await run({ ...ready, expectedVersion: version })).kind).toBe(
    "rejected",
  );
  const acceptance = {
    version: 1 as const,
    kind: "acceptance" as const,
    id: "acceptance-proof",
    planRef: ready.planRef,
    operator: ready.operator,
    head: mergeCommit,
    verificationReceiptId: verification.id,
  };
  const accept = {
    ...ready,
    expectedVersion: version,
    phase: "ready" as const,
    action: "accept" as const,
    acceptance,
    eventId: "accepted-event",
  };
  expect((await run(accept)).kind).toBe("rejected");
  expect(port.apply).toHaveBeenCalledTimes(1);
  port.authenticatedAcceptance.mockReturnValue({
    runId: owner.runId,
    version,
    authority,
    attestation: acceptance,
  });
  expect((await run(accept)).kind).toBe("accepted");
  expect(port.apply).toHaveBeenCalledTimes(2);
});
