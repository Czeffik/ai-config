import { deliveryLink } from "../../../src/domain/delivery/links.js";
import {
  decideEffect,
  recordEffect,
} from "../../../src/domain/coordination/effects.js";
import {
  decideRoleLaunch,
  decideRoleCompletion,
} from "../../../src/domain/coordination/roles.js";
import { expect, it } from "vitest";
import {
  decideSyncPreview,
  decideResolution,
  decideSyncCommit,
  verifySyncCommit,
  reserveConflictRole,
  decideTargetPin,
} from "../../../src/domain/conflicts/sync.js";
import {
  fixture,
  h0,
  h1,
  workflowFixture,
  integrationLookup,
} from "../delivery/fixtures.js";
import { validProfile } from "../../fixtures.js";
import {
  savePlan,
  reviewPlan,
  approvePlan,
} from "../../../src/domain/plans/lifecycle.js";

const base = "c".repeat(40);
const candidate = "d".repeat(40);
const commit = "e".repeat(40);
const observedMain = "f".repeat(40);
const ref = `refs/heads/${validProfile().target.branch}`;
const initial = fixture();
const profile = validProfile();
profile.target.mainTip = observedMain;
profile.limits.conflictAttempts = 2;
const saved = savePlan({
  state: { ...initial.state, revision: 0, history: [] },
  profile,
  plan: initial.state.history[0]!.plan,
  operator: initial.operator,
  digest: initial.digest,
  at: "2026-01-01T00:00:00Z",
});
if (saved.kind !== "saved") throw Error("save");
const approval = {
  operator: initial.operator,
  digest: initial.digest,
  state: saved.state,
  planRef: saved.state.history[0]!.ref,
  at: "2026-01-01T00:01:00Z",
};
const reviewed = reviewPlan({
  ...approval,
  author: "author",
  reviewer: "reviewer",
  findings: [],
  reviewReceiptId: "plan-review",
});
if (reviewed.kind !== "reviewed") throw Error("review");
const approved = approvePlan({
  ...approval,
  state: reviewed.state,
  approvalProofId: "approval",
});
if (approved.kind !== "approved") throw Error("approve");
const f = { ...approval, state: approved.state };
const plan = {
  state: f.state,
  digest: f.digest,
  planRef: f.planRef,
  operator: f.operator,
};
const branch = {
  repository: f.state.repository,
  taskRef: ref,
  taskHead: h0,
  mainRef: "refs/heads/main",
  mainTip: observedMain,
};
const provenance = {
  ...branch,
  base,
  previewId: "preview",
  observedVersion: 2,
};
const request = {
  plan,
  branch,
  links: [],
  planTaskIntent: f.state.history[0]!.plan.goal,
};
const clean = { ...provenance, kind: "clean" as const, tree: candidate };
const conflict = {
  ...provenance,
  kind: "conflict" as const,
  hunks: [{ path: "src/current.ts", content: "conflict" }],
  targetHistory: [observedMain],
  ambiguous: false,
};
const facts = {
  ...branch,
  preview: clean,
  ancestors: { base, taskHead: h0, mainTip: observedMain },
  stateVersion: 2,
  conflictsStarted: 0,
  conflictSlot: null,
  sessionsStarted: 0,
  spentUsd: "0",
  uncertain: false,
};

function completeConflictFixture() {
  // A real F3b direct-child receipt covers this plan's only card, including its
  // independently checked result and stored code-review proof.
  const source = workflowFixture().link("A", h0, h1);
  const cardId = "card-1";
  const recipeId = "card-check";
  const checked = {
    ...source.checkReceipts[0]!,
    planRef: f.planRef,
    cardId,
    recipeId,
  };
  const link = {
    ...source,
    planRef: f.planRef,
    cardId,
    checkReceipts: [checked],
    checkBindings: [{ recipeId, receiptId: checked.id }],
    attempts: { [recipeId]: checked.attemptId },
    review: {
      ...source.review,
      planRef: f.planRef,
      worker: "worker-" + cardId,
    },
  };
  const completeBranch = { ...branch, taskHead: h1 };
  const links = [deliveryLink.parse(link)];
  return {
    request: { ...request, branch: completeBranch, links },
    branch: completeBranch,
    prior: {
      ...facts,
      ...completeBranch,
      preview: { ...conflict, taskHead: h1, base: h0 },
      ancestors: { base: h0, taskHead: h1, mainTip: observedMain },
    },
    observedChain: { state: f.state, operator: f.operator, links },
    source: {
      ...integrationLookup(link),
      digest: f.digest,
      stageCheckGate: () => null,
    },
  };
}

it("uses the approved local branch and exact pinned parents even when the preview is clean", () => {
  // given: an approved pin, exact current refs and independently observed clean preview
  const outcome = decideSyncPreview(request, facts, {});
  // when: selecting the next action
  expect(outcome).toMatchObject({
    kind: "prepare-checks",
    candidate: { base, tree: candidate, taskHead: h0, mainTip: observedMain },
    invalidate: ["checks", "review", "verification"],
  });
  // then: task or main drift pauses and main never receives a commit
  expect(
    decideSyncPreview(request, { ...facts, taskHead: h1 }, {}),
  ).toMatchObject({ kind: "paused" });
  expect(
    decideSyncPreview(request, { ...facts, mainTip: h1 }, {}),
  ).toMatchObject({ kind: "paused" });
  expect(
    decideSyncPreview(
      { ...request, branch: { ...branch, taskRef: "refs/heads/main" } },
      facts,
      {},
    ),
  ).toMatchObject({ kind: "rejected" });
});

it("delegates true conflicts with bounded scope and history, and pauses material ambiguity", () => {
  // given: exact conflict context
  const outcome = decideSyncPreview(
    request,
    { ...facts, preview: conflict },
    {},
  );
  // when: selecting conflict resolution
  expect(outcome).toMatchObject({
    kind: "resolve",
    role: "implementer",
    packet: {
      base,
      taskHead: h0,
      mainTip: observedMain,
      scope: ["src/**"],
      intent: "goal",
      hunks: conflict.hunks,
      targetHistory: [observedMain],
    },
  });
  // then: ambiguity, out-of-scope conflicts and exhausted limits cannot start a role
  expect(
    decideSyncPreview(
      request,
      { ...facts, preview: { ...conflict, ambiguous: true } },
      {},
    ),
  ).toMatchObject({ kind: "paused" });
  expect(
    decideSyncPreview(
      request,
      {
        ...facts,
        preview: {
          ...conflict,
          hunks: [{ path: "other/file", content: "edit" }],
        },
      },
      {},
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideSyncPreview(
      request,
      { ...facts, preview: conflict, conflictsStarted: 500 },
      {},
    ),
  ).toMatchObject({ kind: "paused" });
  if (outcome.kind !== "resolve") throw Error("conflict");
});

it("pauses a clean sync before evidence verification while cards are pending", () => {
  // given: a clean candidate with an incomplete card chain
  const preview = decideSyncPreview(request, facts, {});
  if (preview.kind !== "prepare-checks") throw Error("preview");
  const command = {
    ...request,
    expectedVersion: 2,
    reservationId: "sync",
    candidate: preview.candidate,
    commit,
    checkBindings: [],
    reviewId: "review",
  };
  // when: requesting a sync before completing the cards
  // then: the incomplete chain blocks the commit first
  expect(
    decideSyncCommit(
      command,
      {
        ...facts,
        candidate: preview.candidate,
        checks: null,
        review: null,
        effectSlot: null,
      },
      {},
    ),
  ).toMatchObject({ kind: "paused", reason: "sync-cards-pending" });
});

it("recovers only the two ordered parents on the approved task ref", () => {
  // given: the observed task commit matches both parents of the planned merge
  const exact = {
    ...branch,
    taskHead: commit,
    commit,
    tree: candidate,
    parents: [h0, observedMain],
    clean: true,
  };
  const expected = { ...branch, commit, tree: candidate };
  // when: the trusted observation is compared with the intent
  expect(verifySyncCommit(expected, exact)).toMatchObject({ kind: "verified" });
  // then: a single parent, reversed parents or a different ref cannot recover it
  expect(verifySyncCommit(expected, { ...exact, parents: [h0] })).toMatchObject(
    { kind: "paused" },
  );
  expect(
    verifySyncCommit(expected, { ...exact, parents: [observedMain, h0] }),
  ).toMatchObject({ kind: "paused" });
  expect(
    verifySyncCommit(expected, { ...exact, taskRef: "refs/heads/main" }),
  ).toMatchObject({ kind: "paused" });
});

it("pins a forward main update under the active run and rejects a stale or unrelated pin", () => {
  // given: local main moved forward while the approved plan stayed unchanged
  const advanced = "9".repeat(40);
  const updated = { ...branch, mainTip: advanced };
  const command = { ...request, branch: updated, targetPinId: "runtime-pin" };
  const current = {
    ...facts,
    ...updated,
    preview: { ...clean, mainTip: advanced },
    ancestors: { ...facts.ancestors, mainTip: advanced },
  };
  const authority = {
    owner: {
      runId: f.state.runId,
      planRef: f.planRef,
      repository: f.state.repository,
    },
    leaseId: "supervisor",
    operator: f.operator,
    status: "active" as const,
    leaseUntil: 50,
  };
  const attempt = {
    request: command,
    id: "runtime-pin",
    expectedVersion: 2,
    authority,
    advancement: {
      from: observedMain,
      to: advanced,
      ancestry: "forward" as const,
    },
  };
  // when: the running owner records an independently observed pin
  expect(decideSyncPreview(command, current, {})).toMatchObject({
    kind: "paused",
  });
  const decision = decideTargetPin(
    attempt,
    {
      ...current,
      authority,
      observedAdvancement: attempt.advancement,
      now: 10,
    },
    {},
  );
  if (decision.kind !== "eligible") throw Error("pin");
  // then: that exact pin authorizes recomputing on the new tip without revising the plan
  expect(
    decideSyncPreview(command, { ...current, targetPin: decision.pin }, {}),
  ).toMatchObject({
    kind: "prepare-checks",
    candidate: { mainTip: advanced, targetPinId: "runtime-pin" },
  });
  expect(
    decideSyncPreview(
      command,
      { ...current, targetPin: { ...decision.pin, taskHead: h1 } },
      {},
    ),
  ).toMatchObject({ kind: "paused" });
  expect(
    decideTargetPin(
      attempt,
      {
        ...current,
        authority,
        observedAdvancement: attempt.advancement,
        now: 50,
      },
      {},
    ),
  ).toMatchObject({ kind: "paused" });
});

it("keeps a partial-chain conflict preview available without reserving a model role", () => {
  // given: an approved but incomplete card chain and an exact conflict preview
  const prior = { ...facts, preview: conflict };
  expect(request.links).toHaveLength(0);
  expect(decideSyncPreview(request, prior, {})).toMatchObject({
    kind: "resolve",
    intake: "waiting-for-cards",
  });
  // when: requesting the conflict role for the same trusted refs
  const result = reserveConflictRole(
    {
      expectedVersion: 2,
      assignmentId: "assignment",
      attemptId: "attempt",
      generation: 1,
    },
    request,
    prior,
    {},
  );
  // then: preview availability cannot spend a model session
  expect(result).toMatchObject({
    kind: "paused",
    reason: "sync-cards-pending",
  });
  // A freshly persisted, authorized target pin leaves the same card gate in force.
  const newer = "9".repeat(40);
  const moved = { ...branch, mainTip: newer };
  const movedRequest = { ...request, branch: moved, targetPinId: "new-pin" };
  const current = {
    ...prior,
    ...moved,
    preview: { ...conflict, mainTip: newer, targetHistory: [newer] },
    ancestors: { ...prior.ancestors, mainTip: newer },
  };
  const authority = {
    owner: {
      runId: f.state.runId,
      planRef: f.planRef,
      repository: f.state.repository,
    },
    leaseId: "supervisor",
    operator: f.operator,
    status: "active" as const,
    leaseUntil: 50,
  };
  const advancement = {
    from: observedMain,
    to: newer,
    ancestry: "forward" as const,
  };
  const pin = decideTargetPin(
    {
      request: movedRequest,
      id: "new-pin",
      expectedVersion: 2,
      authority,
      advancement,
    },
    { ...current, authority, observedAdvancement: advancement, now: 1 },
    {},
  );
  if (pin.kind !== "eligible") throw Error("retry target pin");
  expect(
    reserveConflictRole(
      {
        expectedVersion: 3,
        assignmentId: "assignment",
        attemptId: "attempt",
        generation: 1,
      },
      movedRequest,
      { ...current, stateVersion: 3, targetPin: pin.pin },
      {},
    ),
  ).toMatchObject({ kind: "paused", reason: "sync-cards-pending" });
});
it("main drift and the stage owner pause block a reserved conflict model launch", async () => {
  const { request, branch, prior, observedChain, source } =
    completeConflictFixture();
  const authorized = reserveConflictRole(
    {
      expectedVersion: 2,
      assignmentId: "conflict-assignment",
      attemptId: "conflict-attempt",
      generation: 1,
    },
    request,
    prior,
    source,
  );
  if (authorized.kind !== "eligible") throw Error("reserve");
  const a = authorized.reservation.approval;
  const worktree = {
    ...a.owner,
    id: "view",
    claimId: "claim",
    generation: a.generation,
    attemptId: a.attemptId,
    path: "/isolated/view",
    ref: "refs/heads/codex/view",
    head: a.head,
    access: "write" as const,
  };
  const assignment = {
    ...a.owner,
    id: a.assignmentId,
    attemptId: a.attemptId,
    generation: a.generation,
    role: "conflict-resolution" as const,
    scope: { kind: "sync" as const, previewId: a.previewId },
    actor: "worker",
    sessionId: "session",
    profileId: a.profileId,
    requested: a.settings,
    worktree,
    files: a.files,
    input: a.input,
    reviewId: null,
    toolPolicy: "restricted-v1" as const,
  };
  const advanced = { ...prior, stateVersion: 3, mainTip: h1 };
  expect(decideSyncPreview(request, advanced, source)).toMatchObject({
    kind: "paused",
    reason: "stale-refs",
  });
  const launch = {
    assignment,
    expectedVersion: 3,
    reservationId: "launch",
    observedHead: branch.taskHead,
    environment: {
      assignmentId: assignment.id,
      worktree,
      settings: a.settings,
      input: a.input,
      mode: "isolated" as const,
      gitWrite: false,
      stateWrite: false,
      restricted: true,
    },
  };
  const authorizedFacts = {
    assignment,
    approval: a,
    registered: worktree,
    stateVersion: 3,
    approvalProofId: a.approvalProofId,
    planReviewId: a.planReviewId,
    effectSlot: null,
    sync: a.binding,
    conflictPacket: a.packet,
    conflictChain: observedChain,
    stageCheckGate: null,
  };
  expect(
    decideRoleLaunch(
      launch,
      {
        ...authorizedFacts,
        sync: { ...a.binding, mainTip: h1 },
      },
      source,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideRoleLaunch(
      launch,
      { ...authorizedFacts, conflictChain: { ...observedChain, links: [] } },
      source,
    ),
  ).toMatchObject({ kind: "rejected" });
  const launched = decideRoleLaunch(launch, authorizedFacts, source);
  if (launched.kind !== "eligible") throw Error("initial launch");
  const reservation = launched.reservation;
  const authority = {
    owner: a.owner,
    reservationId: reservation.id,
    executor: "supervisor",
    leaseId: "supervisor",
    until: 20,
  };
  const state = {
    version: 4,
    reservation,
    state: "reserved" as const,
    authority,
    slot: { reservation, state: "reserved" as const },
    sync: a.binding,
    conflictPacket: a.packet,
    conflictChain: observedChain,
    stageCheckGate: null,
  };
  const command = {
    kind: "start" as const,
    expectedVersion: 4,
    reservation,
    authority,
    now: 10,
    observation: null,
  };
  expect(decideEffect(command, state, source)).toMatchObject({
    kind: "eligible",
  });
  // A reserved effect still needs the actual run's current pre-sync pause state before any spend.
  const pausedStage = {
    subject: {
      owner: a.owner,
      binding: a.binding,
      tree: candidate,
      phase: "pre-sync" as const,
      sourceId: "failed-preview",
      generation: 1,
    },
    failures: [
      {
        attemptId: "failed",
        recipeId: "stage-check",
        receiptId: "failure",
        recordedVersion: 2,
      },
    ],
    retry: null,
    current: [],
    pending: [],
  };
  expect(
    decideRoleLaunch(
      launch,
      { ...authorizedFacts, stageCheckGate: pausedStage },
      source,
    ),
  ).toMatchObject({ kind: "rejected", reason: "mandatory-stage-check-failed" });
  expect(
    decideRoleLaunch(
      launch,
      {
        ...authorizedFacts,
        stageCheckGate: {
          ...pausedStage,
          failures: [],
          retry: {
            id: "authorized-check",
            actor: f.operator,
            proofId: "owner",
            attemptId: "retry-check",
            recipeId: "stage-check",
            failureReceiptId: "failure",
            authorizedVersion: 3,
          },
        },
      },
      source,
    ),
  ).toMatchObject({ kind: "rejected", reason: "mandatory-stage-check-failed" });
  expect(
    decideEffect(command, { ...state, stageCheckGate: pausedStage }, source),
  ).toMatchObject({ kind: "rejected", reason: "mandatory-stage-check-failed" });
  expect(
    await recordEffect(
      command,
      { ...state, stageCheckGate: pausedStage },
      {
        ...source,
        apply: async () => {
          throw Error("paused stage must not request the start write");
        },
      },
    ),
  ).toMatchObject({ kind: "rejected", reason: "mandatory-stage-check-failed" });

  expect(
    decideEffect(
      command,
      { ...state, sync: { ...a.binding, mainTip: h1 } },
      source,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideEffect(
      command,
      {
        ...state,
        conflictPacket: {
          ...a.packet,
          hunks: [{ path: "src/current.ts", content: "changed" }],
        },
      },
      source,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideEffect(
      command,
      { ...state, conflictChain: { ...observedChain, links: [] } },
      source,
    ),
  ).toMatchObject({ kind: "rejected", reason: "sync-cards-unverified" });
  // and: only the same durable model effect and independently observed terminal result can prepare a tree
  const proposed = {
    packet: a.packet,
    previewId: a.previewId,
    assignmentId: assignment.id,
    attemptId: assignment.attemptId,
    worker: assignment.actor,
    tree: candidate,
    changedPaths: ["src/current.ts"],
    unresolvedPaths: [],
    observationId: "result",
    stopped: true,
  };
  const observed = {
    assignment,
    reservationId: reservation.id,
    observationId: "result",
    exit: "stopped" as const,
    observed: { model: null, effort: null },
    result: {
      kind: "resolution" as const,
      tree: proposed.tree,
      changedPaths: proposed.changedPaths,
      unresolvedPaths: [],
    },
  };
  const complete = decideRoleCompletion(
    {
      assignment,
      expectedVersion: 5,
      reservationId: reservation.id,
      transitionId: "complete",
      eventId: "resolved-event",
      observationId: "result",
    },
    {
      version: 5,
      role: { reservation, state: "executing" },
      observation: observed,
      previous: null,
    },
  );
  if (complete.kind !== "eligible") throw Error("verified resolver exit");
  const resolutionFacts = {
    branch,
    observation: proposed,
    assignment: {
      assignmentId: assignment.id,
      worker: assignment.actor,
      reservation: authorized.reservation,
    },
    effect: { reservation, state: "observed" as const },
    completion: complete.intent,
  };
  expect(decideResolution(proposed, resolutionFacts)).toMatchObject({
    kind: "prepare-checks",
    candidate: {
      tree: candidate,
      taskHead: h1,
      mainTip: observedMain,
      resolution: {
        assignmentId: assignment.id,
        reservationId: reservation.id,
        resultEventId: "resolved-event",
      },
    },
  });
  expect(
    decideResolution(proposed, {
      ...resolutionFacts,
      effect: {
        reservation: { ...reservation, id: "other-launch" },
        state: "observed",
      },
    }),
  ).toMatchObject({ kind: "rejected" });
  const escaped = {
    ...proposed,
    changedPaths: [...proposed.changedPaths, "outside"],
  };
  expect(
    decideResolution(escaped, { ...resolutionFacts, observation: escaped }),
  ).toMatchObject({ kind: "rejected" });
  const reassigned = { ...proposed, assignmentId: "other-assignment" };
  expect(
    decideResolution(reassigned, {
      ...resolutionFacts,
      observation: reassigned,
      assignment: {
        ...resolutionFacts.assignment,
        assignmentId: reassigned.assignmentId,
      },
    }),
  ).toMatchObject({ kind: "rejected" });
});

it("advanced conflict counters do not permit another unresolved attempt for the same preview", () => {
  const { request, prior, source } = completeConflictFixture();
  const first = reserveConflictRole(
    {
      expectedVersion: 2,
      assignmentId: "assignment-one",
      attemptId: "attempt-one",
      generation: 1,
    },
    request,
    prior,
    source,
  );
  if (first.kind !== "eligible") throw Error("first conflict");
  const retry = {
    id: "authorized-retry",
    previousAttemptId: "attempt-one",
    nextAttemptId: "attempt-two",
  };
  const later = {
    ...prior,
    stateVersion: 3,
    conflictsStarted: 1,
    sessionsStarted: 1,
  };
  const next = {
    expectedVersion: 3,
    assignmentId: "assignment-two",
    attemptId: "attempt-two",
    generation: 2,
    retryId: retry.id,
  };
  expect(
    reserveConflictRole(
      next,
      request,
      {
        ...later,
        conflictSlot: {
          reservation: first.reservation,
          status: "verified-stopped",
          retry,
        },
      },
      source,
    ),
  ).toMatchObject({ kind: "eligible" });
  expect(
    reserveConflictRole(
      next,
      request,
      {
        ...later,
        conflictSlot: {
          reservation: first.reservation,
          status: "uncertain",
          retry,
        },
      },
      source,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    reserveConflictRole(
      {
        expectedVersion: 3,
        assignmentId: "assignment-two",
        attemptId: "attempt-two",
        generation: 2,
      },
      request,
      {
        ...prior,
        stateVersion: 3,
        conflictsStarted: 1,
        sessionsStarted: 1,
        conflictSlot: {
          reservation: first.reservation,
          status: "running",
          retry: null,
        },
      },
      source,
    ),
  ).toMatchObject({ kind: "rejected" });
});
