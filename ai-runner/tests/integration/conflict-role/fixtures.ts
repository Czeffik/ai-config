import { deliveryLink } from "../../../src/domain/delivery/links.js";
import { reserveConflictRole } from "../../../src/domain/conflicts/sync.js";
import { decideRoleLaunch } from "../../../src/domain/coordination/roles.js";
import {
  fixture,
  h0,
  h1,
  workflowFixture,
  integrationLookup,
} from "../../unit/delivery/fixtures.js";
import { validProfile } from "../../fixtures.js";
import {
  savePlan,
  reviewPlan,
  approvePlan,
} from "../../../src/domain/plans/lifecycle.js";

const base = "c".repeat(40);
const h2 = "e".repeat(40);
const observedMain = "f".repeat(40);
const ref = `refs/heads/${validProfile().target.branch}`;
const initial = fixture();
const profile = validProfile();
profile.target.mainTip = observedMain;
profile.limits.conflictAttempts = 2;
profile.allowedFiles.push("docs/**");
profile.cards.push({ id: "card-2", allowedFiles: ["docs/**"] });
profile.checks.push({
  ...profile.checks[0]!,
  recipeId: "docs-check",
  cardId: "card-2",
});
const saved = savePlan({
  state: { ...initial.state, revision: 0, history: [] },
  profile,
  plan: {
    ...initial.state.history[0]!.plan,
    constraints: ["Preserve the audited behavior"],
    cards: [
      {
        id: "card-1",
        outcome: "Keep the audit key stable",
        dependsOn: [],
        allowedFiles: ["src/**"],
      },
      {
        id: "card-2",
        outcome: "Document the holiday schedule",
        dependsOn: ["card-1"],
        allowedFiles: ["docs/**"],
      },
    ],
  },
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
const clean = { ...provenance, kind: "clean" as const, tree: "d".repeat(40) };
const conflict = {
  ...provenance,
  kind: "conflict" as const,
  hunks: [
    { path: "src/current.ts", content: "main and task changed the same line" },
  ],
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

export function completeConflictFixture() {
  // Both approved cards carry distinct F3b check, review and direct-child receipts.
  const { link } = workflowFixture();
  const forCard = (
    source: ReturnType<typeof link>,
    cardId: string,
    recipeId: string,
  ) => {
    const checked = {
      ...source.checkReceipts[0]!,
      planRef: f.planRef,
      cardId,
      recipeId,
    };
    return {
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
  };
  const card = forCard(link("A", h0, h1), "card-1", "card-check");
  const unrelated = forCard(link("B", h1, h2), "card-2", "docs-check");
  const completeBranch = { ...branch, taskHead: h2 };
  const links = [card, unrelated].map((receipt) => deliveryLink.parse(receipt));
  return {
    request: { ...request, branch: completeBranch, links },
    branch: completeBranch,
    prior: {
      ...facts,
      ...completeBranch,
      preview: { ...structuredClone(conflict), taskHead: h2, base: h0 },
      ancestors: { base: h0, taskHead: h2, mainTip: observedMain },
    },
    observedChain: { state: f.state, operator: f.operator, links },
    source: {
      ...integrationLookup(card, unrelated),
      digest: f.digest,
      stageCheckGate: () => null,
    },
  };
}

export function conflictStartFixture() {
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
  return {
    command,
    state,
    source,
    approval: a,
    prior,
    request,
    clean: { ...clean },
  };
}
