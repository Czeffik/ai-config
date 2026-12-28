import type { ReviewPhase } from "../../local-review-history.js";
import { canonicalJson, type Json } from "./bounds.js";
import {
  lastHistoryEvent,
  latestHistorySnapshot,
  type HistoryCheckpoint,
  type WorkspaceHistoryObservation,
} from "./checkpoints.js";
import {
  compareSnapshots,
  createSnapshot,
  inventoryChanges,
  verifySnapshot,
  type Sha256,
  type Snapshot,
} from "./snapshots.js";

function refuse(reason: string) {
  return { kind: "refused", reason } as const;
}

export function policyReviews(
  checkpoint: HistoryCheckpoint,
  phase: ReviewPhase,
) {
  return checkpoint.records.flatMap(({ event }) =>
    event.kind === "policy-review" && event.phase === phase ? [event] : [],
  );
}

// The policy owns priority, exclusions and readiness. Verify continuity of the
// recorded evidence separately, including obligations that were closed earlier.
function continuous(
  checkpoint: HistoryCheckpoint,
  baseline: Snapshot,
  sha256: Sha256,
) {
  const rounds = policyReviews(checkpoint, baseline.scope.artifact);
  if (!rounds.length || verifySnapshot(baseline, sha256).kind !== "snapshot")
    return false;
  let previous: Snapshot | null = null;
  for (const [index, event] of rounds.entries()) {
    const { subject, comments, review } = event.evaluation;
    const snapshot = checkpoint.snapshots.find(
      (s) => s.ref === event.candidateRef,
    );
    if (
      !snapshot ||
      verifySnapshot(snapshot, sha256).kind !== "snapshot" ||
      event.round !== index + 1 ||
      subject.round !== event.round ||
      subject.phase !== event.phase ||
      subject.attempt.attemptId !== event.attemptId ||
      subject.attempt.status !== "completed" ||
      (snapshot.ref !== previous?.ref &&
        compareSnapshots({ baseline, previous, current: snapshot }).kind !==
          "compared")
    )
      return false;
    const prior = rounds[index - 1]?.evaluation;
    if (
      prior?.comments.some((c) => {
        const current = comments.find(
          (item) => item.id === c.id && item.duplicateKey === c.duplicateKey,
        );
        if (!current) return true;
        if (!c.material || current.status !== "resolved") return false;
        return (
          !review.rechecks.some(
            (result) => result.id === c.id && result.decision === "resolved",
          ) &&
          !(
            c.status === "resolved" &&
            prior.subject.candidateRef === subject.candidateRef
          )
        );
      })
    )
      return false;
    previous = snapshot;
  }
  return true;
}

function reviewedPlan(
  checkpoint: HistoryCheckpoint,
  planRef: string,
  sha256: Sha256,
) {
  const original = checkpoint.snapshots.find(
    (s) => s.scope.artifact === "plan" && !s.baselineRef,
  );
  const draft = checkpoint.snapshots.find(
    (s) => s.scope.artifact === "plan" && s.ref === planRef && s.baselineRef,
  );
  if (!draft || draft.scope.runId !== checkpoint.identity.runId)
    return refuse("foreign-plan-reference");
  if (
    latestHistorySnapshot(checkpoint, "plan")?.ref !== planRef ||
    lastHistoryEvent(checkpoint, "policy-review", "plan")?.event
      .candidateRef !== planRef
  )
    return refuse("stale-plan-reference");
  if (!original || !continuous(checkpoint, original, sha256))
    return refuse("incomplete-review-obligations");
  const check = lastHistoryEvent(checkpoint, "check-completed", "plan");
  const start = lastHistoryEvent(checkpoint, "check-started", "plan");
  if (
    !check ||
    !start ||
    !check.event.passed ||
    check.event.candidateRef !== original.ref ||
    check.event.round !== 0 ||
    start.event.checkId !== check.event.checkId ||
    start.event.candidateRef !== original.ref ||
    start.event.recipe !== original.recipe ||
    start.sequence >= check.sequence
  )
    return refuse("baseline-check-unverified");
  return { kind: "reviewed" as const, original, draft };
}

function binding(
  checkpoint: HistoryCheckpoint,
  planRef: string,
  sha256: Sha256,
) {
  if (
    checkpoint.pending.length ||
    checkpoint.records.at(-1)?.event.kind === "stopped"
  )
    return refuse("incomplete-history");
  const plan = reviewedPlan(checkpoint, planRef, sha256);
  if (plan.kind === "refused") return plan;
  const baseline = checkpoint.snapshots.find(
    (s) => s.scope.artifact === "code" && !s.baselineRef,
  );
  const candidate = latestHistorySnapshot(checkpoint, "code");
  if (
    !baseline ||
    !candidate?.baselineRef ||
    baseline.approvedPlanRef !== planRef ||
    candidate.approvedPlanRef !== planRef ||
    baseline.scope.requirement !== plan.original.scope.requirement ||
    baseline.recipe !== plan.original.recipe ||
    canonicalJson(baseline.scope.criteria) !==
      canonicalJson(plan.draft.scope.criteria) ||
    inventoryChanges(plan.original, baseline).files.length
  )
    return refuse("candidate-plan-mismatch");
  return { kind: "bound" as const, baseline, candidate, draft: plan.draft };
}

export function preparedPolicyCandidate(
  checkpoint: HistoryCheckpoint,
  expected: {
    planRef: string;
    plan: Json;
    requirement: string;
    milestone: string;
  },
  sha256: Sha256,
) {
  const bound = binding(checkpoint, expected.planRef, sha256);
  if (bound.kind === "refused") return bound;
  const { baseline, candidate, draft } = bound;
  if (
    canonicalJson(draft.plan) !== canonicalJson(expected.plan) ||
    draft.scope.requirement !== expected.requirement ||
    baseline.scope.milestone !== expected.milestone ||
    lastHistoryEvent(checkpoint, "policy-review", "code") ||
    compareSnapshots({ baseline, previous: null, current: candidate }).kind !==
      "compared"
  )
    return refuse("prepared-candidate-unavailable");
  return bound;
}

type Evidence = {
  checkpoint: HistoryCheckpoint;
  current: WorkspaceHistoryObservation;
  planRef: string;
};
export function verifyPolicyCandidate(
  { checkpoint, current, planRef }: Evidence,
  sha256: Sha256,
) {
  if (current.kind === "refused") return refuse(current.reason);
  if (current.status.some((entry) => !entry.expected))
    return refuse("checkout-unverified");
  const bound = binding(checkpoint, planRef, sha256);
  if (bound.kind === "refused") return bound;
  const { candidate, baseline } = bound;
  const actual = createSnapshot(
    { ...candidate, pin: current.pin, files: current.files },
    sha256,
  );
  if (actual.kind !== "snapshot" || actual.snapshot.ref !== candidate.ref)
    return refuse("checked-workspace-changed");
  const review = lastHistoryEvent(checkpoint, "policy-review", "code");
  if (!review || review.event.candidateRef !== candidate.ref)
    return refuse("final-review-candidate-mismatch");
  const check = lastHistoryEvent(checkpoint, "check-completed", "code");
  const start = lastHistoryEvent(checkpoint, "check-started", "code");
  const attempt = checkpoint.records.find(
    ({ event }) =>
      event.kind === "attempt-started" &&
      event.attemptId === review.event.attemptId &&
      event.candidateRef === candidate.ref &&
      event.role === "codeReviewer",
  );
  const observed = review.event.evaluation.subject.check;
  if (
    !check ||
    !start ||
    !attempt ||
    !observed?.passed ||
    !check.event.passed ||
    check.event.output !== observed.output ||
    check.event.candidateRef !== candidate.ref ||
    start.event.candidateRef !== candidate.ref ||
    start.event.checkId !== check.event.checkId ||
    start.event.recipe !== candidate.recipe ||
    !(
      start.sequence < check.sequence &&
      check.sequence < attempt.sequence &&
      attempt.sequence < review.sequence
    )
  )
    return refuse("stale-final-check");
  if (!continuous(checkpoint, baseline, sha256))
    return refuse("incomplete-review-obligations");
  return { kind: "verified" as const };
}

// Publication additionally requires the real local approval event. Prepared
// consistency checks alone never establish an operator decision.
export function verifyPolicyEvidence(input: Evidence, sha256: Sha256) {
  const approval = lastHistoryEvent(
    input.checkpoint,
    "approval-observed",
    "plan",
  );
  const reviewed = lastHistoryEvent(input.checkpoint, "policy-review", "plan");
  if (
    !approval ||
    approval.event.decision !== "approved" ||
    approval.event.planRef !== input.planRef ||
    !reviewed ||
    approval.sequence <= reviewed.sequence
  )
    return refuse("approval-unverified");
  return verifyPolicyCandidate(input, sha256);
}
