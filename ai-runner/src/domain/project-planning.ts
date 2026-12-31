import {
  executionCalls,
  type ProjectTask,
  type TaskPlan,
  passedPlanReview,
  type PlanReview,
} from "./project-task.js";

type Patch = Partial<ProjectTask>;

export function pendingDetails(t: ProjectTask) {
  return t.plan!.steps.filter(
    (step) => !Object.hasOwn(t.detailSessions, step.id),
  );
}

export function draftedPlan(t: ProjectTask, plan: TaskPlan): Patch {
  // A new owner instruction or recipe clears the receipts in decideTask.
  const detailSessions = Object.fromEntries(
    Object.entries(t.detailSessions).filter(([id]) => {
      const current = plan.steps.find((step) => step.id === id);
      const previous = t.plan?.steps.find((step) => step.id === id);
      return (
        plan.steps.length > 1 &&
        current &&
        JSON.stringify(current) === JSON.stringify(previous)
      );
    }),
  );
  const phase = plan.questions.length
    ? "questions"
    : plan.steps.length > 1 &&
        Object.keys(detailSessions).length < plan.steps.length
      ? "detailing"
      : "plan-review";
  return {
    phase,
    plan,
    detailSessions,
    guidanceDigest: null,
    review: plan.questions.length ? t.review : null,
  };
}

export type AcceptedDetail = Readonly<{
  approach: string;
  tests: string;
  sessionId: string;
}>;

export function detailedPlan(
  t: ProjectTask,
  details: ReadonlyMap<string, AcceptedDetail>,
): Patch {
  const steps = t.plan!.steps.map((step) => {
    const detail = details.get(step.id);
    return detail
      ? { ...step, approach: detail.approach, tests: detail.tests }
      : step;
  });
  const detailSessions = {
    ...t.detailSessions,
    ...Object.fromEntries(
      [...details].map(([id, detail]) => [id, detail.sessionId]),
    ),
  };
  return {
    detailSessions,
    plan: { ...t.plan!, steps },
    phase:
      Object.keys(detailSessions).length === steps.length
        ? "plan-review"
        : "detailing",
  };
}

export function reviewedPlan(t: ProjectTask, review: PlanReview): Patch {
  if (passedPlanReview(review))
    return { review, phase: "reviewed", feedback: [], planDiscussion: [] };
  const feedback = [
    ...new Set([
      ...review.blocking,
      ...(review.missingEvidence ?? []).map((s) => "Missing evidence: " + s),
      ...(review.questions ?? []).map((s) => "Owner decision: " + s),
    ]),
  ];
  // Keep the disposition separate from the latest open work. A later
  // clarification must not turn a settled dispute back into a blocker.
  const discussion = new Set(t.planDiscussion);
  if (t.feedback.length) {
    for (const item of t.feedback) discussion.add(item);
    discussion.add("Planner — " + t.plan!.summary);
    discussion.add("Reviewer — " + review.summary);
  }
  for (const item of feedback) discussion.delete(item);
  const findings = { review, feedback, planDiscussion: [...discussion] };
  if (review.questions?.length) return { ...findings, phase: "questions" };
  if (t.planRound >= t.project.planRevisions)
    return {
      ...findings,
      phase: "blocked",
      stop: "Revise the plan to address required changes or supply missing evidence.",
    };
  return {
    ...findings,
    phase: "planning",
    planRound: t.planRound + 1,
    guidanceDigest: null,
  };
}

export function planningBudgetStop(t: ProjectTask) {
  // An owner revision can replace the whole plan. Automatic revisions must
  // preserve capacity for the current steps until the revised draft arrives.
  const planner = t.phase === "planning";
  const steps = planner && !t.planRound ? 1 : t.plan!.steps.length;
  const reserve = t.project.environment ? executionCalls(t.project, steps) : 0;
  const details = t.phase === "detailing" ? pendingDetails(t).length : 0;
  const required = t.calls.length + Number(planner) + details + 1 + reserve;
  return required > t.project.maxCalls
    ? `Insufficient call budget. Need at least ${required} starts including ${reserve} for execution. The limit is ${t.project.maxCalls}. Revise the scope or budget.`
    : null;
}
