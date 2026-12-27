import { vi } from "vitest";
import {
  decideSyncCheck,
  decideSyncReview,
  recordSyncReview,
  reserveSyncCommit,
  type SyncCommitPort,
  type SyncReviewPort,
} from "../../../src/domain/conflicts/sync.js";
import {
  decideEffect,
  recordEffect,
  refEffectHold,
  type EffectIntent,
  type EffectPort,
  type EffectSlot,
} from "../../../src/domain/coordination/effects.js";
import type { SyncCommitStartLookup } from "../../../src/domain/conflicts/jvm-sync-commit-start.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { decideRoleCompletion } from "../../../src/domain/coordination/roles.js";
import { port as f7aFacts } from "../review/fixtures.js";
import {
  jvmSyncFixture,
  mergeCommit,
  syncReviewer,
} from "./jvm-sync-fixture.js";

export async function reservedJvmSync() {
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
  const modelReservation = {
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
  const reviewCompletedVersion = modelReservation.expectedVersion + 2;
  const reviewObservation = {
    assignment,
    reservationId: modelReservation.id,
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
      expectedVersion: reviewCompletedVersion,
      reservationId: modelReservation.id,
      transitionId: "review-transition",
      eventId: "review-event",
      observationId: reviewObservation.observationId,
    },
    {
      version: reviewCompletedVersion,
      role: { reservation: modelReservation, state: "executing" },
      observation: reviewObservation,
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
  const reviewVersion = reviewCompletedVersion + 1;
  const recordCommand = {
    expectedVersion: reviewVersion,
    reviewId: assignment.reviewId,
  };
  const recordFacts = {
    version: reviewVersion,
    approval,
    completion: completion.intent,
    effect: { reservation: modelReservation, state: "observed" as const },
    previous: null,
    plan: request.plan,
  };
  const reviewApply = vi.fn<SyncReviewPort["apply"]>(async () => "recorded");
  fixture.readApprovalAt(reviewVersion);
  const reviewResult = await recordSyncReview(recordCommand, recordFacts, {
    ...source,
    apply: reviewApply,
  });
  if (reviewResult.kind !== "recorded") throw Error("No recorded sync review");
  const review = reviewApply.mock.calls[0]![0];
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
  const reserveApply = vi.fn<SyncCommitPort["apply"]>(async () => "recorded");
  const result = await reserveSyncCommit(commitCommand, commitFacts, source, {
    apply: reserveApply,
  });
  if (result.kind !== "reserved") throw Error("No sync commit reservation");

  const intent = reserveApply.mock.calls[0]![0];
  const { reservation } = intent;
  const reservedVersion = reservation.expectedVersion + 1;
  const authority = {
    owner: fixture.owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "lease",
    until: 100,
  };
  let version = reservedVersion;
  let observation: EffectIntent["observation"] = null;
  let slot: EffectSlot = {
    reservation,
    state: "reserved",
    generation: reservedVersion,
  };
  function updateVersion(nextVersion: number) {
    version = nextVersion;
    fixture.readApprovalAt(version);
  }
  updateVersion(reservedVersion);

  function effectFacts(): EffectIntent["expected"] {
    return {
      version,
      reservation: slot.reservation,
      state: slot.state,
      slot,
      authority,
      observation,
      sync: reservation.target.binding,
      stageCheckGate: source.stageCheckGate([
        fixture.owner.repository,
        fixture.owner.runId,
        fixture.owner.planRef,
        "pre-sync",
      ]),
      checkerHold: null,
      refHold: refEffectHold(slot.reservation, slot.state),
    };
  }
  function command(observed = effectFacts()) {
    return {
      kind: "start" as const,
      reservation: observed.reservation,
      expectedVersion: observed.version,
      authority,
      now: 1,
      observation: null,
    };
  }

  return {
    ...fixture,
    intent,
    review,
    reservation,
    command,
    effectFacts,
    reservedVersion,
    updateVersion,
    observe(next: EffectIntent["observation"]) {
      observation = next;
    },
    updateSlot(next: Partial<EffectSlot>) {
      slot = { ...slot, ...next };
    },
  };
}

export async function jvmSyncStart() {
  const f = await reservedJvmSync();
  const worktree = {
    ...f.owner,
    id: "integration",
    claimId: "task-claim",
    attemptId: "task-attempt",
    generation: 1,
    path: "/checkout/task",
    ref: f.facts.taskRef,
    head: f.facts.taskHead,
    access: "write" as const,
  };
  const gitCommonDirectory = `${f.owner.repository}/.git`;
  const linked = { worktree, gitCommonDirectory, state: "linked" as const };
  const git = {
    ...f.request.branch,
    base: f.facts.candidate.base,
    expectedMerge: f.reservation.target.update,
    worktree,
    gitCommonDirectory,
    clean: true,
  };
  function currentRun(): NonNullable<
    ReturnType<SyncCommitStartLookup["syncCommitRun"]>
  > {
    const { version, refHold } = f.effectFacts();
    return {
      state: f.request.plan.state,
      version,
      refEffect: refHold ?? null,
      checkerEffect: null,
      phase: "reviewed",
      liveRole: "none",
      worktree,
      custody: { path: linked, ref: linked },
      links: f.request.links,
      priorSyncs: [],
      pin: f.facts.targetPin,
      preview: f.facts.preview,
      candidate: f.facts.candidate,
    };
  }
  type StartKey = Readonly<{
    owner: typeof f.owner;
    reservationId: string;
    generation: number;
  }>;
  let unconfirmedStart: StartKey | null = null;
  const lookup = {
    ...f.source,
    readCurrentApproval: vi.fn(f.source.readCurrentApproval),
    syncJvmBuildFacts: vi.fn(f.source.syncJvmBuildFacts),
    syncCheck: vi.fn(f.source.syncCheck),
    stageCheckGate: vi.fn(f.source.stageCheckGate),
    syncCommitRun: vi.fn<SyncCommitStartLookup["syncCommitRun"]>(currentRun),
    syncCommitSlot: vi.fn<SyncCommitStartLookup["syncCommitSlot"]>(
      () => f.effectFacts().slot,
    ),
    syncCommitStartFence: vi.fn(
      (owner: StartKey["owner"], reservationId: string, generation: number) =>
        same(unconfirmedStart, { owner, reservationId, generation })
          ? ("reconciliation-required" as const)
          : ("clear" as const),
    ),
    syncCommitIntent: vi.fn<SyncCommitStartLookup["syncCommitIntent"]>(
      () => f.intent,
    ),
    syncCommitReview: vi.fn<SyncCommitStartLookup["syncCommitReview"]>(
      () => f.review,
    ),
    syncCommitGit: vi.fn<SyncCommitStartLookup["syncCommitGit"]>(() => git),
  };
  const beforeCompare = vi.fn<() => void>();
  const afterWrite = vi.fn<() => void>();
  const writes: EffectIntent[] = [];
  const apply = vi.fn<EffectPort["apply"]>(async (intent) => {
    await Promise.resolve();
    beforeCompare();
    const current = f.effectFacts();
    const command =
      intent.disposition === "start"
        ? f.command(current)
        : {
            kind: "recover" as const,
            reservation: current.reservation,
            expectedVersion: current.version,
            observation: current.observation ?? null,
          };
    const decision = decideEffect(command, current, port);
    if (decision.kind !== "eligible" || !same(decision.intent, intent))
      return "conflict";
    f.updateSlot({ state: intent.next });
    f.updateVersion(current.version + 1);
    writes.push(intent);
    afterWrite();
    return "recorded";
  });
  const port = {
    digest: f.request.plan.digest,
    syncCommitLookup: lookup,
    apply,
  };
  return {
    ...f,
    lookup,
    currentRun,
    git,
    port,
    beforeCompare,
    afterWrite,
    writes,
    loseStartBeforeWrite() {
      beforeCompare.mockImplementationOnce(() => {
        const { slot } = f.effectFacts();
        if (slot?.generation === undefined) throw Error("No held sync slot");
        unconfirmedStart = {
          owner: slot.reservation.owner,
          reservationId: slot.reservation.id,
          generation: slot.generation,
        };
        throw Error("Sync transaction outcome unconfirmed");
      });
    },
    start: () => recordEffect(f.command(), f.effectFacts(), port),
  };
}
