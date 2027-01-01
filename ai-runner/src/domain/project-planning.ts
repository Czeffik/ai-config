import {
  executionCalls,
  forbiddenEdits,
  planTextLimit,
  type DetailConflict,
  type DetailRepair,
  type TaskDetail,
  type AssignmentConflict,
  type ProjectTask,
  type TaskPlan,
  passedPlanReview,
  type PlanReview,
} from "./project-task.js";

type Patch = Partial<ProjectTask>;

export function pendingDetails(t: ProjectTask) {
  const conflicted = new Set(t.detailConflicts?.map(({ step }) => step));
  return t.plan!.steps.filter(
    (step) =>
      !Object.hasOwn(t.detailSessions, step.id) && !conflicted.has(step.id),
  );
}

export function draftedPlan(t: ProjectTask, plan: TaskPlan): Patch {
  const needsDetails =
    t.project.planningMode !== "single" && plan.steps.length > 1;
  // Steps are in dependency order. A changed or invalidated predecessor
  // invalidates all its consumers even if their text is unchanged.
  const reusable = new Map<string, string>();
  if (needsDetails)
    for (const step of plan.steps) {
      const previous = t.plan?.steps.find((s) => s.id === step.id);
      if (
        Object.hasOwn(t.detailSessions, step.id) &&
        step.dependsOn.every((id) => reusable.has(id)) &&
        JSON.stringify(previous) === JSON.stringify(step)
      )
        reusable.set(step.id, t.detailSessions[step.id]!);
    }
  const detailSessions = Object.fromEntries(reusable);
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
    detailConflicts: [],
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
  if (typeof answer.guidanceIssue === "object" && answer.guidanceIssue)
    return [];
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

export function validConflict(
  t: ProjectTask,
  step: string,
  issue: AssignmentConflict,
) {
  if (!issue.path && !issue.predecessor) return false;
  const steps = t.plan!.steps;
  const position = steps.findIndex((s) => s.id === step);
  return (
    position >= 0 &&
    (!issue.predecessor ||
      steps.slice(0, position).some((s) => s.id === issue.predecessor))
  );
}

function resolveAssignmentConflicts(
  t: ProjectTask,
  batch: readonly DetailConflict[],
  sessions: Map<string, string>,
): Patch {
  const collected = [...(t.detailConflicts ?? []), ...batch];
  const findings = collected.map(
    ({ step, issue }) =>
      `Assignment conflict for step ${step}: ${JSON.stringify(issue)}`,
  );
  // Terminal evidence refers to the failed steps in the last booking.
  const failed = batch.length ? batch : collected;
  const reason = `Assignment conflict for step ${failed.map(({ step }) => step).join(", ")}. Inspect the private report and revise the plan.`;
  const feedback = [...new Set([...t.feedback, ...findings])];
  if (t.planRound && findings.every((f) => t.feedback.includes(f)))
    return { phase: "blocked", feedback, stop: reason };
  if (
    t.planRound < t.project.planRevisions &&
    pendingDetails({ ...t, detailConflicts: collected }).length
  )
    return { phase: "detailing", detailConflicts: collected, stop: null };
  // The missing prerequisite can belong to a seemingly successful sibling.
  // Never reuse its detail to settle a new version of this assignment.
  for (const { issue } of collected) {
    if (issue.predecessor) sessions.delete(issue.predecessor);
    if (issue.path)
      for (const step of t.plan!.steps)
        if (step.files.includes(issue.path)) sessions.delete(step.id);
  }
  for (const step of t.plan!.steps)
    if (step.dependsOn.some((id) => !sessions.has(id)))
      sessions.delete(step.id);
  return {
    ...revisePlan(t, feedback, reason),
    detailConflicts: [],
    detailSessions: Object.fromEntries(sessions),
  };
}

export function detailedPlan(
  t: ProjectTask,
  details: ReadonlyMap<string, ReceivedDetail>,
  stop: string | null,
  conflicts: readonly DetailConflict[],
  guidanceStops: readonly string[],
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
  const accepted = {
    detailSessions: Object.fromEntries(sessions),
    detailRepairs: repairs,
    plan: { ...t.plan!, steps },
  };
  const hasConflicts = Boolean(conflicts.length || t.detailConflicts?.length);
  // An assignment conflict must never suppress a different stop in the draft.
  if (guidanceStops.length || exhausted || (hasConflicts && repairs.length)) {
    const reasons = [
      ...repairs.map(incompleteMessage),
      ...guidanceStops,
      stop,
      exhausted && "Repair failed. Revise the plan.",
    ];
    return {
      ...accepted,
      phase: "blocked",
      stop: reasons.filter(Boolean).join(" "),
    };
  }
  if (!stop && hasConflicts)
    return {
      ...accepted,
      ...resolveAssignmentConflicts({ ...t, ...accepted }, conflicts, sessions),
    };
  return {
    ...accepted,
    phase: sessions.size === steps.length ? "plan-review" : "detailing",
    stop,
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
    detailConflicts: [],
  };
}

export function planInputProblems(
  t: ProjectTask,
  hasBaseFile: (path: string) => boolean,
) {
  const problems = new Set(forbiddenEdits(t.project, t.plan!));
  const available = new Set<string>();
  for (const step of t.plan!.steps) {
    for (const path of step.files) available.add(path);
    for (const suite of t.project.environment?.suites ?? []) {
      for (const path of suite.requiredFiles ?? []) {
        if (!available.has(path) && !hasBaseFile(path)) {
          problems.add(
            `Step ${step.id} cannot run check ${suite.id}. Include ${path} in this or an earlier step.`,
          );
          available.add(path);
        }
      }
    }
  }
  return problems.size ? [...problems].join(" ") : null;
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
  const revision =
    t.phase === "detailing" && Boolean(t.detailConflicts?.length);
  const required =
    t.calls.length + Number(planner || revision) + details + 1 + reserve;
  if (required <= t.project.maxCalls) return null;
  const reason = `Insufficient call budget. Need at least ${required} starts including ${reserve} for execution. The limit is ${t.project.maxCalls}. Revise the scope or budget.`;
  return [...t.detailRepairs.map(incompleteMessage), reason].join(" ");
}
