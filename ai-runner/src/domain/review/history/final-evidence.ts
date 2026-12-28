import { canonicalJson, type Json } from "./bounds.js";
import {
  latestHistorySnapshot,
  lastHistoryEvent,
  type HistoryCheckpoint,
  type WorkspaceHistoryObservation,
} from "./checkpoints.js";
import {
  matchesRecordedSource,
  validateRecordedHistory,
  type ReviewRound,
} from "./rounds.js";
import {
  compareSnapshots,
  createSnapshot,
  inventoryChanges,
  verifySnapshot,
  type Sha256,
  type Snapshot,
} from "./snapshots.js";

function refuse(reason: string) {
  return Object.freeze({ kind: "refused" as const, reason });
}

function reviewRounds(checkpoint: HistoryCheckpoint, phase: "plan" | "code") {
  return checkpoint.records.flatMap(({ event }) =>
    event.kind === "review-recorded" && event.phase === phase
      ? [event.review]
      : [],
  );
}

function confirmedRounds(
  rounds: readonly ReviewRound[],
  snapshots: readonly Snapshot[],
  sha256: Sha256,
) {
  const baseline = snapshots.find(({ baselineRef }) => baselineRef === null);
  if (
    !baseline ||
    verifySnapshot(baseline, sha256).kind === "refused" ||
    !rounds.length ||
    validateRecordedHistory(rounds).kind === "refused"
  )
    return false;
  let previous: Snapshot | null = null;
  for (const round of rounds) {
    const current = snapshots.find(({ ref }) => ref === round.candidateRef);
    if (
      !current ||
      verifySnapshot(current, sha256).kind === "refused" ||
      compareSnapshots({ baseline, previous, current }).kind === "refused"
    )
      return false;
    const files = Object.fromEntries(
      current.files.map(({ path, content }) => [path, content]),
    );
    if (current.plan !== null)
      files["plan.json"] = JSON.stringify(current.plan, null, 2);
    if (!matchesRecordedSource(round, files, sha256)) return false;
    previous = current;
  }
  const last = rounds.at(-1)!;
  return (
    last.findings.every(({ finding }) => finding.priority === "nice-to-have") &&
    last.rechecks.every(
      ({ id, decision }) =>
        decision === "resolved" ||
        !rounds.some(({ findings }) =>
          findings.some(
            (origin) =>
              origin.id === id && origin.finding.priority !== "nice-to-have",
          ),
        ),
    )
  );
}

function verifyReviewedPlan(
  checkpoint: HistoryCheckpoint,
  planRef: string,
  sha256: Sha256,
) {
  const plans = checkpoint.snapshots.filter(
    ({ scope }) => scope.artifact === "plan",
  );
  const original = plans.find(({ baselineRef }) => baselineRef === null);
  const draft = plans.find(
    ({ ref, baselineRef }) => ref === planRef && baselineRef !== null,
  );
  if (!draft || draft.scope.runId !== checkpoint.identity.runId)
    return refuse("foreign-plan-reference");
  const planRounds = reviewRounds(checkpoint, "plan");
  if (
    latestHistorySnapshot(checkpoint, "plan")?.ref !== planRef ||
    planRounds.at(-1)?.candidateRef !== planRef
  )
    return refuse("stale-plan-reference");
  if (!original || !confirmedRounds(planRounds, plans, sha256))
    return refuse("incomplete-review-obligations");
  const originalCheck = lastHistoryEvent(checkpoint, "check-completed", "plan");
  const originalStart = lastHistoryEvent(checkpoint, "check-started", "plan");
  if (
    !originalCheck ||
    !originalStart ||
    !originalCheck.event.passed ||
    originalCheck.event.round !== 0 ||
    originalStart.event.checkId !== originalCheck.event.checkId ||
    originalStart.event.round !== 0 ||
    originalStart.event.recipe !== original.recipe ||
    originalStart.event.candidateRef !== original.ref ||
    originalCheck.event.candidateRef !== original.ref ||
    originalStart.sequence >= originalCheck.sequence
  )
    return refuse("baseline-check-unverified");
  return { kind: "reviewed" as const, original, draft };
}

function codeBinding(
  checkpoint: HistoryCheckpoint,
  plan: Extract<ReturnType<typeof verifyReviewedPlan>, { kind: "reviewed" }>,
) {
  const code = checkpoint.snapshots.filter(
    ({ scope }) => scope.artifact === "code",
  );
  const baseline = code.find(({ baselineRef }) => baselineRef === null);
  const candidate = latestHistorySnapshot(checkpoint, "code");
  if (
    !baseline ||
    !candidate?.baselineRef ||
    candidate.approvedPlanRef !== plan.draft.ref ||
    baseline.approvedPlanRef !== plan.draft.ref ||
    baseline.scope.requirement !== plan.draft.scope.requirement ||
    canonicalJson(baseline.scope.criteria) !==
      canonicalJson(plan.draft.scope.criteria) ||
    candidate.scope.runId !== checkpoint.identity.runId ||
    baseline.recipe !== plan.original.recipe ||
    inventoryChanges(plan.original, baseline).files.length !== 0
  )
    return refuse("candidate-plan-mismatch");
  return { kind: "bound" as const, candidate, baseline, code };
}

export function verifyPreparedEvidence(
  checkpoint: HistoryCheckpoint,
  expected: Readonly<{
    requirement: string;
    plan: Json;
    planRef: string;
    milestone: string;
  }>,
  sha256: Sha256,
) {
  if (checkpoint.pending.length) return refuse("incomplete-history");
  const plan = verifyReviewedPlan(checkpoint, expected.planRef, sha256);
  if (plan.kind === "refused") return plan;
  if (
    plan.draft.scope.requirement !== expected.requirement ||
    canonicalJson(plan.draft.plan) !== canonicalJson(expected.plan)
  )
    return refuse("reviewed-plan-unavailable");
  const binding = codeBinding(checkpoint, plan);
  if (binding.kind === "refused") return binding;
  const { candidate, baseline } = binding;
  if (
    baseline.scope.milestone !== expected.milestone ||
    lastHistoryEvent(checkpoint, "review-recorded", "code")
  )
    return refuse("prepared-candidate-unavailable");
  const compared = compareSnapshots({
    baseline,
    previous: null,
    current: candidate,
  });
  if (compared.kind === "refused") return compared;
  return {
    kind: "prepared" as const,
    candidate,
    baseline,
    changes: compared.cumulative.files,
  };
}

export function verifyFinalEvidence(
  {
    checkpoint,
    current,
    planRef,
  }: Readonly<{
    checkpoint: HistoryCheckpoint;
    current: WorkspaceHistoryObservation;
    planRef: string;
  }>,
  sha256: Sha256,
) {
  if (current.kind === "refused") return refuse(current.reason);
  if (current.status.some(({ expected }) => !expected))
    return refuse("checkout-unverified");
  if (checkpoint.pending.length) return refuse("incomplete-history");
  const plan = verifyReviewedPlan(checkpoint, planRef, sha256);
  if (plan.kind === "refused") return plan;

  const binding = codeBinding(checkpoint, plan);
  if (binding.kind === "refused") return binding;
  const { code, candidate } = binding;
  const actual = createSnapshot(
    { ...candidate, pin: current.pin, files: current.files },
    sha256,
  );
  if (actual.kind === "refused") return refuse(actual.reason);
  if (actual.snapshot.ref !== candidate.ref)
    return refuse("checked-workspace-changed");
  const codeRounds = reviewRounds(checkpoint, "code");
  const finalReview = codeRounds.at(-1);
  if (finalReview?.candidateRef !== candidate.ref)
    return refuse("final-review-candidate-mismatch");

  const check = lastHistoryEvent(checkpoint, "check-completed", "code");
  const review = lastHistoryEvent(checkpoint, "review-recorded", "code");
  const attempt = checkpoint.records.find(
    ({ event }) =>
      event.kind === "attempt-started" &&
      event.attemptId === finalReview.attempts.at(-1)?.id &&
      event.candidateRef === candidate.ref,
  );
  const checkEvidence = check?.event;
  const checkStart = checkpoint.records.find(
    ({ event }) =>
      event.kind === "check-started" &&
      checkEvidence?.kind === "check-completed" &&
      event.checkId === checkEvidence.checkId,
  )?.event;
  if (
    checkEvidence?.kind !== "check-completed" ||
    checkEvidence.candidateRef !== candidate.ref ||
    checkEvidence.round !== finalReview.round ||
    !checkEvidence.passed ||
    !finalReview.check?.passed ||
    finalReview.check.candidateRef !== candidate.ref ||
    finalReview.check.output !== checkEvidence.output ||
    checkStart?.kind !== "check-started" ||
    checkStart.candidateRef !== candidate.ref ||
    checkStart.recipe !== candidate.recipe ||
    !check ||
    !attempt ||
    !review ||
    check.sequence >= attempt.sequence ||
    attempt.sequence >= review.sequence
  )
    return refuse("stale-final-check");

  if (!confirmedRounds(codeRounds, code, sha256))
    return refuse("incomplete-review-obligations");
  return Object.freeze({ kind: "verified" as const });
}
