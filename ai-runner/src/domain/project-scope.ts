import type { GuidancePhase } from "./project-guidance-map.js";
import type { GuidanceCommand } from "./project-guidance-resolver.js";
import type { ProjectTask, TaskStep } from "./project-task.js";

export type GuidanceRequest = Pick<
  GuidanceCommand,
  "phase" | "scope" | "draft"
>;

// On revision the explicit recipe supplies the current known scope. Keep
// discovered paths not covered by it until the planner replaces the draft.
export function planningScope(task: ProjectTask) {
  const known = task.project.scope ?? [];
  const declared = new Set(known.flatMap((group) => group.files));
  const previous = task.plan?.steps.flatMap((step) => step.scope) ?? [];
  return [
    ...known,
    ...previous
      .map((group) => ({
        ...group,
        files: group.files.filter((file) => !declared.has(file)),
      }))
      .filter((group) => group.files.length),
  ];
}

export function assignmentScope(
  t: ProjectTask,
  phase: GuidancePhase,
  step?: TaskStep,
) {
  if (phase === "planning") return planningScope(t);
  const steps = t.plan!.steps;
  if (!step || (phase === "code-review" && step.id === steps.at(-1)!.id))
    return steps.flatMap((s) => s.scope);
  return step.scope;
}

// Resolve newly known planning obligations and every dependent delivery
// before any detail, independent plan review or approval.
export function guidanceRequests(t: ProjectTask): GuidanceRequest[] {
  if (t.phase === "planning")
    return [{ phase: "planning", scope: planningScope(t) }];
  const steps = t.plan!.steps;
  const scope = steps.flatMap((step) => step.scope);
  const requests: GuidanceRequest[] = [
    { phase: "planning", scope },
    { phase: "plan-review", scope },
  ];
  for (const step of steps) {
    if (steps.length > 1)
      requests.push({ phase: "detailing", scope: step.scope });
    if (t.project.testDraft)
      requests.push({
        phase: "implementing",
        scope: step.scope,
        draft: "testDrafter",
      });
    if (t.project.commitSubject !== "title")
      requests.push({
        phase: "committing",
        scope: step.scope,
        draft: "subjectDrafter",
      });
    for (const phase of [
      "implementing",
      "correcting",
      "code-review",
      "committing",
    ] as const) {
      if (phase === "correcting" && t.project.corrections === 0) continue;
      requests.push({ phase, scope: assignmentScope(t, phase, step) });
    }
  }
  return requests;
}
