import { vi } from "vitest";
import {
  decideJvmSyncCheckDispatch,
  recordJvmSyncCheckDispatch,
  type JvmSyncCheckDispatchCommand,
  type JvmSyncCheckDispatchObservation,
  type JvmSyncCheckDispatchPort,
} from "../../../src/domain/conflicts/jvm-check-dispatch.js";
import {
  decideStageCheckRetry,
  decideSyncCheck,
  decideSyncCommit,
  decideSyncHead,
  decideSyncReview,
  recordSyncReview,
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

export function reservedCheck(
  fixture = jvmSyncFixture(),
  facts: Parameters<typeof decideSyncCheck>[1] = fixture.facts,
  checkCommand: Parameters<typeof decideSyncCheck>[0] = fixture.checkCommand,
) {
  const { preBuild, owner } = fixture;
  const { request } = checkCommand;
  const reservation = decideSyncCheck(checkCommand, facts, fixture.source);
  if (reservation.kind !== "eligible") throw Error("No reserved JVM check");
  const { attempt, stageKey, stageCheckGate } = reservation;
  const version = attempt.reservedVersion;
  const supervisor = { runId: owner.runId, token: "foreground" };
  const authority = {
    owner,
    operator: request.plan.operator,
    leaseId: "foreground-lease",
    leaseUntil: 100,
    status: "active" as const,
  };
  const worktree = {
    ...owner,
    id: "owned-task-checkout",
    claimId: "task-claim",
    generation: 1,
    attemptId: "task-checkout-allocation",
    path: "/owned/task-checkout",
    ref: facts.taskRef,
    head: facts.taskHead,
    access: "write" as const,
  };
  const linked = {
    worktree,
    gitCommonDirectory: `${owner.repository}/.git`,
    state: "linked" as const,
  };
  let current: JvmSyncCheckDispatchObservation = {
    request,
    facts: { ...facts, stateVersion: version, checkSlot: attempt },
    owner,
    phase: "checking",
    supervisor,
    authority,
    now: 50,
    binding: attempt.subject.binding,
    dispatch: { state: "pending", supervisor },
    startedVersion: null,
    holds: { checker: null, ref: null, role: "none" },
    checkout: {
      worktree,
      gitCommonDirectory: linked.gitCommonDirectory,
      custody: { ref: linked, path: linked },
      observed: { ref: facts.taskRef, head: facts.taskHead, clean: true },
    },
  };
  fixture.readApprovalAt(version);
  let currentGate = stageCheckGate;
  const readCurrentApproval = vi.fn(fixture.source.readCurrentApproval);
  const readJvmSyncCheck = vi.fn((observedOwner, attemptId: string) =>
    same(observedOwner, owner) && attemptId === attempt.id ? current : null,
  );
  const source = {
    ...fixture.source,
    readCurrentApproval,
    readJvmSyncCheck,
    stageCheckGate: (key: typeof stageKey) =>
      same(key, stageKey) ? currentGate : null,
  };
  const start = {
    kind: "start",
    attempt,
    expectedVersion: version,
    supervisor,
    authority,
  } as const satisfies JvmSyncCheckDispatchCommand;
  const dispatch = {
    ...start,
    kind: "dispatch",
    expectedVersion: version + 1,
    generation: version + 1,
  } as const satisfies JvmSyncCheckDispatchCommand;
  const writes: string[] = [];
  let beforeWrite = () => {};
  let loseResult: "before-write" | "after-write" | null = null;
  const apply = vi.fn<JvmSyncCheckDispatchPort["apply"]>(
    async (command, proposal) => {
      await Promise.resolve();
      beforeWrite();
      if (!same(decideJvmSyncCheckDispatch(command, source), proposal))
        return "conflict";
      if (loseResult !== "before-write") {
        current = {
          ...current,
          facts: { ...current.facts, stateVersion: proposal.next.version },
          dispatch: proposal.next.dispatch,
          startedVersion: proposal.next.startedVersion,
          holds: { ...current.holds, checker: proposal.next.checker },
        };
        fixture.readApprovalAt(proposal.next.version);
        writes.push(command.kind);
      }
      if (!loseResult) return "recorded";
      current = {
        ...current,
        dispatch: { supervisor, state: "uncertain" },
        holds: { ...current.holds, checker: proposal.onUnknown },
      };
      return "unknown";
    },
  );
  return {
    fixture,
    start,
    dispatch,
    source,
    apply,
    writes,
    preBuild,
    read: () => current,
    replace: (observation: JvmSyncCheckDispatchObservation) => {
      current = observation;
    },
    replaceGate: (gate: typeof stageCheckGate) => {
      currentGate = gate;
    },
    stageCheckGate,
    beforeWrite: (action: () => void) => {
      beforeWrite = action;
    },
    loseResult: (mode: typeof loseResult) => {
      loseResult = mode;
    },
    record: (command: JvmSyncCheckDispatchCommand) =>
      recordJvmSyncCheckDispatch(command, source, { apply }),
  };
}

export async function mergedCheck() {
  const fixture = jvmSyncFixture();
  const { request, facts, preBuild, checkCommand, source, owner } = fixture;
  const pre = decideSyncCheck(checkCommand, facts, source);
  if (pre.kind !== "eligible") throw Error("No pre-sync check");
  const checked = await fixture.settleCheck(
    pre.attempt,
    pre.stageCheckGate,
    preBuild,
    facts,
  );
  const assignment = syncReviewer(facts.candidate, fixture, "before-merge");
  const reviewer = decideSyncReview(
    {
      request,
      purpose: "pre-sync",
      expectedVersion: checked.stateVersion,
      assignment,
    },
    checked,
    source,
  );
  if (reviewer.kind !== "eligible") throw Error("No sync review reservation");
  const { approval } = reviewer;
  const reservation = {
    id: "pre-merge-review-reservation",
    owner,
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
    observationId: "pre-merge-review-stop",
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
      transitionId: "merge-review-transition",
      eventId: "merge-review-event",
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
  if (completion.kind !== "eligible") throw Error("No sync review completion");
  const reviewVersion = version + 1;
  fixture.readApprovalAt(reviewVersion);
  const apply = vi.fn<SyncReviewPort["apply"]>(async () => "recorded");
  const review = await recordSyncReview(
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
  if (review.kind !== "recorded" || !checked.checks)
    throw Error("No recorded sync review");
  const commitVersion = reviewVersion + 1;
  fixture.readApprovalAt(commitVersion);
  const commit = decideSyncCommit(
    {
      ...request,
      expectedVersion: commitVersion,
      reservationId: "merge-reservation",
      candidate: facts.candidate,
      commit: mergeCommit,
      checkBindings: checked.checks.bindings,
      reviewId: assignment.reviewId,
    },
    {
      ...checked,
      stateVersion: commitVersion,
      review: apply.mock.calls[0]![0],
      effectSlot: null,
    },
    source,
  );
  if (commit.kind !== "eligible") throw Error("No merge reservation");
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
      receiptId: "verified-merge",
      reservationId: commit.reservation.id,
    },
    {
      version: headVersion,
      sync: { intent: commit, status: "executing", receipt: null },
      observed: observedSync,
    },
  );
  if (head.kind !== "eligible") throw Error("No verified merge head");
  const postFacts = {
    ...facts,
    taskHead: mergeCommit,
    candidate: { ...facts.candidate, taskHead: mergeCommit },
    observedSync,
    syncHead: {
      intent: commit,
      status: "recorded" as const,
      receipt: head.receipt,
    },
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
  fixture.readApprovalAt(postFacts.stateVersion);
  fixture.readBuild(build);
  const held = reservedCheck(fixture, postFacts, {
    ...checkCommand,
    purpose: "post-sync",
    expectedVersion: postFacts.stateVersion,
    attemptId: "check-verified-merge",
  });
  return { ...held, build, observedSync };
}

export async function pausedRetryCheck() {
  const fixture = jvmSyncFixture();
  const { facts, checkCommand, preBuild, request, source } = fixture;
  const initial = decideSyncCheck(checkCommand, facts, source);
  if (initial.kind !== "eligible") throw Error("No original check reservation");
  const failed = await fixture.settleCheck(
    initial.attempt,
    initial.stageCheckGate,
    preBuild,
    facts,
    false,
  );
  const failureReceiptId = failed.checks?.receipts[0]?.id;
  if (!failureReceiptId) throw Error("No failed check receipt");
  const decision = {
    kind: "retry-stage-check" as const,
    id: "owner-retry",
    actor: request.plan.operator,
    proofId: "owner-retry-proof",
    subject: initial.attempt.subject,
    attemptId: "owner-authorized-retry-check",
    failureReceiptId,
  };
  const retry = decideStageCheckRetry(
    { request, expectedVersion: failed.stateVersion, decision },
    { ...failed, ownerDecision: decision },
    {
      ...source,
      historicalSyncJvmBuildFacts: (attempt) =>
        same(attempt, initial.attempt) ? preBuild : null,
    },
  );
  if (retry.kind !== "eligible") throw Error("No authorized retry");
  const stateVersion = retry.expectedVersion + 1;
  fixture.readApprovalAt(stateVersion);
  const held = reservedCheck(
    {
      ...fixture,
      source: {
        ...source,
        stageCheckGate: (key) =>
          same(key, initial.stageKey) ? retry.next : source.stageCheckGate(key),
      },
    },
    { ...failed, stateVersion },
    {
      ...checkCommand,
      expectedVersion: stateVersion,
      attemptId: decision.attemptId,
    },
  );
  held.replace({ ...held.read(), phase: "paused" });
  return held;
}
