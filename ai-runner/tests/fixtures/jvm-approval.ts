import { createHash } from "node:crypto";
import {
  approveDraftPlan,
  attachDraftReview,
  draftReviewDigests,
  draftReviewQuestionsDigest,
  savePlan,
  type PlanState,
} from "../../src/domain/plans/lifecycle.js";
import { draftReviewVector } from "./draft-review.js";
import { jvmProfile } from "./jvm-profile.js";

export const jvmPlanDigest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const jvmPlanTime = (seconds: number) =>
  `2026-12-27T12:00:${String(seconds).padStart(2, "0")}Z`;

export function savedJvmDraft(previous?: PlanState) {
  const profile = jvmProfile();
  const operator = profile.identity.operator;
  const repository = profile.target.repository;
  const head = profile.target.mainTip;
  const saved = savePlan({
    operator,
    digest: jvmPlanDigest,
    at: jvmPlanTime(previous ? 10 : 0),
    profile,
    state: previous ?? {
      runId: "run-1",
      repository,
      head,
      owner: operator,
      revision: 0,
      history: [],
      questions: [],
    },
    plan: {
      author: "planner-1",
      goal: "Upgrade the application",
      constraints: [],
      acceptance: ["The container serves the health endpoint"],
      cards: profile.cards.map((card) => ({
        ...card,
        outcome: "Upgrade the application",
        dependsOn: [],
      })),
    },
  });
  if (saved.kind !== "saved") throw Error("No saved JVM plan");
  return saved.state;
}

export function jvmDraftReviewScenario(
  state = savedJvmDraft(),
  previouslyUsedThread?: string,
) {
  const vector = draftReviewVector();
  const plan = state.history.at(-1)!;
  if (plan.profile.version !== 2) throw Error("Expected a JVM profile");
  const { runtime, policyVersion } = plan.profile;
  const { revision } = plan;
  const start = revision === 1 ? 0 : 10;
  const expectedStateVersion = revision === 1 ? 5 : 10;
  const request = {
    ...vector.request,
    accountId: runtime.billingPolicy.pricingSource.accountId,
    repository: state.repository,
    baseline: state.head,
    revision,
    expectedVersion: expectedStateVersion - 2,
    ownerId: state.owner,
    assignmentId: `assignment-${revision}`,
    attemptId: `attempt-${revision}`,
    reservationId: `reservation-${revision}`,
    policyVersion,
    issuerId: runtime.issuerId,
    packageDigest: runtime.packageDigest,
    reservedAt: jvmPlanTime(start + 1),
    scope: {
      ...vector.request.scope,
      planRef: plan.ref,
      profileDigest: draftReviewDigests(plan.profile, jvmPlanDigest)
        .profileDigest,
      questionsDigest: draftReviewQuestionsDigest(
        state.questions,
        jvmPlanDigest,
      ),
    },
    budgetPolicyDigest: draftReviewDigests(plan.profile, jvmPlanDigest)
      .budgetPolicyDigest,
  };
  const observedAttempt = {
    threadId: previouslyUsedThread ?? `review-thread-${revision}`,
    invocationId: `invocation-${revision}`,
    attemptId: request.attemptId,
  };
  const provenance = {
    ...vector.provenance,
    threadId: observedAttempt.threadId,
    invocationId: observedAttempt.invocationId,
    request,
    ledgerEntryId: `review-ledger-${revision}`,
    launchedAt: jvmPlanTime(start + 2),
    recordedAt: jvmPlanTime(start + 5),
    stop: {
      ...vector.provenance.stop,
      ...observedAttempt,
      observedAt: jvmPlanTime(start + 3),
    },
    charge: {
      ...vector.provenance.charge,
      ...observedAttempt,
      accountId: request.accountId,
      reservationId: request.reservationId,
      observedAt: jvmPlanTime(start + 4),
    },
  };
  const result = {
    ...vector.result,
    scope: request.scope,
    findings: [vector.finding, { ...vector.finding, id: "finding-2" }],
  };
  const receipt = {
    ...vector.receipt,
    id: `receipt-${revision}`,
    provenance,
    result,
  };
  const command = {
    state,
    operator: state.owner,
    digest: jvmPlanDigest,
    planRef: plan.ref,
    at: jvmPlanTime(start + 6),
    expectedStateVersion,
    receipt,
  };
  const facts = {
    stateVersion: expectedStateVersion,
    repository: state.repository,
    baseline: state.head,
    settlement: {
      currentRequest: request,
      receiptId: receipt.id,
      verifiedProvenance: provenance,
      verifiedResult: result,
    },
    freshThread: observedAttempt,
  };
  return { command, facts, receipt };
}

export function jvmDraftApprovalScenario(state?: PlanState) {
  const { command, facts, receipt } = jvmDraftReviewScenario(state);
  const reviewed = attachDraftReview(command, facts);
  if (reviewed.kind !== "reviewed") throw Error("No attached draft review");
  const { receipt: _receipt, ...planCommand } = command;
  const approvalProofId = "human-approval";
  return {
    command: {
      ...planCommand,
      state: structuredClone(reviewed.state),
      at: jvmPlanTime(7),
      expectedStateVersion: 6,
      approvalProofId,
    },
    facts: {
      review: { ...facts, stateVersion: 6 },
      authority: {
        operator: command.operator,
        proofId: approvalProofId,
        planRef: command.planRef,
        reviewReceiptId: receipt.id,
      },
    },
    receipt,
  };
}

/** A test-only snapshot and independent facts for an already approved JVM plan. */
export function approvedJvmPlan(state?: PlanState) {
  const { command, facts, receipt } = jvmDraftApprovalScenario(state);
  const approved = approveDraftPlan(command, facts);
  if (approved.kind !== "approved") throw Error("No approved JVM plan");
  const expectedStateVersion = command.expectedStateVersion + 1;
  const currentApproval = {
    state: structuredClone(approved.state),
    facts: {
      ...facts,
      review: { ...facts.review, stateVersion: expectedStateVersion },
    },
  };
  return {
    command: {
      state: approved.state,
      digest: command.digest,
      operator: command.operator,
      planRef: command.planRef,
      repository: approved.state.repository,
      head: approved.state.head,
    },
    context: {
      expectedStateVersion,
      readCurrentApproval: (runId: string) =>
        runId === currentApproval.state.runId ? currentApproval : null,
    },
    currentApproval,
    authority: { actor: command.operator, proofId: "current-owner-session" },
    receipt,
  };
}
