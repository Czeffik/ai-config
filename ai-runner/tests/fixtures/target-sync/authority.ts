import {
  decideTargetPin,
  reserveConflictRole,
} from "../../../src/domain/conflicts/sync.js";
import type { EffectIntent } from "../../../src/domain/coordination/effects.js";
import { decideRoleLaunch } from "../../../src/domain/coordination/roles.js";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import { deliveryLink } from "../../../src/domain/delivery/links.js";
import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import { LocalTargetSync } from "../../../src/infrastructure/target-sync/git.js";
import { validProfile } from "../../fixtures.js";
import {
  digest,
  integrationLookup,
  workflowFixture,
} from "../../unit/delivery/fixtures.js";
import { syncRepository } from "./repository.js";

export async function syncAuthority(
  roots: string[],
  kind: "clean" | "conflict",
) {
  const fixture = await syncRepository(roots, kind);
  const { binding, head } = fixture;
  const profile = validProfile();
  // Bound the scripted launcher independently if it misses the case cancellation.
  if (kind === "conflict") profile.limits.timeoutSeconds = 4;
  profile.target = {
    repository: binding.repository,
    branch: binding.taskRef.slice("refs/heads/".length),
    mainTip: head,
  };
  // Reuse a complete F3b receipt fixture for the actual Git task parent/tip.
  const sourceCard = workflowFixture().link("A", head, binding.taskHead);
  profile.cards = [{ id: "A", allowedFiles: ["src/**"] }];
  profile.checks[0] = {
    ...profile.checks[0]!,
    recipeId: sourceCard.checkBindings[0]!.recipeId,
    cardId: "A",
  };
  const operator = profile.identity.operator;
  const goal = "Retain the task and main behaviors.";
  const saved = savePlan({
    state: {
      runId: "run",
      repository: fixture.repository,
      head,
      owner: operator,
      revision: 0,
      history: [],
      questions: [],
    },
    profile,
    plan: {
      author: "author",
      goal,
      constraints: [],
      acceptance: ["Both behaviors run successfully."],
      cards: [
        {
          id: "A",
          outcome: "Retain the task behavior.",
          dependsOn: [],
          allowedFiles: ["src/**"],
        },
      ],
    },
    operator,
    digest,
    at: "2026-01-01T00:00:00Z",
  });
  if (saved.kind !== "saved") throw Error("save");
  const planRef = saved.state.history[0]!.ref;
  const proof = { operator, digest, planRef, at: "2026-01-01T00:01:00Z" };
  const reviewed = reviewPlan({
    ...proof,
    state: saved.state,
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "plan-review",
  });
  if (reviewed.kind !== "reviewed") throw Error("review");
  const approved = approvePlan({
    ...proof,
    state: reviewed.state,
    approvalProofId: "approval",
  });
  if (approved.kind !== "approved") throw Error("approve");

  const previous = fixture.integration;
  const integration = { ...previous, planRef, head: binding.taskHead };
  const task = fixture.adapter().observeTask(previous);
  fixture.approveRenewal("renew", previous, integration, task);
  await fixture
    .adapter()
    .renewIntegration("renew", previous, integration, task);

  const link = {
    ...sourceCard,
    runId: integration.runId,
    planRef,
    candidate: task.tree,
    review: { ...sourceCard.review, planRef, candidate: task.tree },
    checkReceipts: sourceCard.checkReceipts.map((receipt) => ({
      ...receipt,
      runId: integration.runId,
      planRef,
      candidate: task.tree,
    })),
  };
  const source = {
    ...integrationLookup(link),
    digest,
    stageCheckGate: () => null,
  };
  const links = [deliveryLink.parse(link)];
  const request = {
    plan: { operator, digest, planRef, state: approved.state },
    branch: binding,
    links,
    planTaskIntent: goal,
    targetPinId: binding.targetPinId,
  };
  const git = new LocalTargetSync(fixture.options);
  const observed = git.preview(integration, binding, 3);
  const initial = {
    ...binding,
    ...observed,
    stateVersion: 3,
    conflictsStarted: 0,
    conflictSlot: null,
    sessionsStarted: 1,
    spentUsd: "0",
    uncertain: false,
  };
  const owner = {
    runId: integration.runId,
    planRef,
    repository: integration.repository,
  };
  const active = {
    owner,
    operator,
    leaseId: "run-lease",
    leaseUntil: 20,
    status: "active" as const,
  };
  const advancement = git.advancement(integration, binding, head);
  const pin = decideTargetPin(
    {
      request,
      id: binding.targetPinId,
      expectedVersion: 3,
      authority: active,
      advancement,
    },
    {
      ...initial,
      authority: active,
      observedAdvancement: advancement,
      now: 10,
    },
    source,
  );
  if (pin.kind !== "eligible") throw Error("pin: " + pin.reason);
  const facts = { ...initial, targetPin: pin.pin, stateVersion: 4 };
  return {
    fixture,
    git,
    integration,
    binding,
    owner,
    profile,
    source,
    facts,
    request,
  };
}

export async function conflictAuthority(roots: string[]) {
  const setup = await syncAuthority(roots, "conflict");
  const { fixture, binding, owner, source, facts, request } = setup;
  const {
    plan: { operator, state },
  } = request;
  const conflict = reserveConflictRole(
    {
      expectedVersion: 4,
      assignmentId: "resolver",
      attemptId: "resolver-attempt",
      generation: 1,
    },
    request,
    facts,
    source,
  );
  if (conflict.kind !== "eligible") throw Error("reserve: " + conflict.reason);
  const { approval } = conflict.reservation;
  const worktree = {
    ...owner,
    id: "slot",
    claimId: "resolver-claim",
    attemptId: approval.attemptId,
    generation: approval.generation,
    path: fixture.worktreeRoot + "/resolver",
    ref: "refs/heads/codex/resolver",
    head: approval.head,
    access: "write" as const,
  };
  const assignment: ModelAssignment = {
    ...owner,
    id: approval.assignmentId,
    attemptId: approval.attemptId,
    generation: approval.generation,
    role: "conflict-resolution",
    scope: { kind: "sync", previewId: binding.previewId },
    actor: "worker",
    sessionId: "session",
    profileId: approval.profileId,
    requested: approval.settings,
    worktree,
    files: approval.files,
    input: approval.input,
    reviewId: null,
    toolPolicy: "restricted-v1",
  };
  const conflictChain = { state, operator, links: request.links };
  const launch = decideRoleLaunch(
    {
      assignment,
      expectedVersion: 5,
      reservationId: "resolver-start",
      observedHead: binding.taskHead,
      environment: {
        assignmentId: assignment.id,
        worktree,
        settings: approval.settings,
        input: approval.input,
        mode: "isolated",
        gitWrite: false,
        stateWrite: false,
        restricted: true,
      },
    },
    {
      assignment,
      approval,
      registered: worktree,
      stateVersion: 5,
      approvalProofId: approval.approvalProofId,
      planReviewId: approval.planReviewId,
      effectSlot: null,
      sync: approval.binding,
      conflictPacket: approval.packet,
      conflictChain,
      stageCheckGate: null,
    },
    source,
  );
  if (launch.kind !== "eligible") throw Error("launch: " + launch.reason);
  const { reservation } = launch;
  const authority = {
    owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "effect-lease",
    until: 20,
  };
  const command = {
    reservation,
    authority,
    expectedVersion: 6,
    now: 10,
    observation: null,
    kind: "start" as const,
  };
  const initialEffect = {
    version: 6,
    reservation,
    authority,
    state: "reserved",
    slot: { reservation, state: "reserved" },
    sync: approval.binding,
    conflictPacket: approval.packet,
    conflictChain,
    stageCheckGate: null,
  } satisfies EffectIntent["expected"];
  return { ...setup, command, initialEffect, conflict };
}
