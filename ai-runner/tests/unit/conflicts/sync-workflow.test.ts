import { refEffectHold } from "../../../src/domain/coordination/effects.js";
import { expect, it } from "vitest";
import { deliveryLink } from "../../../src/domain/delivery/links.js";
import {
  savePlan,
  reviewPlan,
  approvePlan,
} from "../../../src/domain/plans/lifecycle.js";
import {
  stageCheckKey,
  type StageCheckGate,
  type SyncCheckAttempt,
  type SyncCheckPort,
  type StageCheckKey,
} from "../../../src/domain/conflicts/checks.js";
import {
  decideSyncCheck,
  recordSyncCheck,
  recordStageCheckRetry,
  recordStageConflictRecovery,
  type ConflictRecoveryPort,
  type FormerResolverWork,
  decideResolution,
  type SyncCheckRecord,
  decideSyncCommit,
  decideSyncPreview,
  decideSyncReview,
  decideTargetPin,
  recordSyncHead,
  reserveSyncCommit,
  type SyncCommitPort,
  reserveConflictRole,
  recordSyncReview,
  recordSyncedStageVerification,
  finishSyncedStage,
  type SyncCheckSet,
  type SyncReviewRecord,
  type SyncHeadReceipt,
  type SyncedVerificationRecord,
  type SyncedStagePort,
  type SyncedFinishPort,
} from "../../../src/domain/conflicts/sync.js";
import {
  decideRoleLaunch,
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import {
  decideEffect,
  recordEffect,
  type EffectIntent,
} from "../../../src/domain/coordination/effects.js";
import {
  workflowFixture,
  integrationLookup,
  h0,
  h1,
} from "../delivery/fixtures.js";
import { port as f7aFacts } from "../review/fixtures.js";
import { validProfile } from "../../fixtures.js";

it("recomputes a moved main, reviews the changed merge tree, and records fresh final verification at the new HEAD", () =>
  syncWorkflow("completed"));
it("retires an unstarted resolver after a forward repin and requires a new owner decision", () =>
  syncWorkflow("unstarted"));

it("retires an exact conflict reservation before effect admission after a forward repin", () =>
  syncWorkflow("pre-effect"));
it("replaces a settled sync reservation in the same ref slot after a forward repin", () =>
  syncWorkflow("sync-interrupted"));

async function syncWorkflow(
  firstResolver: "completed" | "unstarted" | "pre-effect" | "sync-interrupted",
) {
  // given: an approved plan with all three F3b card receipts and a newer local main
  const f = workflowFixture();
  const { input, hc, ha } = f;
  const profile = {
    ...f.profile,
    limits: {
      ...f.profile.limits,
      conflictAttempts:
        firstResolver === "unstarted" || firstResolver === "pre-effect" ? 1 : 2,
      sessions: 16,
    },
  };
  const saved = savePlan({
    state: { ...f.approved.state, history: [], revision: 0 },
    operator: input.operator,
    digest: input.digest,
    profile,
    plan: f.approved.state.history[0]!.plan,
    at: "2026-01-01T00:00:00Z",
  });
  if (saved.kind !== "saved") throw Error("save recovery profile");
  const planRef = saved.state.history[0]!.ref;
  const authorization = {
    operator: input.operator,
    digest: input.digest,
    planRef,
    at: "2026-01-01T00:01:00Z",
  };
  const reviewed = reviewPlan({
    ...authorization,
    state: saved.state,
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "plan-review",
  });
  if (reviewed.kind !== "reviewed") throw Error("review recovery profile");
  const approved = approvePlan({
    ...authorization,
    state: reviewed.state,
    approvalProofId: "approval",
  });
  if (approved.kind !== "approved") throw Error("approve recovery profile");
  const approvedState = approved.state;
  const bind = (card: typeof f.c) => ({
    ...card,
    planRef,
    review: { ...card.review, planRef },
    checkReceipts: card.checkReceipts.map((receipt) => ({
      ...receipt,
      planRef,
    })),
  });
  const c = bind(f.c);
  const a = bind(f.a);
  const b = bind(f.link("B", ha, h1));
  const links = [c, a, b].map((item) => deliveryLink.parse(item));
  const storedChecks = new Map<string, SyncCheckRecord>();
  const stageGates = new Map<string, StageCheckGate>();
  const checkReservations = new Map<string, SyncCheckAttempt>();
  const resolverHistory = new Map<string, FormerResolverWork>();
  const retiredHistory: Array<
    Parameters<ConflictRecoveryPort["apply"]>[0]["retired"]
  > = [];
  const recoveryPort: ConflictRecoveryPort = {
    apply: async (intent) => {
      const key = JSON.stringify(stageCheckKey(intent.expected.subject));
      expect(stageGates.get(key)).toEqual(intent.expected);
      stageGates.set(key, intent.next);
      retiredHistory.push(intent.retired);
      return "recorded";
    },
  };
  const integrations = {
    ...integrationLookup(c, a, b),
    syncCheck: (id: string) => storedChecks.get(id) ?? null,
    checkReservation: (id: string) => checkReservations.get(id) ?? null,
    conflictRecoveryWork: (permit: { attemptId: string }) =>
      resolverHistory.get(permit.attemptId) ?? null,
    stageCheckGate: (key: StageCheckKey) =>
      stageGates.get(JSON.stringify(key)) ?? null,
  };
  const mainTip = "8".repeat(40);
  const mergeTree = "9".repeat(40);
  const commit = "7".repeat(40);
  const repository = approved.state.repository;
  const owner = { runId: approved.state.runId, planRef, repository };
  const taskRef = "refs/heads/task";
  const branch = {
    repository,
    taskRef,
    taskHead: h1,
    mainRef: "refs/heads/main",
    mainTip,
  };
  let request = {
    plan: {
      state: approvedState,
      planRef,
      operator: input.operator,
      digest: input.digest,
    },
    branch,
    links,
    planTaskIntent: "goal",
    targetPinId: "current-pin",
  };
  const initial = {
    ...branch,
    preview: {
      ...branch,
      kind: "clean" as const,
      tree: mergeTree,
      previewId: "preview",
      observedVersion: 11,
      base: h0,
    },
    ancestors: { base: h0, taskHead: h1, mainTip },
    stateVersion: 10,
    conflictsStarted: 0,
    sessionsStarted: 6,
    spentUsd: "0",
    uncertain: false,
  };
  const authority = {
    owner,
    operator: input.operator,
    leaseId: "supervisor",
    leaseUntil: 50,
    status: "active" as const,
  };
  const advancement = { from: h0, to: mainTip, ancestry: "forward" as const };
  const pin = decideTargetPin(
    { request, id: "current-pin", expectedVersion: 10, authority, advancement },
    { ...initial, authority, observedAdvancement: advancement, now: 1 },
    integrations,
  );
  if (pin.kind !== "eligible") throw Error("target pin");
  const current = { ...initial, targetPin: pin.pin, stateVersion: 11 };
  const preview = decideSyncPreview(request, current, integrations);
  if (preview.kind !== "prepare-checks") throw Error("preview");
  let storedReview: SyncReviewRecord | null = null;
  const assertions = [
    "exit-zero",
    {
      kind: "file-sha256",
      path: "result.txt",
      digest: "sha256:" + "c".repeat(64),
    },
  ] as const;
  const checkSet = (
    candidate: SyncCheckSet["candidate"],
    suffix: string,
  ): SyncCheckSet => {
    const attemptId = "check-" + suffix;
    const receiptId = "check-receipt-" + suffix;
    return {
      candidate,
      attempts: { "stage-check": attemptId },
      bindings: [{ recipeId: "stage-check", receiptId }],
      receipts: [
        {
          version: 1,
          kind: "check",
          scope: "stage",
          id: receiptId,
          runId: owner.runId,
          planRef,
          recipeId: "stage-check",
          attemptId,
          candidate: candidate.tree,
          checkerDigest: profile.checker.digest,
          imageId: profile.checker.imageId,
          checkId: "npm-test",
          argv: ["npm", "test"],
          assertions,
          observedExitCode: 0,
          observedDigest: assertions[1].digest,
          passed: true,
        },
      ],
    };
  };
  const partialBranch = { ...branch, taskHead: ha };
  const partialRequest = {
    ...request,
    branch: partialBranch,
    links: links.slice(0, 2),
  };
  const partialInitial = {
    ...initial,
    ...partialBranch,
    preview: { ...initial.preview, ...partialBranch },
    ancestors: { ...initial.ancestors, taskHead: ha },
  };
  const partialPin = decideTargetPin(
    {
      request: partialRequest,
      id: "current-pin",
      expectedVersion: 10,
      authority,
      advancement,
    },
    { ...partialInitial, authority, observedAdvancement: advancement, now: 1 },
    integrations,
  );
  if (partialPin.kind !== "eligible") throw Error("partial pin");
  const partialCurrent = {
    ...partialInitial,
    targetPin: partialPin.pin,
    stateVersion: 11,
  };
  const incomplete = decideSyncPreview(
    partialRequest,
    partialCurrent,
    integrations,
  );
  expect(incomplete).toMatchObject({
    kind: "prepare-checks",
    intake: "waiting-for-cards",
  });
  if (incomplete.kind !== "prepare-checks") throw Error("partial preview");
  const partialCandidate = incomplete.candidate;
  const partialChecks = checkSet(partialCandidate, "partial");
  expect(
    decideSyncCommit(
      {
        ...partialRequest,
        expectedVersion: 11,
        reservationId: "partial-sync",
        candidate: partialCandidate,
        commit,
        checkBindings: partialChecks.bindings,
        reviewId: "partial-review",
      },
      {
        ...partialCurrent,
        candidate: partialCandidate,
        checks: partialChecks,
        review: null,
        effectSlot: null,
      },
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "sync-cards-pending" });
  async function runCheck(
    purpose: "pre-sync" | "post-sync",
    f: Parameters<typeof decideSyncReview>[1],
    suffix: string,
    passed = true,
    whilePending?: (version: number) => void,
  ) {
    if (!f.candidate) throw Error("check candidate");
    const template = checkSet(f.candidate, suffix);
    const receipt = {
      ...template.receipts[0]!,
      passed,
      observedExitCode: passed ? 0 : 1,
    };
    const checks = { ...template, receipts: [receipt] };
    const decision = decideSyncCheck(
      {
        request,
        purpose,
        expectedVersion: f.stateVersion,
        recipeId: receipt.recipeId,
        attemptId: receipt.attemptId,
      },
      { ...f, checkSlot: null },
      integrations,
    );
    if (decision.kind !== "eligible") throw Error("reserve check " + suffix);
    const attempt = decision.attempt;
    expect(
      stageGates.get(JSON.stringify(stageCheckKey(attempt.subject))) ?? null,
    ).toEqual(decision.expectedGate);
    stageGates.set(JSON.stringify(decision.stageKey), decision.stageCheckGate);
    checkReservations.set(attempt.id, attempt);
    const version = attempt.reservedVersion;
    whilePending?.(version);
    const execution = {
      id: "observation-" + suffix,
      attemptId: attempt.id,
      subject: attempt.subject,
      startedVersion: version,
      observedVersion: version,
      receipt,
    };
    const store: SyncCheckPort = {
      apply: async (record, expectedVersion, stage) => {
        expect(expectedVersion).toBe(version);
        if (stage) {
          expect(
            stageGates.get(
              JSON.stringify(stageCheckKey(stage.expected.subject)),
            ),
          ).toEqual(stage.expected);
          stageGates.set(
            JSON.stringify(stageCheckKey(stage.next.subject)),
            stage.next,
          );
        }
        storedChecks.set(record.attempt.id, record);
        return "recorded" as const;
      },
    };
    expect(
      await recordSyncCheck(
        {
          expectedVersion: version,
          attemptId: attempt.id,
          observationId: execution.id,
        },
        {
          version,
          attempt,
          execution: { ...execution, startedVersion: version - 1 },
          previous: null,
          stageCheckGate: decision.stageCheckGate,
        },
        store,
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(
      await recordSyncCheck(
        {
          expectedVersion: version,
          attemptId: attempt.id,
          observationId: execution.id,
        },
        {
          version,
          attempt,
          execution,
          previous: null,
          stageCheckGate: decision.stageCheckGate,
        },
        store,
      ),
    ).toMatchObject({
      kind: "recorded",
      stage: passed ? "clear" : "paused",
    });
    return checks;
  }
  async function review(
    purpose: "pre-sync" | "post-sync",
    checks: SyncCheckSet,
    f: Parameters<typeof decideSyncReview>[1],
    suffix: string = purpose,
  ) {
    const candidate = checks.candidate;
    const worker = candidate.resolution?.worker ?? input.operator;
    const attemptId = "review-attempt-" + suffix;
    const view = {
      ...owner,
      id: "view-" + suffix,
      claimId: "claim-" + suffix,
      generation: 1,
      attemptId,
      path: "/workers/" + suffix,
      ref: "refs/heads/codex/" + suffix,
      head: candidate.taskHead,
      access: "read" as const,
    };
    const settings = validProfile().roles.reviewer;
    const reviewId = "review-" + suffix;
    const assignment = {
      ...owner,
      id: "assignment-" + suffix,
      attemptId,
      generation: 1,
      role: "reviewer" as const,
      scope: { kind: "stage" as const },
      actor: "reviewer-" + suffix,
      sessionId: "session-" + suffix,
      profileId: profile.id,
      requested: settings,
      worktree: view,
      files: [],
      input: candidate.tree,
      reviewId,
      toolPolicy: "restricted-v1" as const,
      reviewSubject: {
        worker,
        ref: taskRef,
        head: candidate.taskHead,
        claimId: null,
        generation: null,
        workerAttemptId: null,
      },
    };
    if (purpose === "post-sync") {
      // A genuine unused pre-sync receipt for the same tree cannot become final evidence.
      const stale = { ...unusedBefore, candidate };
      expect(
        decideSyncReview(
          { request, purpose, expectedVersion: f.stateVersion, assignment },
          { ...f, checks: stale },
          integrations,
        ),
      ).toMatchObject({ kind: "rejected" });
      expect(
        storedChecks.get(unusedBefore.receipts[0]!.attemptId)?.attempt.subject
          .phase,
      ).toBe("pre-sync");
    }
    if (purpose === "pre-sync") {
      const partialAssignment = {
        ...assignment,
        worktree: { ...view, head: ha },
        reviewSubject: { ...assignment.reviewSubject, head: ha },
      };
      expect(
        decideSyncReview(
          {
            request: partialRequest,
            purpose,
            expectedVersion: 11,
            assignment: partialAssignment,
          },
          {
            ...partialCurrent,
            candidate: partialCandidate,
            checks: partialChecks,
            workerEffects: [],
            reviewSlot: null,
          },
          integrations,
        ),
      ).toMatchObject({ kind: "paused", reason: "sync-cards-pending" });
    }
    if (purpose === "post-sync") {
      expect(
        decideSyncReview(
          { request, purpose, expectedVersion: f.stateVersion, assignment },
          f,
          { ...integrations, stageCheckGate: () => failedGate ?? null },
        ),
      ).toMatchObject({
        kind: "paused",
        reason: "mandatory-stage-check-failed",
      });
    }
    const authorized = decideSyncReview(
      { request, purpose, expectedVersion: f.stateVersion, assignment },
      f,
      integrations,
    );
    if (authorized.kind !== "eligible")
      throw Error("review reservation " + purpose);
    const binding = authorized.approval.binding;
    const launchCommand = {
      assignment,
      expectedVersion: f.stateVersion + 1,
      reservationId: "launch-" + suffix,
      observedHead: candidate.taskHead,
      environment: {
        assignmentId: assignment.id,
        worktree: view,
        settings,
        input: candidate.tree,
        mode: "isolated" as const,
        gitWrite: false,
        stateWrite: false,
        restricted: true,
      },
    };
    const launched = decideRoleLaunch(launchCommand, {
      assignment,
      approval: authorized.approval,
      registered: view,
      sync: binding,
      stageCheckGate: authorized.expected.stageCheckGate,
      stateVersion: f.stateVersion + 1,
      effectSlot: null,
      approvalProofId: "approval",
      planReviewId: "plan-review",
    });
    if (launched.kind !== "eligible") throw Error("role launch");
    const reservation = launched.reservation;
    const effectAuthority = {
      owner,
      reservationId: reservation.id,
      executor: "supervisor",
      leaseId: "supervisor",
      until: 50,
    };
    const effectState = {
      version: f.stateVersion + 2,
      reservation,
      state: "reserved" as const,
      authority: effectAuthority,
      slot: { reservation, state: "reserved" as const },
      sync: binding,
      stageCheckGate: authorized.expected.stageCheckGate,
    };
    const start = {
      kind: "start" as const,
      expectedVersion: effectState.version,
      reservation,
      authority: effectAuthority,
      now: 2,
      observation: null,
    };
    expect(decideEffect(start, effectState)).toMatchObject({
      kind: "eligible",
    });
    if (purpose === "post-sync") {
      expect(
        decideEffect(start, {
          ...effectState,
          stageCheckGate: failedGate ?? null,
        }),
      ).toMatchObject({
        kind: "rejected",
        reason: "mandatory-stage-check-failed",
      });
    }
    expect(
      decideEffect(start, {
        ...effectState,
        sync: { ...binding, mainTip: ha },
      }),
    ).toMatchObject({ kind: "rejected" });
    const submission = {
      reviewId,
      reviewer: assignment.actor,
      ref: taskRef,
      tree: candidate.tree,
      findings: [],
    };
    const observation = {
      assignment,
      reservationId: reservation.id,
      observationId: "observation-" + suffix,
      exit: "stopped" as const,
      observed: { model: settings.model, effort: settings.effort },
      result: { kind: "review" as const, submission },
    };
    let completion: RoleCompletionIntent | null = null;
    const version = f.stateVersion + 3;
    expect(
      await recordRoleCompletion(
        {
          assignment,
          expectedVersion: version,
          reservationId: reservation.id,
          transitionId: "transition-" + suffix,
          eventId: "event-" + suffix,
          observationId: observation.observationId,
        },
        {
          version,
          role: { reservation, state: "executing" },
          observation,
          previous: null,
          review: f7aFacts({
            assignment: {
              worker,
              reviewer: assignment.actor,
              ref: taskRef,
              tree: candidate.tree,
              scope: "stage",
            },
          }),
        },
        {
          apply: async (intent) => {
            completion = intent;
            return "recorded";
          },
        },
      ),
    ).toMatchObject({ kind: "recorded" });
    if (!completion) throw Error("review completion");
    const roleResult: RoleCompletionIntent = completion;
    const effect = { reservation, state: "observed" as const };
    const reviewCommand = { expectedVersion: version + 1, reviewId };
    const reviewFacts = {
      version: version + 1,
      approval: authorized.approval,
      completion: roleResult,
      effect,
      previous: null,
    };
    const denied = {
      ...integrations,
      apply: async () => {
        throw Error("unverified review cannot be recorded");
      },
    };
    expect(
      await recordSyncReview(
        { ...reviewCommand, reviewId: "wrong-review-id" },
        reviewFacts,
        denied,
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(
      await recordSyncReview(
        reviewCommand,
        {
          ...reviewFacts,
          effect: {
            reservation: { ...reservation, id: "other-effect" },
            state: "observed",
          },
        },
        denied,
      ),
    ).toMatchObject({ kind: "rejected" });

    const exact = authorized.approval.stageReview;
    const stale = storedChecks.get(unusedBefore.receipts[0]!.attemptId)!;
    for (const bad of [
      {
        ...exact,
        subject: {
          ...exact.subject,
          phase:
            purpose === "pre-sync"
              ? ("post-sync" as const)
              : ("pre-sync" as const),
        },
      },
      {
        ...exact,
        subject: { ...exact.subject, sourceId: "different-subject" },
      },
      {
        ...exact,
        checks: [
          { ...exact.checks[0]!, receiptId: stale.execution.receipt.id },
        ],
      },
      {
        ...exact,
        checks: [{ ...exact.checks[0]!, attemptId: stale.attempt.id }],
      },
    ]) {
      const wrongReservation = {
        ...reservation,
        target: { ...reservation.target, stageReview: bad },
      };
      const wrongCompletion = {
        ...roleResult,
        expected: { ...roleResult.expected, reservation: wrongReservation },
      };
      expect(
        await recordSyncReview(
          reviewCommand,
          {
            ...reviewFacts,
            completion: wrongCompletion,
            effect: { reservation: wrongReservation, state: "observed" },
          },
          denied,
        ),
      ).toMatchObject({ kind: "rejected" });
    }
    if (purpose === "post-sync")
      expect(
        await recordSyncReview(reviewCommand, reviewFacts, {
          ...denied,
          stageCheckGate: () => failedGate ?? null,
        }),
      ).toMatchObject({
        kind: "paused",
        reason: "mandatory-stage-check-failed",
      });
    expect(
      await recordSyncReview(reviewCommand, reviewFacts, {
        ...integrations,
        apply: async (record) => {
          storedReview = record;
          return "recorded";
        },
      }),
    ).toMatchObject({ kind: "recorded" });
    if (!storedReview) throw Error("recorded review");
    return storedReview;
  }
  // when: the merge candidate passes its own check and authorized review
  const preContext = {
    ...current,
    candidate: preview.candidate,
    checks: null,
    reviewSlot: null,
    workerEffects: [],
  };
  const unusedBefore = await runCheck(
    "pre-sync",
    preContext,
    "unused-before-sync",
  );
  const earlier = await runCheck(
    "pre-sync",
    { ...preContext, stateVersion: 13 },
    "earlier-pass",
  );
  const earlierFacts = { ...preContext, stateVersion: 15, checks: earlier };
  const earlierReview = await review(
    "pre-sync",
    earlier,
    earlierFacts,
    "earlier-pre-sync",
  );
  const failedPre = await runCheck(
    "pre-sync",
    { ...preContext, stateVersion: 20 },
    "failed-pre-sync",
    false,
    (version) => {
      const inFlight = { ...earlierFacts, stateVersion: version };
      expect(
        decideSyncReview(
          {
            request,
            purpose: "pre-sync",
            expectedVersion: version,
            assignment: earlierReview.approval.assignment,
          },
          inFlight,
          integrations,
        ),
      ).toMatchObject({
        kind: "paused",
        reason: "mandatory-stage-check-pending",
      });
      expect(
        decideSyncCommit(
          {
            ...request,
            expectedVersion: version,
            reservationId: "pending-sync",
            candidate: preview.candidate,
            commit,
            checkBindings: earlier.bindings,
            reviewId: earlierReview.id,
          },
          { ...inFlight, review: earlierReview, effectSlot: null },
          integrations,
        ),
      ).toMatchObject({
        kind: "paused",
        reason: "mandatory-stage-check-pending",
      });
    },
  );
  const preFailure = failedPre.receipts[0]!;
  const pausedPre = {
    ...earlierFacts,
    stateVersion: 22,
    sessionsStarted: earlierFacts.sessionsStarted + 1,
  };
  const preKey = stageCheckKey(earlierReview.approval.stageReview.subject);
  const preGate = integrations.stageCheckGate(preKey);
  if (!preGate) throw Error("missing pre-sync pause");
  // Re-observing identical Git inputs under a new preview ID cannot erase the owner pause.
  const refreshedPreview = {
    ...current.preview,
    previewId: "preview-reobserved",
    observedVersion: 22,
  };
  const refreshed = decideSyncPreview(
    request,
    { ...current, stateVersion: 22, preview: refreshedPreview },
    integrations,
  );
  if (refreshed.kind !== "prepare-checks") throw Error("refreshed preview");
  const refreshedFacts = {
    ...pausedPre,
    preview: refreshedPreview,
    candidate: refreshed.candidate,
    checks: null,
  };
  expect(
    decideSyncCheck(
      {
        request,
        purpose: "pre-sync",
        expectedVersion: 22,
        recipeId: preFailure.recipeId,
        attemptId: "refreshed-automatic",
      },
      { ...refreshedFacts, checkSlot: null },
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  expect(preGate.failures).toMatchObject([
    { receiptId: preFailure.id, recipeId: preFailure.recipeId },
  ]);
  expect(
    decideSyncCheck(
      {
        request,
        purpose: "pre-sync",
        expectedVersion: 22,
        recipeId: preFailure.recipeId,
        attemptId: "automatic",
      },
      { ...pausedPre, checkSlot: null },
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  expect(
    decideSyncReview(
      {
        request,
        purpose: "pre-sync",
        expectedVersion: 22,
        assignment: earlierReview.approval.assignment,
      },
      pausedPre,
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  const earlierCommit = {
    ...request,
    expectedVersion: 22,
    reservationId: "stale-sync",
    candidate: preview.candidate,
    commit,
    checkBindings: earlier.bindings,
    reviewId: earlierReview.id,
  };
  expect(
    decideSyncCommit(
      earlierCommit,
      { ...pausedPre, review: earlierReview, effectSlot: null },
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  const cleanAuthorization = {
    kind: "retry-stage-check" as const,
    id: "clean-retry",
    actor: input.operator,
    proofId: "verified-owner",
    subject: preGate.subject,
    failureReceiptId: preFailure.id,
    attemptId: "unstarted-clean-check",
  };
  expect(
    await recordStageCheckRetry(
      { request, expectedVersion: 22, decision: cleanAuthorization },
      { ...pausedPre, ownerDecision: cleanAuthorization },
      integrations,
      {
        apply: async (intent) => {
          stageGates.set(JSON.stringify(preKey), intent.next);
          return "recorded";
        },
      },
    ),
  ).toMatchObject({ kind: "recorded" });
  const potentialOldCheck = decideSyncCheck(
    {
      request,
      purpose: "pre-sync",
      expectedVersion: 23,
      recipeId: preFailure.recipeId,
      attemptId: cleanAuthorization.attemptId,
    },
    { ...pausedPre, stateVersion: 23, checkSlot: null },
    integrations,
  );
  if (potentialOldCheck.kind !== "eligible")
    throw Error("old clean retry lookup fixture");
  // The same failure remains open across a verified forward target pin as well.
  const newerTip = "6".repeat(40);
  const movedBranch = { ...branch, mainTip: newerTip };
  const movedRequest = {
    ...request,
    branch: movedBranch,
    targetPinId: "next-pin",
  };
  const newerAdvancement = {
    from: mainTip,
    to: newerTip,
    ancestry: "forward" as const,
  };
  const movedFacts = {
    ...refreshedFacts,
    stateVersion: 23,
    ...movedBranch,
    preview: null,
    ancestors: { ...current.ancestors, mainTip: newerTip },
  };
  const nextPin = decideTargetPin(
    {
      request: movedRequest,
      id: "next-pin",
      expectedVersion: 23,
      authority,
      advancement: newerAdvancement,
    },
    { ...movedFacts, authority, observedAdvancement: newerAdvancement, now: 2 },
    integrations,
  );
  if (nextPin.kind !== "eligible") throw Error("verified forward pin");
  const pinnedFacts = {
    ...movedFacts,
    stateVersion: 24,
    targetPin: nextPin.pin,
  };
  // The new pin has one observed preview: a true conflict.
  const conflictingPreview = {
    ...movedBranch,
    base: h0,
    previewId: "first-forward-conflict",
    kind: "conflict" as const,
    observedVersion: 24,
    ambiguous: false,
    hunks: [{ path: "src/current.ts", content: "conflict" }],
    targetHistory: [newerTip],
  };
  const conflictIntake = {
    ...pinnedFacts,
    preview: conflictingPreview,
    conflictSlot: null,
  };
  const conflicted = decideSyncPreview(
    movedRequest,
    conflictIntake,
    integrations,
  );
  if (conflicted.kind !== "resolve") throw Error("true conflict");
  const pendingRequest = {
    expectedVersion: 24,
    assignmentId: "conflict-assignment",
    attemptId: "conflict-attempt",
    generation: 1,
  };
  expect(
    reserveConflictRole(
      pendingRequest,
      movedRequest,
      conflictIntake,
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  const binding = {
    ...movedBranch,
    targetPinId: nextPin.pin.id,
    previewId: conflictingPreview.previewId,
  };
  const recoveryDecision = {
    kind: "resolve-stage-conflict" as const,
    id: "owner-conflict-recovery",
    actor: input.operator,
    proofId: "verified-owner-session",
    failureReceiptId: preFailure.id,
    binding,
    packet: conflicted.packet,
    assignmentId: pendingRequest.assignmentId,
    attemptId: pendingRequest.attemptId,
    checkAttemptId: "check-owner-pre-retry",
  };
  const ownerRequest = {
    request: movedRequest,
    expectedVersion: 24,
    decision: recoveryDecision,
  };
  const atPinnedTarget = { ...conflictIntake, candidate: null };
  // This is the current durable pin. An old pre-sync candidate or a mismatched decision cannot authorize it.
  const cannotCheck = {
    kind: "retry-stage-check" as const,
    id: "wrong-recovery",
    actor: input.operator,
    proofId: "verified-owner-session",
    subject: preGate.subject,
    failureReceiptId: preFailure.id,
    attemptId: "old-check",
  };
  expect(
    await recordStageCheckRetry(
      { request: movedRequest, expectedVersion: 24, decision: cannotCheck },
      { ...atPinnedTarget, ownerDecision: cannotCheck },
      integrations,
      {
        apply: async () => {
          throw Error("unresolved candidate cannot reserve a check");
        },
      },
    ),
  ).toMatchObject({ kind: "rejected", reason: "sync-candidate-unverified" });
  const denyRecovery = {
    apply: async () => {
      throw Error("untrusted owner exception cannot be recorded");
    },
  };
  for (const decision of [
    { ...recoveryDecision, actor: "another-user" },
    { ...recoveryDecision, failureReceiptId: "other-failure" },
    { ...recoveryDecision, binding: { ...binding, mainTip } },
    {
      ...recoveryDecision,
      packet: {
        ...recoveryDecision.packet,
        hunks: [{ path: "src/current.ts", content: "other conflict" }],
      },
    },
  ])
    expect(
      await recordStageConflictRecovery(
        { ...ownerRequest, decision },
        { ...atPinnedTarget, ownerConflictDecision: decision },
        integrations,
        denyRecovery,
      ),
    ).toMatchObject({ kind: "rejected" });
  expect(
    await recordStageConflictRecovery(
      ownerRequest,
      { ...atPinnedTarget, ownerConflictDecision: null },
      integrations,
      denyRecovery,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    await recordStageConflictRecovery(
      { ...ownerRequest, expectedVersion: 22 },
      { ...atPinnedTarget, ownerConflictDecision: recoveryDecision },
      integrations,
      denyRecovery,
    ),
  ).toMatchObject({ kind: "rejected" });
  // The lookup must prove absence of the old check reservation, not merely absence of its result.
  for (const lookup of [() => undefined, () => potentialOldCheck.attempt])
    expect(
      await recordStageConflictRecovery(
        ownerRequest,
        { ...atPinnedTarget, ownerConflictDecision: recoveryDecision },
        { ...integrations, checkReservation: lookup },
        denyRecovery,
      ),
    ).toMatchObject({
      kind: "rejected",
      reason: "conflict-recovery-not-settled",
    });
  expect(
    await recordStageConflictRecovery(
      ownerRequest,
      { ...atPinnedTarget, ownerConflictDecision: recoveryDecision },
      integrations,
      recoveryPort,
    ),
  ).toMatchObject({ kind: "recorded" });
  expect(retiredHistory[0]).toMatchObject([
    {
      kind: "unstarted-check-retry",
      subject: cleanAuthorization.subject,
      authorization: {
        id: cleanAuthorization.id,
        actor: cleanAuthorization.actor,
        proofId: cleanAuthorization.proofId,
        failureReceiptId: cleanAuthorization.failureReceiptId,
        attemptId: cleanAuthorization.attemptId,
      },
      observation: { reservation: null, receipt: null },
    },
  ]);
  expect(integrations.stageCheckGate(preKey)?.failures).toEqual(
    preGate.failures,
  );

  function reserveAuthorized(
    activeRequest: typeof movedRequest,
    active: typeof atPinnedTarget,
    decision: typeof recoveryDecision,
    effectReserved = true,
  ) {
    const reserved = reserveConflictRole(
      {
        expectedVersion: active.stateVersion,
        assignmentId: decision.assignmentId,
        attemptId: decision.attemptId,
        generation: 1,
      },
      activeRequest,
      active,
      integrations,
    );
    if (reserved.kind !== "eligible") throw Error("one reserved recovery");
    expect(integrations.stageCheckGate(preKey)).toEqual(
      reserved.expectedStageCheckGate,
    );
    if (!reserved.nextStageCheckGate) throw Error("missing consumed recovery");
    stageGates.set(JSON.stringify(preKey), reserved.nextStageCheckGate);
    expect(
      reserveConflictRole(
        {
          expectedVersion: active.stateVersion + 1,
          assignmentId: decision.assignmentId,
          attemptId: decision.attemptId,
          generation: 1,
        },
        activeRequest,
        {
          ...active,
          stateVersion: active.stateVersion + 1,
          conflictSlot: {
            reservation: reserved.reservation,
            status: "reserved",
            retry: null,
          },
        },
        integrations,
      ),
    ).toMatchObject({ kind: "paused" });
    const approval = reserved.reservation.approval;
    const binding = approval.binding;
    const attempt = approval.attemptId;
    const view = {
      ...owner,
      id: "resolver-view",
      claimId: "resolver-claim",
      generation: approval.generation,
      attemptId: attempt,
      path: "/workers/resolver",
      ref: "refs/heads/codex/resolver",
      head: approval.head,
      access: "write" as const,
    };
    const assignment = {
      ...owner,
      id: approval.assignmentId,
      attemptId: attempt,
      generation: approval.generation,
      role: "conflict-resolution" as const,
      scope: { kind: "sync" as const, previewId: approval.previewId },
      actor: "resolver",
      sessionId: "resolver-session",
      profileId: approval.profileId,
      requested: approval.settings,
      worktree: view,
      files: approval.files,
      input: approval.input,
      reviewId: null,
      toolPolicy: "restricted-v1" as const,
    };
    const currentChain = {
      state: approvedState,
      operator: input.operator,
      links,
    };
    const conflictSource = { ...integrations, digest: input.digest };
    const launchFacts = {
      assignment,
      approval,
      registered: view,
      sync: binding,
      stateVersion: active.stateVersion + 1,
      effectSlot: null,
      stageCheckGate: reserved.nextStageCheckGate,
      approvalProofId: "approval",
      planReviewId: "plan-review",
      conflictPacket: approval.packet,
      conflictChain: currentChain,
    };
    const launchCommand = {
      assignment,
      expectedVersion: active.stateVersion + 1,
      reservationId: "launch-" + attempt,
      observedHead: h1,
      environment: {
        assignmentId: assignment.id,
        worktree: view,
        settings: assignment.requested,
        input: assignment.input,
        mode: "isolated" as const,
        gitWrite: false,
        stateWrite: false,
        restricted: true,
      },
    };
    const launch = decideRoleLaunch(launchCommand, launchFacts, conflictSource);
    if (launch.kind !== "eligible") throw Error("guarded recovery launch");
    const modelEffect = launch.reservation;
    const modelAuthority = {
      owner,
      reservationId: modelEffect.id,
      executor: "supervisor",
      leaseId: "supervisor",
      until: 50,
    };
    const modelStart = {
      kind: "start" as const,
      expectedVersion: active.stateVersion + 2,
      now: active.stateVersion - 22,
      reservation: modelEffect,
      authority: modelAuthority,
      observation: null,
    };
    const modelState = {
      version: active.stateVersion + 2,
      reservation: modelEffect,
      state: "reserved" as const,
      slot: { reservation: modelEffect, state: "reserved" as const },
      authority: modelAuthority,
      sync: binding,
      stageCheckGate: reserved.nextStageCheckGate,
      conflictPacket: approval.packet,
      conflictChain: currentChain,
    };
    resolverHistory.set(attempt, {
      reservation: reserved.reservation,
      effect: effectReserved ? modelState.slot : null,
      completion: null,
      roleSlot: {
        reservation: reserved.reservation,
        status: "reserved",
        retry: null,
      },
    });
    return {
      reserved,
      approval,
      binding,
      attempt,
      assignment,
      modelEffect,
      modelStart,
      modelState,
      conflictSource,
      launchCommand,
      launchFacts,
    };
  }
  async function resolveAuthorized(
    activeRequest: typeof movedRequest,
    active: typeof atPinnedTarget,
    decision: typeof recoveryDecision,
  ) {
    const {
      reserved,
      approval,
      binding,
      attempt,
      assignment,
      modelEffect,
      modelStart,
      modelState,
      conflictSource,
    } = reserveAuthorized(activeRequest, active, decision);
    expect(
      decideEffect(
        modelStart,
        { ...modelState, sync: { ...binding, mainTip } },
        conflictSource,
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(
      await recordEffect(modelStart, modelState, {
        ...conflictSource,
        apply: async () => "recorded",
      }),
    ).toMatchObject({ kind: "started" });
    const resolved = {
      packet: approval.packet,
      previewId: approval.previewId,
      assignmentId: assignment.id,
      attemptId: attempt,
      worker: assignment.actor,
      tree: mergeTree,
      changedPaths: ["src/current.ts"],
      unresolvedPaths: [],
      observationId: "result-" + attempt,
      stopped: true,
    };
    const observation = {
      assignment,
      reservationId: modelEffect.id,
      observationId: resolved.observationId,
      exit: "stopped" as const,
      observed: {
        model: assignment.requested.model,
        effort: assignment.requested.effort,
      },
      result: {
        kind: "resolution" as const,
        tree: resolved.tree,
        changedPaths: resolved.changedPaths,
        unresolvedPaths: resolved.unresolvedPaths,
      },
    };
    let terminal: RoleCompletionIntent | null = null;
    expect(
      await recordRoleCompletion(
        {
          assignment,
          expectedVersion: active.stateVersion + 3,
          reservationId: modelEffect.id,
          transitionId: "completion-" + attempt,
          eventId: "resolution-available-" + attempt,
          observationId: resolved.observationId,
        },
        {
          version: active.stateVersion + 3,
          role: { reservation: modelEffect, state: "executing" },
          observation,
          previous: null,
        },
        {
          apply: async (intent) => {
            terminal = intent;
            return "recorded";
          },
        },
      ),
    ).toMatchObject({ kind: "recorded" });
    if (!terminal) throw Error("missing resolver result");
    const resolution = {
      branch: activeRequest.branch,
      observation: resolved,
      effect: { reservation: modelEffect, state: "observed" as const },
      completion: terminal,
      assignment: {
        assignmentId: assignment.id,
        worker: assignment.actor,
        reservation: reserved.reservation,
      },
    };
    const prepared = decideResolution(resolved, resolution);
    if (prepared.kind !== "prepare-checks") throw Error("verified resolution");
    resolverHistory.set(attempt, {
      reservation: reserved.reservation,
      effect: resolution.effect,
      completion: terminal,
    });
    return { resolved, resolution, prepared };
  }
  const admittedFacts = { ...atPinnedTarget, stateVersion: 25 };
  expect(
    reserveConflictRole(
      { ...pendingRequest, expectedVersion: 25, attemptId: "not-authorized" },
      movedRequest,
      admittedFacts,
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  const firstPending =
    firstResolver === "unstarted" || firstResolver === "pre-effect"
      ? reserveAuthorized(
          movedRequest,
          admittedFacts,
          recoveryDecision,
          firstResolver === "unstarted",
        )
      : null;
  const firstResolution = firstPending
    ? null
    : await resolveAuthorized(movedRequest, admittedFacts, recoveryDecision);
  expect(integrations.stageCheckGate(preKey)?.failures).toEqual(
    preGate.failures,
  );
  const beforeSecondPin = firstResolution
    ? {
        ...admittedFacts,
        stateVersion: 29,
        candidate: firstResolution.prepared.candidate,
        resolution: firstResolution.resolution,
        checks: null,
        conflictsStarted: admittedFacts.conflictsStarted + 1,
        sessionsStarted: admittedFacts.sessionsStarted + 1,
      }
    : {
        ...admittedFacts,
        stateVersion: firstResolver === "pre-effect" ? 26 : 27,
      };
  const possibleFollowup =
    firstResolution &&
    decideSyncCheck(
      {
        request: movedRequest,
        purpose: "pre-sync",
        expectedVersion: beforeSecondPin.stateVersion,
        recipeId: preFailure.recipeId,
        attemptId: recoveryDecision.checkAttemptId,
      },
      { ...beforeSecondPin, checkSlot: null },
      integrations,
    );
  if (possibleFollowup && possibleFollowup.kind !== "eligible")
    throw Error("old follow-up lookup fixture");
  const secondTip = "5".repeat(40);
  const secondBranch = { ...movedBranch, mainTip: secondTip };
  const secondRequest = {
    ...movedRequest,
    branch: secondBranch,
    targetPinId: "second-pin",
  };
  const secondAdvance = {
    from: newerTip,
    to: secondTip,
    ancestry: "forward" as const,
  };
  const secondPreview = {
    ...conflictingPreview,
    ...secondBranch,
    previewId: "second-conflict",
    observedVersion: beforeSecondPin.stateVersion + 1,
    targetHistory: [secondTip],
    hunks: [{ path: "src/current.ts", content: "new conflict" }],
  };
  const secondObserved = {
    ...beforeSecondPin,
    ...secondBranch,
    preview: secondPreview,
    ancestors: { ...admittedFacts.ancestors, mainTip: secondTip },
    candidate: null,
    conflictSlot: null,
  };
  const secondPin = decideTargetPin(
    {
      request: secondRequest,
      id: "second-pin",
      expectedVersion: beforeSecondPin.stateVersion,
      authority,
      advancement: secondAdvance,
    },
    {
      ...secondObserved,
      authority,
      observedAdvancement: secondAdvance,
      now: 6,
    },
    integrations,
  );
  if (secondPin.kind !== "eligible") throw Error("second forward pin");
  const secondPinned = {
    ...secondObserved,
    stateVersion: beforeSecondPin.stateVersion + 1,
    targetPin: secondPin.pin,
  };
  if (firstResolution)
    expect(
      decideResolution(firstResolution.resolved, {
        ...firstResolution.resolution,
        branch: secondBranch,
      }),
    ).toMatchObject({ kind: "paused", reason: "stale-refs" });
  const newConflict = decideSyncPreview(
    secondRequest,
    secondPinned,
    integrations,
  );
  if (newConflict.kind !== "resolve") throw Error("second conflict");
  const secondDecision = {
    ...recoveryDecision,
    id: "second-owner-conflict",
    binding: {
      ...secondBranch,
      targetPinId: secondPin.pin.id,
      previewId: secondPreview.previewId,
    },
    packet: newConflict.packet,
    assignmentId: "second-assignment",
    attemptId: "second-resolver",
    checkAttemptId: "check-second-owner-pre-retry",
  };
  if (firstPending) {
    const { reserved, modelState, modelStart, modelEffect, conflictSource } =
      firstPending;
    const ownerFacts = {
      ...secondPinned,
      ownerConflictDecision: secondDecision,
    };
    const ownerCommand = {
      request: secondRequest,
      expectedVersion: ownerFacts.stateVersion,
      decision: secondDecision,
    };
    if (firstResolver === "pre-effect") {
      const former = resolverHistory.get(recoveryDecision.attemptId)!;
      expect(
        decideRoleLaunch(
          {
            ...firstPending.launchCommand,
            expectedVersion: ownerFacts.stateVersion,
          },
          {
            ...firstPending.launchFacts,
            stateVersion: ownerFacts.stateVersion,
            sync: secondDecision.binding,
          },
          conflictSource,
        ),
      ).toMatchObject({ kind: "rejected" });
      for (const lookup of [
        () => null,
        () => ({ ...former, roleSlot: null }),
        () => ({
          ...former,
          roleSlot: {
            reservation: reserved.reservation,
            status: "running" as const,
            retry: null,
          },
        }),
        () => ({ ...former, effect: modelState.slot }),
        () => ({
          ...former,
          reservation: {
            ...reserved.reservation,
            approval: {
              ...reserved.reservation.approval,
              assignmentId: "foreign-resolver",
            },
          },
        }),
      ])
        expect(
          await recordStageConflictRecovery(
            ownerCommand,
            ownerFacts,
            { ...integrations, conflictRecoveryWork: lookup },
            denyRecovery,
          ),
        ).toMatchObject({
          kind: "rejected",
          reason: "conflict-recovery-not-settled",
        });
      const settleRole: ConflictRecoveryPort = {
        apply: async (recovery) => {
          const old = recovery.retired.find(
            (entry) => entry.kind === "stale-resolver",
          );
          expect(old?.observation).toEqual(
            resolverHistory.get(recoveryDecision.attemptId),
          );
          expect(old?.followup.reservation).toEqual(
            integrations.checkReservation(recoveryDecision.checkAttemptId),
          );
          expect(old?.followup.receipt).toEqual(
            integrations.syncCheck(recoveryDecision.checkAttemptId),
          );
          if (resolverHistory.get(recoveryDecision.attemptId)?.effect !== null)
            return "conflict";
          const status = await recoveryPort.apply(recovery);
          resolverHistory.delete(recoveryDecision.attemptId);
          return status;
        },
      };
      expect(
        await recordStageConflictRecovery(
          ownerCommand,
          ownerFacts,
          integrations,
          { apply: async () => "conflict" },
        ),
      ).toMatchObject({ kind: "rejected", reason: "sync-state-conflict" });
      expect(
        await recordStageConflictRecovery(
          ownerCommand,
          ownerFacts,
          integrations,
          settleRole,
        ),
      ).toMatchObject({ kind: "recorded" });
      expect(resolverHistory.has(recoveryDecision.attemptId)).toBe(false);
      expect(retiredHistory[1]).toMatchObject([
        {
          kind: "stale-resolver",
          observation: {
            reservation: reserved.reservation,
            roleSlot: { status: "reserved" },
            effect: null,
            completion: null,
          },
          followup: { reservation: null, receipt: null },
        },
      ]);
      await resolveAuthorized(
        secondRequest,
        { ...secondPinned, stateVersion: secondPinned.stateVersion + 1 },
        secondDecision,
      );
      return;
    }
    expect(
      await recordStageConflictRecovery(
        ownerCommand,
        ownerFacts,
        integrations,
        denyRecovery,
      ),
    ).toMatchObject({
      kind: "rejected",
      reason: "conflict-recovery-not-settled",
    });
    const absence = {
      id: "former-resolver-no-start",
      reservationId: modelEffect.id,
      owner,
      target: modelEffect.target,
      status: "absent" as const,
    };
    const movedEffect = {
      ...modelState,
      version: ownerFacts.stateVersion,
      sync: secondDecision.binding,
      conflictPacket: secondDecision.packet,
      observation: absence,
    };
    expect(
      decideEffect(
        { ...modelStart, expectedVersion: movedEffect.version, now: 6 },
        movedEffect,
        conflictSource,
      ),
    ).toMatchObject({ kind: "rejected", reason: "sync-inputs-stale" });
    const oldStart = decideEffect(modelStart, modelState, conflictSource);
    if (oldStart.kind !== "eligible") throw Error("old start race fixture");
    let persisted: EffectIntent["expected"] = movedEffect;
    const apply = async (intent: EffectIntent) => {
      if (
        intent.expected.version !== persisted.version ||
        intent.expected.state !== persisted.state ||
        intent.expected.reservation.id !== persisted.reservation.id
      )
        return "conflict" as const;
      expect(intent.expected).toEqual(persisted);
      expect(intent.observation).toEqual(absence);
      const slot = { reservation: modelEffect, state: intent.next };
      persisted = {
        ...persisted,
        version: persisted.version + 1,
        state: intent.next,
        slot,
      };
      resolverHistory.set(recoveryDecision.attemptId, {
        reservation: reserved.reservation,
        effect: slot,
        completion: null,
      });
      return "recorded" as const;
    };
    expect(await apply(oldStart.intent)).toBe("conflict");
    const settle = {
      ...modelStart,
      kind: "settle-unstarted" as const,
      expectedVersion: persisted.version,
      observation: absence,
      now: 7,
    };
    expect(
      await recordEffect(settle, persisted, { ...conflictSource, apply }),
    ).toMatchObject({
      kind: "reconciled",
      state: "verified-absent",
      disposition: "preserve",
    });
    expect(await apply(oldStart.intent)).toBe("conflict");
    expect(
      decideEffect(
        { ...modelStart, expectedVersion: persisted.version, now: 8 },
        persisted,
        conflictSource,
      ),
    ).toMatchObject({ kind: "rejected" });
    const settled = { ...secondPinned, stateVersion: persisted.version };
    expect(
      reserveConflictRole(
        {
          ...pendingRequest,
          expectedVersion: settled.stateVersion,
          assignmentId: secondDecision.assignmentId,
          attemptId: secondDecision.attemptId,
        },
        secondRequest,
        settled,
        integrations,
      ),
    ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
    expect(
      await recordStageConflictRecovery(
        { ...ownerCommand, expectedVersion: settled.stateVersion },
        { ...settled, ownerConflictDecision: secondDecision },
        integrations,
        recoveryPort,
      ),
    ).toMatchObject({ kind: "recorded" });
    expect(retiredHistory[1]).toMatchObject([
      {
        kind: "stale-resolver",
        observation: {
          effect: { reservation: modelEffect, state: "verified-absent" },
          completion: null,
        },
      },
    ]);
    expect(settled.sessionsStarted).toBe(admittedFacts.sessionsStarted);
    expect(settled.conflictsStarted).toBe(admittedFacts.conflictsStarted);
    await resolveAuthorized(
      secondRequest,
      { ...settled, stateVersion: settled.stateVersion + 1 },
      secondDecision,
    );
    return;
  }
  if (!possibleFollowup || possibleFollowup.kind !== "eligible")
    throw Error("missing old check candidate");
  const secondOwnerRequest = {
    request: secondRequest,
    expectedVersion: 30,
    decision: secondDecision,
  };
  const secondOwnerFacts = {
    ...secondPinned,
    ownerConflictDecision: secondDecision,
  };
  const former = resolverHistory.get(recoveryDecision.attemptId);
  if (!former?.effect || !former.completion)
    throw Error("former resolver observation");
  for (const lookup of [
    () => null,
    () => ({
      ...former,
      effect: { ...former.effect!, state: "uncertain" as const },
    }),
    () => ({
      ...former,
      effect: { ...former.effect!, state: "executing" as const },
    }),
    () => ({
      ...former,
      effect: { ...former.effect!, state: "reserved" as const },
    }),
    () => ({
      ...former,
      effect: {
        ...former.effect!,
        reservation: { ...former.effect!.reservation, id: "foreign-effect" },
      },
    }),
    () => ({ ...former, completion: null }),
    () => ({
      ...former,
      completion: {
        ...former.completion!,
        transition: {
          ...former.completion!.transition,
          expectedStateVersion: 30,
        },
      },
    }),
    () => ({
      ...former,
      completion: {
        ...former.completion!,
        transition: {
          ...former.completion!.transition,
          result: "failed" as const,
        },
      },
    }),
  ])
    expect(
      await recordStageConflictRecovery(
        secondOwnerRequest,
        secondOwnerFacts,
        { ...integrations, conflictRecoveryWork: lookup },
        denyRecovery,
      ),
    ).toMatchObject({
      kind: "rejected",
      reason: "conflict-recovery-not-settled",
    });
  for (const lookup of [() => undefined, () => possibleFollowup.attempt])
    expect(
      await recordStageConflictRecovery(
        secondOwnerRequest,
        secondOwnerFacts,
        { ...integrations, checkReservation: lookup },
        denyRecovery,
      ),
    ).toMatchObject({
      kind: "rejected",
      reason: "conflict-recovery-not-settled",
    });
  expect(
    await recordStageConflictRecovery(
      secondOwnerRequest,
      secondOwnerFacts,
      integrations,
      recoveryPort,
    ),
  ).toMatchObject({ kind: "recorded" });
  expect(retiredHistory[1]).toMatchObject([
    {
      kind: "stale-resolver",
      authorization: { permit: { id: recoveryDecision.id } },
      observation: {
        completion: { event: { attemptId: recoveryDecision.attemptId } },
      },
    },
  ]);
  request = secondRequest;
  const activeSecond = { ...secondPinned, stateVersion: 31 };
  const { prepared, resolution } = await resolveAuthorized(
    secondRequest,
    activeSecond,
    secondDecision,
  );
  expect(integrations.stageCheckGate(preKey)?.failures).toEqual(
    preGate.failures,
  );
  const resolvedFacts = {
    ...activeSecond,
    stateVersion: 35,
    candidate: prepared.candidate,
    checks: null,
    resolution,
    conflictsStarted: activeSecond.conflictsStarted + 1,
    sessionsStarted: activeSecond.sessionsStarted + 1,
    conflictSlot: {
      reservation: resolution.assignment.reservation,
      status: "resolved" as const,
      retry: null,
    },
  };
  expect(
    decideSyncCheck(
      {
        request,
        purpose: "pre-sync",
        expectedVersion: 35,
        recipeId: preFailure.recipeId,
        attemptId: "ordinary-check",
      },
      { ...resolvedFacts, checkSlot: null },
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  const before = await runCheck(
    "pre-sync",
    resolvedFacts,
    "second-owner-pre-retry",
  );
  const preFacts = { ...resolvedFacts, stateVersion: 37, checks: before };
  expect(storedChecks.get(preFailure.attemptId)?.execution.receipt.passed).toBe(
    false,
  );
  const preReview = await review("pre-sync", before, preFacts);
  // given: the complete card chain, current checks and independent sync review
  const syncCommand = {
    ...request,
    expectedVersion: 42,
    reservationId: "sync",
    candidate: prepared.candidate,
    commit,
    checkBindings: before.bindings,
    reviewId: preReview.id,
  };
  const syncFacts = {
    ...preFacts,
    stateVersion: 42,
    review: preReview,
    effectSlot: null,
  };
  // when: either piece of current evidence is unavailable
  const missingChecks = decideSyncCommit(
    syncCommand,
    { ...syncFacts, checks: null },
    integrations,
  );
  const missingReview = decideSyncCommit(
    syncCommand,
    { ...syncFacts, review: null },
    integrations,
  );
  // then: each denial identifies the missing proof and only the complete set permits a commit
  expect(missingChecks).toMatchObject({
    kind: "rejected",
    reason: "sync-checks-unverified",
  });
  expect(missingReview).toMatchObject({
    kind: "rejected",
    reason: "sync-evidence-unverified",
  });
  const intent = decideSyncCommit(syncCommand, syncFacts, integrations);
  if (intent.kind !== "eligible") throw Error("sync commit");
  const syncAuthority = {
    owner,
    reservationId: "sync",
    executor: "supervisor",
    leaseId: "supervisor",
    until: 50,
  };
  const syncEffect = {
    version: 43,
    reservation: intent.reservation,
    state: "reserved" as const,
    authority: syncAuthority,
    slot: { reservation: intent.reservation, state: "reserved" as const },
    sync: preReview.approval.binding,
    stageCheckGate: intent.expected.stageCheckGate,
    checkerHold: null,
    refHold: refEffectHold(intent.reservation, "reserved"),
  };
  const startSync = {
    kind: "start" as const,
    expectedVersion: 43,
    reservation: intent.reservation,
    authority: syncAuthority,
    now: 2,
    observation: null,
  };
  expect(decideEffect(startSync, syncEffect)).toMatchObject({
    kind: "eligible",
  });
  expect(
    decideEffect(startSync, { ...syncEffect, stageCheckGate: preGate }),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideEffect(startSync, {
      ...syncEffect,
      sync: { ...preReview.approval.binding, mainTip: ha },
    }),
  ).toMatchObject({ kind: "rejected" });
  if (firstResolver === "sync-interrupted") {
    const syncHistory = new Map<
      string,
      NonNullable<EffectIntent["expected"]["slot"]>
    >();
    let activeSlot: EffectIntent["expected"]["slot"] = null;
    let refVersion = 42;
    const applySync: SyncCommitPort["apply"] = async (proposal) => {
      if (
        proposal.reservation.expectedVersion !== refVersion ||
        proposal.expected.effectSlot?.reservation.id !==
          activeSlot?.reservation.id ||
        proposal.expected.effectSlot?.state !== activeSlot?.state
      )
        return "conflict";
      expect(proposal.expected.effectSlot).toEqual(activeSlot);
      if (activeSlot) syncHistory.set(activeSlot.reservation.id, activeSlot);
      activeSlot = { reservation: proposal.reservation, state: "reserved" };
      refVersion++;
      return "recorded";
    };
    expect(
      await reserveSyncCommit(
        {
          ...request,
          expectedVersion: 42,
          reservationId: "sync",
          candidate: prepared.candidate,
          commit,
          checkBindings: before.bindings,
          reviewId: preReview.id,
        },
        { ...preFacts, stateVersion: 42, review: preReview, effectSlot: null },
        integrations,
        { apply: applySync },
      ),
    ).toMatchObject({ kind: "reserved", reservationId: "sync" });
    expect(activeSlot).toEqual(syncEffect.slot);
    const freshTip = "4".repeat(40);
    const freshBranch = { ...secondBranch, mainTip: freshTip };
    const freshRequest = {
      ...secondRequest,
      branch: freshBranch,
      targetPinId: "sync-repin",
    };
    const advance = {
      from: secondTip,
      to: freshTip,
      ancestry: "forward" as const,
    };
    const cleanPreview = {
      ...freshBranch,
      kind: "clean" as const,
      base: h0,
      previewId: "sync-repin-preview",
      observedVersion: 44,
      tree: "3".repeat(40),
    };
    const changed = {
      ...preFacts,
      ...freshBranch,
      stateVersion: 43,
      preview: cleanPreview,
      ancestors: {
        ...preFacts.ancestors,
        taskHead: freshBranch.taskHead,
        mainTip: freshTip,
      },
      candidate: null,
      checks: null,
    };
    const repin = decideTargetPin(
      {
        request: freshRequest,
        id: "sync-repin",
        expectedVersion: 43,
        authority,
        advancement: advance,
      },
      { ...changed, authority, observedAdvancement: advance, now: 10 },
      integrations,
    );
    if (repin.kind !== "eligible") throw Error("reserve sync then repin");
    expect(
      decideTargetPin(
        {
          request: freshRequest,
          id: "sync-repin",
          expectedVersion: refVersion,
          authority,
          advancement: advance,
        },
        {
          ...changed,
          uncertain: true,
          authority,
          observedAdvancement: advance,
          now: 10,
        },
        integrations,
      ),
    ).toMatchObject({ kind: "paused", reason: "run-or-refs-unverified" });
    refVersion++;
    const freshFacts = { ...changed, stateVersion: 44, targetPin: repin.pin };
    const preview = decideSyncPreview(freshRequest, freshFacts, integrations);
    if (preview.kind !== "prepare-checks")
      throw Error("fresh clean sync preview");
    const { candidate } = preview;
    const newBinding = {
      ...freshBranch,
      targetPinId: repin.pin.id,
      previewId: candidate.previewId,
    };
    const absence = {
      id: "old-sync-not-started",
      reservationId: intent.reservation.id,
      owner,
      target: intent.reservation.target,
      status: "absent" as const,
    };
    let persisted: EffectIntent["expected"] = {
      ...syncEffect,
      version: 44,
      sync: newBinding,
      observation: absence,
    };
    expect(
      decideEffect(
        { ...startSync, expectedVersion: persisted.version, now: 10 },
        persisted,
      ),
    ).toMatchObject({ kind: "rejected", reason: "sync-inputs-stale" });
    const oldStart = decideEffect(startSync, syncEffect);
    if (oldStart.kind !== "eligible")
      throw Error("former sync start race fixture");
    const applyEffect = async (effect: EffectIntent) => {
      if (
        effect.expected.version !== persisted.version ||
        effect.expected.state !== persisted.state
      )
        return "conflict" as const;
      expect(effect.expected).toEqual(persisted);
      expect(effect.observation).toEqual(absence);
      persisted = {
        ...persisted,
        version: persisted.version + 1,
        state: effect.next,
        slot: { reservation: intent.reservation, state: effect.next },
      };
      activeSlot = persisted.slot;
      refVersion = persisted.version;
      return "recorded" as const;
    };
    expect(
      await recordEffect(
        {
          ...startSync,
          kind: "settle-unstarted",
          expectedVersion: 44,
          now: 11,
          observation: absence,
        },
        persisted,
        { apply: applyEffect },
      ),
    ).toMatchObject({ kind: "reconciled", state: "verified-absent" });
    expect(await applyEffect(oldStart.intent)).toBe("conflict");
    const predecessor = persisted.slot!;
    for (const status of ["reserved", "verified-absent"] as const)
      expect(
        await recordSyncHead(
          {
            expectedVersion: refVersion,
            reservationId: "sync",
            receiptId: "old-sync-head",
          },
          {
            version: refVersion,
            sync: { intent, status, receipt: null },
            observed: {
              ...secondBranch,
              taskHead: commit,
              commit,
              tree: mergeTree,
              parents: [h1, secondTip],
              clean: true,
            },
          },
          {
            apply: async () => {
              throw Error("retired sync cannot write a head receipt");
            },
          },
        ),
      ).toMatchObject({
        kind: "rejected",
        reason: "sync-reservation-unverified",
      });

    request = freshRequest;
    const checking = {
      ...freshFacts,
      stateVersion: 45,
      candidate,
      sessionsStarted: preFacts.sessionsStarted + 1,
    };
    const freshChecks = await runCheck(
      "pre-sync",
      checking,
      "repinned-sync-check",
    );
    const checked = { ...checking, stateVersion: 47, checks: freshChecks };
    const freshReview = await review(
      "pre-sync",
      freshChecks,
      checked,
      "repinned-sync-review",
    );
    const newCommit = {
      ...freshRequest,
      expectedVersion: 52,
      reservationId: "sync-replacement",
      candidate,
      commit: "2".repeat(40),
      checkBindings: freshChecks.bindings,
      reviewId: freshReview.id,
    };
    const commitFacts = {
      ...checked,
      stateVersion: 52,
      review: freshReview,
      effectSlot: predecessor,
    };
    for (const state of [
      "reserved",
      "executing",
      "uncertain",
      "observed",
    ] as const)
      expect(
        decideSyncCommit(
          newCommit,
          { ...commitFacts, effectSlot: { ...predecessor, state } },
          integrations,
        ),
      ).toMatchObject({ kind: "rejected" });
    expect(
      decideSyncCommit(
        newCommit,
        { ...commitFacts, review: preReview },
        integrations,
      ),
    ).toMatchObject({ kind: "rejected" });
    for (const oldReservation of [
      { ...predecessor.reservation, id: newCommit.reservationId },
      { ...predecessor.reservation, owner: { ...owner, runId: "another-run" } },
      { ...predecessor.reservation, expectedVersion: 51 },
      {
        ...predecessor.reservation,
        target: {
          ...intent.reservation.target,
          update: {
            ...intent.reservation.target.update,
            parents: [freshTip, secondTip] as const,
          },
        },
      },
    ])
      expect(
        decideSyncCommit(
          newCommit,
          {
            ...commitFacts,
            effectSlot: { ...predecessor, reservation: oldReservation },
          },
          integrations,
        ),
      ).toMatchObject({
        kind: "rejected",
        reason: "sync-effect-slot-unavailable",
      });
    const replaced = decideSyncCommit(newCommit, commitFacts, integrations);
    if (replaced.kind !== "eligible") throw Error("replace exact absent sync");
    expect(replaced).toMatchObject({
      effectKey: intent.effectKey,
      expected: {
        effectSlot: predecessor,
        pin: repin.pin,
        checkRecords: [storedChecks.get(freshChecks.receipts[0]!.attemptId)],
      },
    });
    refVersion = 52;
    expect(
      await reserveSyncCommit(newCommit, commitFacts, integrations, {
        apply: applySync,
      }),
    ).toMatchObject({
      kind: "reserved",
      reservationId: newCommit.reservationId,
    });
    expect(
      await reserveSyncCommit(newCommit, commitFacts, integrations, {
        apply: applySync,
      }),
    ).toMatchObject({ kind: "rejected", reason: "sync-state-conflict" });
    expect(syncHistory.get("sync")).toEqual(predecessor);
    const replacementAuthority = {
      ...syncAuthority,
      reservationId: newCommit.reservationId,
    };
    expect(
      await recordEffect(
        {
          ...startSync,
          expectedVersion: refVersion,
          now: 14,
          reservation: replaced.reservation,
          authority: replacementAuthority,
        },
        {
          version: refVersion,
          reservation: replaced.reservation,
          state: "reserved",
          slot: activeSlot,
          sync: newBinding,
          authority: replacementAuthority,
          stageCheckGate: replaced.expected.stageCheckGate,
          checkerHold: null,
          refHold: refEffectHold(replaced.reservation, "reserved"),
        },
        {
          apply: async (effect) => {
            expect(effect.expected.slot).toEqual(activeSlot);
            activeSlot = {
              reservation: replaced.reservation,
              state: effect.next,
            };
            refVersion++;
            return "recorded";
          },
        },
      ),
    ).toMatchObject({ kind: "started", state: "executing" });
    const merged = {
      ...freshBranch,
      taskHead: newCommit.commit,
      commit: newCommit.commit,
      tree: candidate.tree,
      parents: [h1, freshTip],
      clean: true,
    };
    expect(
      await recordSyncHead(
        {
          expectedVersion: refVersion,
          reservationId: replaced.reservation.id,
          receiptId: "replacement-head",
        },
        {
          version: refVersion,
          sync: { intent: replaced, status: "executing", receipt: null },
          observed: merged,
        },
        { apply: async () => "recorded" },
      ),
    ).toMatchObject({
      kind: "recorded",
      receipt: {
        reservationId: newCommit.reservationId,
        parents: [h1, freshTip],
        head: newCommit.commit,
      },
    });
    return;
  }
  const observed = {
    ...secondBranch,
    taskHead: commit,
    commit,
    tree: mergeTree,
    parents: [h1, secondTip],
    clean: true,
  };
  let headReceipt: SyncHeadReceipt | null = null;
  const unavailable = {
    version: 44,
    sync: { intent, status: "executing" as const, receipt: null },
    observed: { ...observed, parents: [secondTip, h1] },
  };
  expect(
    await recordSyncHead(
      { expectedVersion: 44, reservationId: "sync", receiptId: "sync-head" },
      unavailable,
      {
        apply: async () => {
          throw Error("reversed parents cannot be recorded");
        },
      },
    ),
  ).toMatchObject({ kind: "paused" });
  expect(
    await recordSyncHead(
      { expectedVersion: 44, reservationId: "sync", receiptId: "sync-head" },
      {
        version: 44,
        sync: { intent, status: "executing", receipt: null },
        observed,
      },
      {
        apply: async (x) => {
          headReceipt = x.receipt;
          return "recorded";
        },
      },
    ),
  ).toMatchObject({ kind: "recorded" });
  if (!headReceipt) throw Error("head receipt");
  const finalCandidate = { ...prepared.candidate, taskHead: commit };
  const postContext = {
    ...preFacts,
    ...observed,
    sessionsStarted: preFacts.sessionsStarted + 1,
    stateVersion: 45,
    syncHead: { intent, status: "recorded" as const, receipt: headReceipt },
    observedSync: observed,
    candidate: finalCandidate,
    checks: null,
  };
  const failed = await runCheck(
    "post-sync",
    postContext,
    "failed-final",
    false,
  );
  const failureReceipt = failed.receipts[0]!;
  const failedRecord = storedChecks.get(failed.receipts[0]!.attemptId);
  if (!failedRecord) throw Error("missing final failure record");
  const failedGate = integrations.stageCheckGate(
    stageCheckKey(failedRecord.attempt.subject),
  );
  if (!failedGate) throw Error("missing stage failure");
  expect(failedGate.failures).toEqual([
    {
      attemptId: failureReceipt.attemptId,
      recipeId: failureReceipt.recipeId,
      receiptId: failureReceipt.id,
      recordedVersion: 47,
    },
  ]);
  const pausedFacts = { ...postContext, stateVersion: 47, checks: failed };
  const automatic = {
    request,
    purpose: "post-sync" as const,
    expectedVersion: 47,
    recipeId: failureReceipt.recipeId,
    attemptId: "check-final",
  };
  expect(
    decideSyncCheck(
      automatic,
      { ...pausedFacts, checkSlot: null },
      integrations,
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  const beforeRetryVerify = {
    request,
    expectedVersion: 47,
    verificationId: "too-early-verification",
    eventId: "too-early",
  };
  const noWrite = async () => {
    throw Error("failed stage attempts cannot write verification or handoff");
  };
  expect(
    await recordSyncedStageVerification(
      beforeRetryVerify,
      { ...pausedFacts, review: null },
      integrations,
      { apply: noWrite },
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });
  expect(
    await finishSyncedStage(
      {
        state: approvedState,
        digest: input.digest,
        planRef,
        operator: input.operator,
        authority: input.authority,
        phase: "verified",
        observedHead: commit,
        observedTree: mergeTree,
        observedRef: "task",
        clean: true,
        action: "ready",
        acceptance: null,
        expectedVersion: 47,
        eventId: "too-early",
        verification: {
          id: "too-early",
          runId: owner.runId,
          planRef,
          head: commit,
          candidate: mergeTree,
        },
      },
      { ...pausedFacts, review: null },
      request,
      integrations,
      { apply: noWrite },
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-failed" });

  // The trusted owner may authorize one retry for this failed recipe and attempt.
  const ownerDecision = {
    kind: "retry-stage-check" as const,
    id: "owner-retry",
    actor: input.operator,
    proofId: "verified-owner-session",
    subject: failedGate.subject,
    failureReceiptId: failureReceipt.id,
    attemptId: "check-final",
  };
  const retry = { request, expectedVersion: 47, decision: ownerDecision };
  expect(
    await recordStageCheckRetry(
      retry,
      { ...pausedFacts, ownerDecision: null },
      integrations,
      { apply: noWrite },
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    await recordStageCheckRetry(
      retry,
      { ...pausedFacts, ownerDecision },
      integrations,
      {
        apply: async (intent) => {
          expect(
            stageGates.get(
              JSON.stringify(stageCheckKey(intent.expected.subject)),
            ),
          ).toEqual(intent.expected);
          stageGates.set(
            JSON.stringify(stageCheckKey(intent.next.subject)),
            intent.next,
          );
          return "recorded";
        },
      },
    ),
  ).toMatchObject({ kind: "recorded" });
  expect(
    decideSyncCheck(
      { ...automatic, expectedVersion: 48, attemptId: "other-attempt" },
      { ...pausedFacts, stateVersion: 48, checkSlot: null },
      integrations,
    ),
  ).toMatchObject({ kind: "paused" });
  const after = await runCheck(
    "post-sync",
    { ...postContext, stateVersion: 48 },
    "final",
  );
  expect(
    storedChecks.get(failureReceipt.attemptId)?.execution.receipt.passed,
  ).toBe(false);
  const postFacts = { ...postContext, stateVersion: 50, checks: after };
  const postReview = await review("post-sync", after, postFacts);
  const verificationHistory = new Map<string, SyncedVerificationRecord>();
  let position = {
    currentId: null as string | null,
    readyId: null as string | null,
  };
  const verificationLedger = {
    syncedVerification: (id: string) => verificationHistory.get(id) ?? null,
    verificationPosition: (runId: string, approvedRef: string) =>
      runId === owner.runId && approvedRef === owner.planRef ? position : null,
  };
  const verify = {
    request,
    expectedVersion: 55,
    verificationId: "final-verification",
    eventId: "final-verified",
  };
  const ready = {
    ...postFacts,
    sessionsStarted: postFacts.sessionsStarted + 1,
    stateVersion: 55,
    review: postReview,
  };
  // Reserving a newer mandatory attempt must supersede the old pass before that checker exits.
  const pending = decideSyncCheck(
    {
      request,
      purpose: "post-sync",
      expectedVersion: 55,
      recipeId: "stage-check",
      attemptId: "pending-final",
    },
    { ...ready, checkSlot: null },
    integrations,
  );
  if (pending.kind !== "eligible") throw Error("pending final check");
  const checkingSource = {
    ...integrations,
    stageCheckGate: () => pending.stageCheckGate,
  };
  expect(
    await recordSyncedStageVerification(
      { ...verify, expectedVersion: 56 },
      { ...ready, stateVersion: 56 },
      checkingSource,
      { apply: async () => "recorded" },
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-pending" });
  // then: fresh final evidence produces the receipt consumed by the ordinary F3b ready gate
  const persist: SyncedStagePort = {
    ...verificationLedger,
    apply: async (intent) => {
      expect(intent.expectedPosition).toEqual(position);
      expect(intent.record.evidence).toEqual(intent.expected);
      expect(verificationHistory.has(intent.record.verification.id)).toBe(
        false,
      );
      verificationHistory.set(intent.record.verification.id, intent.record);
      position = intent.nextPosition;
      return "recorded";
    },
  };
  expect(
    await recordSyncedStageVerification(
      verify,
      { ...ready, checks: before },
      integrations,
      persist,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    await recordSyncedStageVerification(verify, ready, integrations, persist),
  ).toMatchObject({ kind: "recorded", verification: { head: commit } });
  // Consumption also rejects a recorded review whose apparent effect was retagged to older evidence.
  const forgedProof = {
    ...postReview.approval.stageReview,
    checks: [
      {
        ...postReview.approval.stageReview.checks[0]!,
        receiptId: unusedBefore.receipts[0]!.id,
      },
    ],
  };
  const recordedEffect = postReview.effect.reservation;
  if (recordedEffect.target.kind !== "model") throw Error("review effect");
  const retagged = {
    ...recordedEffect,
    target: { ...recordedEffect.target, stageReview: forgedProof },
  };
  const forgedReview = {
    ...postReview,
    effect: { ...postReview.effect, reservation: retagged },
    completion: {
      ...postReview.completion,
      expected: {
        ...postReview.completion.expected,
        reservation: {
          ...postReview.completion.expected.reservation,
          target: retagged.target,
        },
      },
    },
  };
  expect(
    await recordSyncedStageVerification(
      verify,
      { ...ready, review: forgedReview },
      integrations,
      { apply: noWrite },
    ),
  ).toMatchObject({ kind: "rejected" });
  const firstRecord = verificationHistory.get(verify.verificationId);
  if (!firstRecord) throw Error("final verification");
  const verification = firstRecord.verification;
  const handoff = {
    state: approvedState,
    digest: input.digest,
    planRef,
    operator: input.operator,
    authority: input.authority,
    expectedVersion: 56,
    phase: "verified" as const,
    observedHead: commit,
    observedTree: mergeTree,
    observedRef: "task",
    clean: true,
    action: "ready" as const,
    verification,
    acceptance: null,
    eventId: "ready",
  };
  const attested = new Map<
    string,
    { verificationId: string; head: string; operator: string }
  >();
  const finishPort: SyncedFinishPort = {
    ...verificationLedger,
    apply: async (intent, expected) => {
      expect(expected.position).toEqual(position);
      expect(expected.record).toEqual(
        verificationHistory.get(intent.verification.id),
      );
      expect(expected.record.evidence).toEqual(expected.evidence);
      if (intent.action === "ready") {
        position = { ...position, readyId: intent.verification.id };
        return { kind: "recorded" };
      }
      const proof =
        intent.acceptance?.kind === "acceptance" &&
        attested.get(intent.acceptance.id);
      return {
        kind:
          proof &&
          proof.operator === intent.operator &&
          proof.head === intent.observedHead &&
          proof.verificationId === intent.verification.id
            ? "recorded"
            : "conflict",
      };
    },
  };
  expect(
    await finishSyncedStage(
      handoff,
      { ...ready, stateVersion: 56 },
      request,
      checkingSource,
      { ...finishPort, apply: noWrite },
    ),
  ).toMatchObject({ kind: "paused", reason: "mandatory-stage-check-pending" });
  expect(
    await finishSyncedStage(
      handoff,
      { ...ready, stateVersion: 56, review: forgedReview },
      request,
      integrations,
      { ...finishPort, apply: noWrite },
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    await finishSyncedStage(
      handoff,
      { ...ready, stateVersion: 56 },
      request,
      integrations,
      finishPort,
    ),
  ).toMatchObject({ kind: "ready" });
  expect(
    await finishSyncedStage(
      handoff,
      { ...ready, stateVersion: 56, mainTip: ha },
      request,
      integrations,
      finishPort,
    ),
  ).toMatchObject({ kind: "paused" });
  expect(
    await finishSyncedStage(
      handoff,
      { ...ready, stateVersion: 56, workerEffects: ["running"] },
      request,
      integrations,
      finishPort,
    ),
  ).toMatchObject({ kind: "paused" });
  // A fresh passing check and review at the same HEAD cannot revive the old verification or owner acceptance.
  const renewedChecks = await runCheck(
    "post-sync",
    { ...ready, stateVersion: 57 },
    "renewed-final",
  );
  const renewedFacts = { ...ready, stateVersion: 59, checks: renewedChecks };
  const renewedReview = await review(
    "post-sync",
    renewedChecks,
    renewedFacts,
    "renewed-post-sync",
  );
  const renewed = {
    ...renewedFacts,
    sessionsStarted: renewedFacts.sessionsStarted + 1,
    stateVersion: 64,
    review: renewedReview,
  };
  const oldAcceptance = {
    version: 1 as const,
    kind: "acceptance" as const,
    id: "accept-initial",
    planRef,
    operator: input.operator,
    head: commit,
    verificationReceiptId: handoff.verification.id,
  };
  attested.set(oldAcceptance.id, {
    head: commit,
    operator: input.operator,
    verificationId: oldAcceptance.verificationReceiptId,
  });
  expect(
    await finishSyncedStage(
      { ...handoff, expectedVersion: 64, eventId: "old-ready" },
      renewed,
      request,
      integrations,
      finishPort,
    ),
  ).toMatchObject({
    kind: "rejected",
    reason: "sync-stage-verification-stale",
  });
  expect(
    await finishSyncedStage(
      {
        ...handoff,
        expectedVersion: 64,
        phase: "ready",
        action: "accept",
        eventId: "old-accept",
        acceptance: oldAcceptance,
      },
      renewed,
      request,
      integrations,
      finishPort,
    ),
  ).toMatchObject({
    kind: "rejected",
    reason: "sync-stage-verification-stale",
  });
  // The old ID is immutable. New verification at the same HEAD needs fresh readiness and its own attestation.
  const newerVerify = {
    ...verify,
    expectedVersion: 64,
    verificationId: "renewed-verification",
    eventId: "renewed-verified",
  };
  expect(
    await recordSyncedStageVerification(
      { ...newerVerify, verificationId: verification.id },
      renewed,
      integrations,
      persist,
    ),
  ).toMatchObject({
    kind: "rejected",
    reason: "sync-verification-id-unavailable",
  });
  expect(
    await recordSyncedStageVerification(
      newerVerify,
      renewed,
      integrations,
      persist,
    ),
  ).toMatchObject({
    kind: "recorded",
    verification: { id: newerVerify.verificationId, head: commit },
  });
  expect(verificationHistory.get(verification.id)).toEqual(firstRecord);
  const freshRecord = verificationHistory.get(newerVerify.verificationId);
  if (!freshRecord) throw Error("renewed verification");
  const fresh = {
    ...handoff,
    verification: freshRecord.verification,
    expectedVersion: 65,
    eventId: "new-ready",
  };
  const currentVerificationFacts = { ...renewed, stateVersion: 65 };
  const freshAcceptance = {
    ...oldAcceptance,
    id: "accept-current",
    verificationReceiptId: fresh.verification.id,
  };
  attested.set(freshAcceptance.id, {
    head: commit,
    operator: input.operator,
    verificationId: fresh.verification.id,
  });
  expect(
    await finishSyncedStage(
      {
        ...fresh,
        phase: "ready",
        action: "accept",
        eventId: "premature-accept",
        acceptance: freshAcceptance,
      },
      currentVerificationFacts,
      request,
      integrations,
      { ...finishPort, apply: noWrite },
    ),
  ).toMatchObject({
    kind: "rejected",
    reason: "sync-stage-verification-stale",
  });
  expect(
    await finishSyncedStage(
      fresh,
      currentVerificationFacts,
      request,
      integrations,
      {
        ...finishPort,
        syncedVerification: () => ({
          ...freshRecord,
          evidence: firstRecord.evidence,
        }),
        apply: noWrite,
      },
    ),
  ).toMatchObject({
    kind: "rejected",
    reason: "sync-stage-verification-stale",
  });
  expect(
    await finishSyncedStage(
      { ...handoff, expectedVersion: 65, eventId: "superseded-ready" },
      currentVerificationFacts,
      request,
      integrations,
      { ...finishPort, apply: noWrite },
    ),
  ).toMatchObject({
    kind: "rejected",
    reason: "sync-stage-verification-stale",
  });
  expect(
    await finishSyncedStage(
      fresh,
      currentVerificationFacts,
      request,
      integrations,
      { ...finishPort, apply: async () => ({ kind: "conflict" }) },
    ),
  ).toMatchObject({ kind: "rejected", reason: "state-conflict" });
  expect(position.readyId).toBeNull();
  expect(
    await finishSyncedStage(
      fresh,
      currentVerificationFacts,
      request,
      integrations,
      finishPort,
    ),
  ).toMatchObject({ kind: "ready" });
  const acceptBase = {
    ...fresh,
    phase: "ready" as const,
    action: "accept" as const,
    expectedVersion: 66,
    eventId: "accepted",
  };
  const handoffFacts = { ...currentVerificationFacts, stateVersion: 66 };
  expect(
    await finishSyncedStage(
      { ...acceptBase, acceptance: oldAcceptance },
      handoffFacts,
      request,
      integrations,
      { ...finishPort, apply: noWrite },
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    await finishSyncedStage(
      { ...acceptBase, acceptance: freshAcceptance },
      handoffFacts,
      request,
      integrations,
      finishPort,
    ),
  ).toMatchObject({ kind: "accepted", verificationId: fresh.verification.id });
  expect(hc).not.toBe(commit);
}
