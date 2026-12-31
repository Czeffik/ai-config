import {
  executionCalls,
  planTextLimit,
  type DetailRepair,
  type TaskDetail,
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
  const needsDetails =
    t.project.planningMode !== "single" && plan.steps.length > 1;
  const detailSessions = needsDetails
    ? Object.fromEntries(
        Object.entries(t.detailSessions).filter(([id]) => {
          const current = plan.steps.find((step) => step.id === id);
          const previous = t.plan?.steps.find((step) => step.id === id);
          return (
            current && JSON.stringify(current) === JSON.stringify(previous)
          );
        }),
      )
    : {};
  const phase = plan.questions.length
    ? "questions"
    : needsDetails && Object.keys(detailSessions).length < plan.steps.length
      ? "detailing"
      : "plan-review";
  return {
    phase,
    plan,
    detailSessions,
    detailRepairs: [],
    guidanceDigest: null,
    review: plan.questions.length ? t.review : null,
  };
}

const fields = ["approach", "tests"] as const;
export function incompleteFields(
  answer: TaskDetail,
  requested: DetailRepair["fields"] = fields,
) {
  // A self-reported generation failure can also leave the other field blocked.
  if (answer.guidanceIssue)
    return /^(?:the )?generated (?:approach|tests|response|output) (?:is|are|was|were) (?:incomplete|truncated|cut off)\.?$/i.test(
      answer.guidanceIssue,
    )
      ? fields
      : [];
  return requested.filter(
    (field) =>
      answer[field] === "INCOMPLETE" ||
      (answer[field].length >= planTextLimit - 100 &&
        !/[.!?]["'”’)`\]]*$/u.test(answer[field])),
  );
}

export function incompleteMessage({ step, fields }: DetailRepair) {
  return `Incomplete detail for step ${step} (${fields.join(", ")}).`;
}

export type ReceivedDetail = TaskDetail &
  Readonly<{
    sessionId: string;
    incomplete: DetailRepair["fields"];
  }>;

export function detailedPlan(
  t: ProjectTask,
  details: ReadonlyMap<string, ReceivedDetail>,
  stop: string | null,
): Patch {
  const repairs = t.detailRepairs.filter((r) => !details.has(r.step));
  const sessions = new Map(Object.entries(t.detailSessions));
  const steps = t.plan!.steps.map((step) => {
    const detail = details.get(step.id);
    if (!detail) return step;
    const repair = t.detailRepairs.find((r) => r.step === step.id);
    if (detail.incomplete.length) {
      repairs.push({ step: step.id, fields: detail.incomplete });
    } else sessions.set(step.id, detail.sessionId);
    const replace = repair?.fields ?? fields;
    return {
      ...step,
      approach: replace.includes("approach") ? detail.approach : step.approach,
      tests: replace.includes("tests") ? detail.tests : step.tests,
    };
  });
  // Pending repairs are always in the next batch. A settled attempt without
  // a valid answer consumes that opportunity too.
  const exhausted = repairs.find((issue) =>
    t.detailRepairs.some((r) => r.step === issue.step),
  );
  return {
    detailSessions: Object.fromEntries(sessions),
    detailRepairs: repairs,
    plan: { ...t.plan!, steps },
    phase: exhausted
      ? "blocked"
      : sessions.size === steps.length
        ? "plan-review"
        : "detailing",
    stop: exhausted
      ? [incompleteMessage(exhausted), stop, "Repair failed. Revise the plan."]
          .filter(Boolean)
          .join(" ")
      : stop,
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
  return {
    ...findings,
    ...revisePlan(
      t,
      feedback,
      "Revise the plan to address required changes or supply missing evidence.",
    ),
  };
}

export function revisePlan(
  t: ProjectTask,
  feedback: readonly string[],
  stop: string,
): Patch {
  if (t.planRound >= t.project.planRevisions)
    return { phase: "blocked", feedback, stop };
  return {
    phase: "planning",
    stop: null,
    feedback,
    planRound: t.planRound + 1,
    guidanceDigest: null,
  };
}

export function missingCheckInput(
  t: ProjectTask,
  hasBaseFile: (path: string) => boolean,
) {
  const available = new Set<string>();
  for (const step of t.plan!.steps) {
    for (const path of step.files) available.add(path);
    for (const suite of t.project.environment?.suites ?? []) {
      for (const path of suite.requiredFiles ?? []) {
        if (!available.has(path) && !hasBaseFile(path))
          return `Step ${step.id} cannot run check ${suite.id}. Include ${path} in this or an earlier step.`;
      }
    }
  }
  return null;
}

export function planningBudgetStop(t: ProjectTask) {
  // An owner revision can replace the whole plan. Automatic revisions must
  // preserve capacity for the current steps until the revised draft arrives.
  const planner = t.phase === "planning";
  const steps = planner && !t.planRound ? 1 : t.plan!.steps.length;
  const reserve = executionCalls(t.project, steps);
  const details =
    t.phase === "detailing" && t.project.planningMode !== "single"
      ? pendingDetails(t).length
      : 0;
  const required = t.calls.length + Number(planner) + details + 1 + reserve;
  if (required <= t.project.maxCalls) return null;
  const reason = `Insufficient call budget. Need at least ${required} starts including ${reserve} for execution. The limit is ${t.project.maxCalls}. Revise the scope or budget.`;
  return [...t.detailRepairs.map(incompleteMessage), reason].join(" ");
}
