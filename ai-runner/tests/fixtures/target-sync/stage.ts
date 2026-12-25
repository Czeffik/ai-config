import {
  decideSyncCheck,
  decideSyncCommit,
  decideSyncReview,
  recordSyncCheck,
  recordSyncReview,
  type SyncCheckRecord,
  type SyncReviewRecord,
} from "../../../src/domain/conflicts/sync.js";
import { machineReceipt } from "../../../src/domain/evidence.js";
import type { StageCheckGate } from "../../../src/domain/conflicts/checks.js";
import {
  decideRoleLaunch,
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import { previewTargetSync } from "../../../src/interfaces/target-sync/preview.js";
import { port as f7aFacts } from "../../unit/review/fixtures.js";
import { syncAuthority } from "./authority.js";

type TestContext = Awaited<ReturnType<typeof syncAuthority>>;

export async function stageCheck(
  context: TestContext,
  candidate: NonNullable<Parameters<typeof decideSyncCheck>[1]["candidate"]>,
  resolution?: Parameters<typeof decideSyncCheck>[1]["resolution"],
) {
  const { fixture, request, profile } = context;
  const facts = {
    ...context.facts,
    stateVersion: 15,
    candidate,
    checks: null,
    reviewSlot: null,
    workerEffects: [],
    ...(resolution ? { resolution } : {}),
  };
  let gate: StageCheckGate | null = null;
  let stored: SyncCheckRecord | null = null;
  const source = {
    ...context.source,
    stageCheckGate: () => gate,
    syncCheck: (id: string) => (stored?.attempt.id === id ? stored : null),
  };
  const authorized = decideSyncCheck(
    {
      request,
      purpose: "pre-sync",
      expectedVersion: facts.stateVersion,
      recipeId: "stage-check",
      attemptId: "target-stage-check",
    },
    { ...facts, checkSlot: null },
    source,
  );
  if (authorized.kind !== "eligible")
    throw Error("check: " + authorized.reason);
  const { attempt } = authorized;
  const taskSource = fixture.git("show", `${candidate.tree}:src/file`);
  const mainInventory = fixture.git("show", `${candidate.tree}:main-only`);
  const passed =
    taskSource.includes("retain task behavior") &&
    mainInventory === "main inventory" &&
    (!resolution || taskSource.includes("retain main behavior"));
  const recipe = profile.checks.find(
    ({ recipeId }) => recipeId === "stage-check",
  )!;
  const assertion = recipe.assertions[1] as { digest: string };
  const receipt = machineReceipt.parse({
    version: 1 as const,
    kind: "check" as const,
    id: "stage-pass",
    runId: candidate.owner.runId,
    planRef: candidate.owner.planRef,
    recipeId: recipe.recipeId,
    attemptId: attempt.id,
    candidate: candidate.tree,
    checkerDigest: profile.checker.digest,
    imageId: profile.checker.imageId,
    checkId: recipe.name,
    argv: recipe.argv,
    assertions: recipe.assertions,
    observedExitCode: passed ? 0 : 1,
    observedDigest: assertion.digest,
    passed,
    scope: "stage" as const,
  });
  const version = attempt.reservedVersion;
  const execution = {
    id: "check-observed",
    attemptId: attempt.id,
    subject: attempt.subject,
    startedVersion: version,
    observedVersion: version,
    receipt,
  };
  gate = authorized.stageCheckGate;
  const checked = await recordSyncCheck(
    {
      expectedVersion: version,
      attemptId: attempt.id,
      observationId: execution.id,
    },
    { version, attempt, execution, previous: null, stageCheckGate: gate },
    {
      async apply(record, _, stage) {
        stored = record;
        if (stage) gate = stage.next;
        return "recorded";
      },
    },
  );
  if (checked.kind !== "recorded")
    throw Error("record check: " + JSON.stringify(checked));
  const checks = {
    candidate,
    bindings: [{ recipeId: receipt.recipeId, receiptId: receipt.id }],
    attempts: { [recipe.recipeId]: attempt.id },
    receipts: [receipt],
  };
  return {
    source,
    facts: { ...facts, checks, stateVersion: version + 1 },
    passed,
  };
}

export async function reviewedCleanSync(roots: string[]) {
  const context = await syncAuthority(roots, "clean");
  const { request, profile, owner, integration, fixture, git } = context;
  const preview = previewTargetSync(
    integration,
    request,
    context.facts,
    "preview",
    context.source,
    git,
  );
  if (!preview.observed || preview.decision.kind !== "prepare-checks")
    throw Error("Expected clean preview");
  const { candidate } = preview.decision;
  const { facts, source, passed } = await stageCheck(
    { ...context, facts: { ...context.facts, ...preview.observed } },
    candidate,
  );
  if (!passed)
    throw Error("Expected both compatible contributions to be present");

  const reviewId = "independent-sync-review";
  const assignment: ModelAssignment = {
    ...owner,
    id: "review",
    attemptId: "review-attempt",
    generation: 1,
    role: "reviewer",
    scope: { kind: "stage" },
    actor: "independent-reviewer",
    sessionId: "review-session",
    profileId: profile.id,
    requested: profile.roles.reviewer,
    worktree: {
      ...integration,
      id: "review-view",
      claimId: "review-claim",
      attemptId: "review-attempt",
      path: fixture.worktreeRoot + "/review",
      ref: "refs/heads/codex/review",
      access: "read",
    },
    files: [],
    input: candidate.tree,
    reviewId,
    toolPolicy: "restricted-v1",
    reviewSubject: {
      worker: request.plan.operator,
      ref: candidate.taskRef,
      head: candidate.taskHead,
      claimId: null,
      generation: null,
      workerAttemptId: null,
    },
  };
  const approved = decideSyncReview(
    {
      request,
      purpose: "pre-sync",
      expectedVersion: facts.stateVersion,
      assignment,
    },
    facts,
    source,
  );
  if (approved.kind !== "eligible")
    throw Error("stage review: " + approved.reason);
  const { approval } = approved;
  const launch = decideRoleLaunch(
    {
      assignment,
      expectedVersion: facts.stateVersion + 1,
      reservationId: "launch-review",
      observedHead: candidate.taskHead,
      environment: {
        assignmentId: assignment.id,
        worktree: assignment.worktree,
        settings: assignment.requested,
        input: assignment.input,
        mode: "isolated",
        gitWrite: false,
        stateWrite: false,
        restricted: true,
      },
    },
    {
      assignment,
      approval,
      registered: assignment.worktree,
      sync: approval.binding,
      stageCheckGate: approved.expected.stageCheckGate,
      stateVersion: facts.stateVersion + 1,
      effectSlot: null,
      approvalProofId: approval.approvalProofId,
      planReviewId: approval.planReviewId,
    },
  );
  if (launch.kind !== "eligible")
    throw Error("launch review: " + launch.reason);
  const { reservation } = launch;
  const observation = {
    assignment,
    reservationId: reservation.id,
    observationId: "review-observed",
    exit: "stopped" as const,
    observed: {
      model: assignment.requested.model,
      effort: assignment.requested.effort,
    },
    result: {
      kind: "review" as const,
      submission: {
        reviewId,
        reviewer: assignment.actor,
        ref: candidate.taskRef,
        tree: candidate.tree,
        findings: [],
      },
    },
  };
  const version = facts.stateVersion + 3;
  const recorded: { value?: RoleCompletionIntent } = {};
  const completed = await recordRoleCompletion(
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
          ref: candidate.taskRef,
          tree: candidate.tree,
          scope: "stage",
        },
      }),
    },
    {
      async apply(intent) {
        recorded.value = intent;
        return "recorded";
      },
    },
  );
  if (completed.kind !== "recorded" || !recorded.value)
    throw Error("record review outcome");
  const stored: { value?: SyncReviewRecord } = {};
  const review = await recordSyncReview(
    { expectedVersion: version + 1, reviewId },
    {
      version: version + 1,
      approval,
      completion: recorded.value,
      effect: { reservation, state: "observed" },
      previous: null,
    },
    {
      ...source,
      async apply(record) {
        stored.value = record;
        return "recorded";
      },
    },
  );
  if (review.kind !== "recorded" || !stored.value)
    throw Error("record stage review");
  const prepared = git.prepare(
    integration,
    candidate,
    candidate.tree,
    fixture.signature,
  );
  const command = {
    ...request,
    expectedVersion: version + 2,
    reservationId: "sync",
    candidate,
    commit: prepared.update.commit,
    checkBindings: facts.checks.bindings,
    reviewId,
  };
  const commitFacts = {
    ...facts,
    stateVersion: command.expectedVersion,
    review: stored.value,
    effectSlot: null,
  };
  const commit = decideSyncCommit(command, commitFacts, source);
  if (commit.kind !== "eligible") throw Error("commit: " + commit.reason);
  return {
    ...context,
    commit,
    prepared,
    commitInput: { command, facts: commitFacts, source },
  };
}
