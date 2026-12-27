import type { RoleCompletionIntent } from "../../../src/domain/coordination/roles.js";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { publishCompletion } from "../../../src/infrastructure/sqlite/outbox.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { digest, fixture, h0, h1 } from "../../unit/delivery/fixtures.js";

/** Sets up completed local role results at the same outbox publication boundary as F3d. */
export function seedRun(home: string, runId: string, eventIds: string[]) {
  using store = openStorage(home);
  const template = fixture();
  const cardId = template.cardId;
  const original = template.state.history[0]!;
  const { profile, plan } = original;
  const operator = template.state.owner;
  const common = { digest, operator, at: "2026-01-01T00:01:00Z" };
  const initial = { ...template.state, runId, history: [], revision: 0 };
  const saved = savePlan({
    ...common,
    at: original.savedAt,
    state: initial,
    profile,
    plan,
  });
  if (saved.kind !== "saved") throw Error("save plan");
  const planRef = saved.state.history[0]!.ref;
  const review = {
    id: `plan-review-${runId}`,
    runId,
    planRef,
    author: plan.author,
    reviewer: "fixture-independent-reviewer",
    passed: true,
  };
  const reviewed = reviewPlan({
    ...common,
    state: saved.state,
    planRef,
    author: review.author,
    reviewer: review.reviewer,
    findings: [],
    reviewReceiptId: review.id,
  });
  if (reviewed.kind !== "reviewed") throw Error("review plan");
  const approval = { actor: operator, proofId: "approval" };
  const approved = approvePlan({
    ...common,
    state: reviewed.state,
    planRef,
    approvalProofId: approval.proofId,
  });
  if (approved.kind !== "approved") throw Error("approve plan");
  const state = approved.state;
  const owner = { runId, planRef, repository: state.repository };
  store.write((tx) => {
    tx.insert("plan-review", [review.id], review);
    tx.insert("authority", [runId, approval.proofId], approval);
    tx.insert("plan-approval", [runId, approval.proofId], {
      owner,
      authority: approval,
      reviewId: review.id,
    });
    tx.insert("run", [runId], {
      state,
      phase: "implementing",
      version: eventIds.length + 3,
      sessionsStarted: eventIds.length,
      spentUsd: String(eventIds.length),
    });
    for (const id of eventIds) {
      const attemptId = `attempt-${id}`;
      const worktree = {
        ...owner,
        id: `worktree-${id}`,
        claimId: `claim-${id}`,
        generation: 1,
        attemptId,
        path: `/fixture/workers/${id}`,
        ref: `refs/heads/codex/${id}`,
        head: h0,
        access: "write" as const,
      };
      const assignment: ModelAssignment = {
        ...owner,
        id: `assignment-${id}`,
        attemptId,
        generation: 1,
        role: "implementer",
        scope: { kind: "card", cardId },
        actor: `worker-${id}`,
        sessionId: `session-${id}`,
        profileId: profile.id,
        requested: profile.roles.implementer,
        worktree,
        files: ["src/**"],
        input: h0,
        reviewId: null,
        toolPolicy: "restricted-v1",
      };
      const reservationId = `launch-${id}`;
      const observationId = `observation-${id}`;
      const transitionId = `transition-${id}`;
      const completion: RoleCompletionIntent = {
        state: "candidate-pending",
        effect: "observed",
        reconciles: null,
        expected: {
          state: "observed",
          reservation: {
            id: reservationId,
            owner,
            expectedVersion: 3,
            target: { kind: "model", assignment },
          },
        },
        event: {
          id,
          runId,
          planRef,
          attemptId,
          transitionId,
          version: 1,
          kind: "role-result",
          evidenceIds: [observationId],
        },
        transition: {
          id: transitionId,
          version: 1,
          runId,
          planRef,
          expectedStateVersion: 3,
          attemptId,
          result: "completed",
          eventId: id,
          evidenceIds: [observationId],
        },
        evidence: {
          observation: {
            assignment,
            reservationId,
            observationId,
            exit: "stopped",
            observed: { model: null, effort: null },
            result: {
              kind: "candidate",
              tree: h1,
              changedPaths: ["src/local.ts"],
            },
          },
          matchedSettings: true,
          review: null,
          blocker: null,
        },
      };
      publishCompletion(tx, completion);
      tx.insert("usage-inventory", [attemptId], {
        id: `inventory-${id}`,
        assignment,
        phase: "closed",
        segments: [
          {
            id,
            sessionId: assignment.sessionId,
            evidenceId: observationId,
            state: "observed",
          },
        ],
        observations: [
          {
            identity: {
              runId,
              approvedRef: planRef,
              attemptId,
              assignmentId: assignment.id,
              role: assignment.role,
              scope: "card",
              scopeId: cardId,
              segmentId: id,
            },
            receiptId: observationId,
            mode: "incremental",
            epoch: "initial",
            sequence: 0,
            input: 20,
            cachedInput: 0,
            output: 4,
            reasoning: 0,
            context: null,
            chargeUsd: "1",
          },
        ],
      });
    }
  });
  return owner;
}

export function seedAcceptedPhase(
  store: ReturnType<typeof openStorage>,
  runId: string,
) {
  return store.write((tx) => {
    const run = currentRun(tx, runId);
    if (!run) throw Error("missing fixture run");
    tx.put("run", [runId], { ...run, phase: "accepted" });
  });
}

export function seedQuestion(home: string, owner: ReturnType<typeof seedRun>) {
  using store = openStorage(home);
  const question = {
    id: "operator-question",
    generation: 1,
    affectedCards: ["card-1"],
    text: "Which behavior should the blocked card use?",
    askedAt: "2026-01-01T00:02:00Z",
    answer: null,
  };
  const authority = { actor: "operator-1", proofId: "operator-proof" };
  store.write((tx) => {
    tx.insert(
      "execution-question",
      [owner.runId, owner.planRef, question.id, question.generation],
      question,
    );
    tx.insert(
      "question-generation",
      [owner.runId, owner.planRef, question.id],
      question.generation,
    );
    tx.insert("authority", [owner.runId, authority.proofId], authority);
  });
  return { question, authority };
}
