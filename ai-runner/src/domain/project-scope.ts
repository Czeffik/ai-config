import type { GuidancePhase } from "./project-guidance-map.js";
import type { GuidanceCommand } from "./project-guidance-resolver.js";
import {
  forbiddenEdits,
  type Project,
  type ProjectTask,
  type TaskStep,
} from "./project-task.js";

export type GuidanceRequest = Pick<
  GuidanceCommand,
  "phase" | "scope" | "draft" | "completePlan"
>;

// On revision the explicit recipe supplies the current known scope. Keep
// discovered paths until the planner replaces the draft. The complete planner
// also needs newly discovered subjects for paths already in the recipe.
export function planningScope(
  project: Pick<Project, "scope" | "planningMode">,
  proposed: GuidanceRequest["scope"] = [],
) {
  const known = project.scope ?? [];
  const declared = new Map(
    known.flatMap(({ files, subjects }) =>
      files.map((file) => [file, subjects]),
    ),
  );
  return [
    ...known,
    ...proposed
      .map((group) => ({
        ...group,
        files: group.files.filter((file) => {
          const subjects = declared.get(file);
          return (
            !subjects ||
            (project.planningMode === "single" &&
              group.subjects.some((subject) => !subjects.includes(subject)))
          );
        }),
      }))
      .filter((group) => group.files.length),
  ];
}

export function assignmentScope(
  t: ProjectTask,
  phase: GuidancePhase,
  step?: TaskStep,
) {
  if (phase === "planning")
    return planningScope(
      t.project,
      // Resolve a rejected draft from trusted context. The prior assignments
      // remain in the prompt as evidence, never as new guidance authority.
      t.plan && !forbiddenEdits(t.project, t.plan).length
        ? t.plan.steps.flatMap((step) => step.scope)
        : [],
    );
  const steps = t.plan!.steps;
  if (!step || (phase === "code-review" && step.id === steps.at(-1)!.id))
    return steps.flatMap((s) => s.scope);
  return step.scope;
}

export function assignmentGuidance(
  t: ProjectTask,
  phase: GuidancePhase,
  step?: TaskStep,
): GuidanceRequest {
  const completePlan =
    t.project.planningMode === "single" &&
    (phase === "planning" || phase === "plan-review");
  return {
    phase,
    scope: assignmentScope(t, phase, step),
    ...(completePlan ? { completePlan } : {}),
  };
}

// Resolve newly known planning obligations and every dependent delivery
// before any detail, independent plan review or approval.
export function guidanceRequests(t: ProjectTask): GuidanceRequest[] {
  if (t.phase === "planning") return [assignmentGuidance(t, "planning")];
  const steps = t.plan!.steps;
  const scope = steps.flatMap((step) => step.scope);
  const requests: GuidanceRequest[] = [
    t.project.planningMode === "single"
      ? assignmentGuidance(t, "planning")
      : { phase: "planning", scope },
    assignmentGuidance(t, "plan-review"),
  ];
  for (const step of steps) {
    if (steps.length > 1 && t.project.planningMode !== "single")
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
