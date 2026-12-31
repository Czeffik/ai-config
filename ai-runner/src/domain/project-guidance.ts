import { z } from "zod";
import { containsCredential, freeze } from "./contract-values.js";
import { resolveTeam } from "./models/selection.js";
import {
  validateDraft,
  forbiddenEdits,
  examplePlanSchema,
  validateProject,
  type Project,
  type TaskRole,
} from "./project-task.js";
import {
  GuidanceError,
  phases,
  subjects,
  type GuidancePhase,
} from "./project-guidance-map.js";
import { taskInstructions } from "./project-instructions.js";
import { planningScope } from "./project-scope.js";
import type {
  Document,
  GuidanceCommand,
  GuidanceSource,
} from "./project-guidance-resolver.js";

export {
  resolveGuidance,
  type GuidanceCommand,
} from "./project-guidance-resolver.js";

type PreviewCommand = Pick<
  GuidanceCommand,
  "distribution" | "project" | "digest"
> &
  Readonly<{
    input: unknown;
    overrides: Project["models"];
    planningMode?: Project["planningMode"];
    editPolicy?: Project["editPolicy"];
    knownScope?: Project["scope"];
  }>;

const modelsPath = "config/models.json";
const inheritance: Partial<Record<TaskRole, TaskRole>> = {
  testDrafter: "implementer",
  subjectDrafter: "implementer",
  detailPlanner: "planner",
  finalReviewer: "codeReviewer",
};
const assignments = {
  planner: "planner",
  planReviewer: "reviewer",
  implementer: "implementer",
  corrector: "implementer",
  codeReviewer: "reviewer",
  detailPlanner: "planner",
  finalReviewer: "reviewer",
  testDrafter: "implementer",
  subjectDrafter: "implementer",
} as const satisfies Record<TaskRole, string>;
const roleNames = Object.keys(assignments) as (keyof typeof assignments)[];
const example = z.strictObject({
  plan: examplePlanSchema,
  subjects: z.array(subjects).min(1),
  correction: z.string().trim().min(1).max(4000),
  profiles: z
    .partialRecord(
      z.enum(roleNames),
      z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
    )
    .default({}),
});

function validatePreview(input: unknown) {
  const result = example.safeParse(input);
  if (!result.success || containsCredential(result.data)) return null;
  const { plan, subjects } = result.data;
  const step = plan.steps[0];
  if (!step || plan.steps.length !== 1 || plan.questions.length) return null;
  return validateDraft({
    ...plan,
    steps: [{ ...step, scope: [{ files: step.files, subjects }] }],
  })
    ? result.data
    : null;
}
type Example = NonNullable<ReturnType<typeof validatePreview>>;

export function requestedSettings(
  command: Pick<PreviewCommand, "distribution" | "overrides" | "digest">,
  profiles: Example["profiles"],
  file: Document | undefined,
) {
  const path = modelsPath;
  if (!file) throw new GuidanceError("missing-source", path);
  let config: unknown;
  try {
    config = JSON.parse(file.text);
  } catch {
    throw new GuidanceError("invalid-settings", path);
  }
  const team = resolveTeam({
    provider: "openai",
    client: "codex",
    skill: "deliver-task",
    config,
  });
  if (team.kind !== "resolved")
    throw new GuidanceError("unresolved-settings", path);
  const choices = new Map(
    roleNames.map((role) => {
      const assigned = assignments[role];
      // Project tasks use the configured delivery team, including in ask mode.
      const base = team.configured.find((s) => s.role === assigned);
      const fallback = inheritance[role] ?? role;
      const selected = command.overrides[role] ? role : fallback;
      const override = command.overrides[selected];
      const choice = override ?? { model: base?.model, effort: base?.effort };
      const settings = validateProject({ models: { [role]: choice } })?.models[
        role
      ];
      if (!base || !settings) throw new GuidanceError("invalid-settings", path);
      return [
        role,
        {
          ...settings,
          profile: profiles[role] ?? profiles[fallback] ?? null,
          origin: override
            ? "project.models." + selected
            : "config/models.json deliver-task." + assigned,
          assignment: assigned,
          modelSource: override ? "recipe.models." + selected : base.tierSource,
          effortSource: override
            ? "recipe.models." + selected
            : base.effortSource,
        },
      ] as const;
    }),
  );
  return {
    choices,
    source: {
      path,
      digest: "sha256:" + command.digest(file.text),
      revision: command.distribution.revision,
    },
  };
}

function preparePreview(command: PreviewCommand, example: Example) {
  const { plan, correction, subjects, profiles } = example;
  const step = plan.steps[0]!;
  const documents = new Map<string, Document>();
  const distribution = {
    revision: command.distribution.revision,
    read(paths: readonly string[]) {
      const remaining = paths.filter((path) => !documents.has(path));
      if (remaining.length)
        for (const [path, doc] of command.distribution.read(remaining))
          documents.set(path, doc);
      return documents;
    },
  };
  const settings = requestedSettings(
    command,
    profiles,
    distribution.read([modelsPath]).get(modelsPath),
  );

  const sources: Record<string, GuidanceSource> = {};
  const planningMode = command.planningMode ?? "detailed";
  const completePlan = planningMode === "single";
  function projection(phase: GuidancePhase, scope: GuidanceCommand["scope"]) {
    const result = taskInstructions({
      ...command,
      distribution,
      scope,
      phase,
      completePlan,
    });
    if (result.kind === "rejected")
      throw new GuidanceError(result.reason, result.source);
    Object.assign(sources, result.sources);
    // The preview has one step, so its independent code review is cumulative.
    const activity =
      phase === "code-review"
        ? "finalReviewer"
        : phase === "detailing"
          ? "detailPlanner"
          : result.projection.role;
    return {
      ...result.projection,
      template: result.template,
      templateDigest: result.evidence.templateDigest,
      deliveredDigest: result.evidence.deliveredDigest,
      instructionBytes: result.evidence.instructionBytes,
      activity,
      requested: activity === "runner" ? null : settings.choices.get(activity)!,
      observedSettings: null,
      observedUse: null,
    };
  }
  const phasesToPreview = (Object.keys(phases) as GuidancePhase[]).filter(
    (phase) => !completePlan || phase !== "detailing",
  );
  const proposedScope = [{ files: step.files, subjects }];
  const planningProject = { planningMode, scope: command.knownScope };
  const projections = phasesToPreview.map((phase) =>
    projection(
      phase,
      completePlan && phase === "planning"
        ? planningScope(planningProject, proposedScope)
        : proposedScope,
    ),
  );
  const initialPlanning = projection(
    "planning",
    completePlan ? planningScope(planningProject) : [],
  );
  return freeze({
    initialPlanning,
    kind: "preview" as const,
    revisions: {
      project: command.project.revision,
      distribution: command.distribution.revision,
    },
    plan,
    subjects,
    correction,
    planningMode,
    editPolicy: command.editPolicy ?? null,
    forbiddenEdits: forbiddenEdits(command, plan),
    policy: {
      permission: "read-only except scoped implementer and corrector",
      isolation: "separate role snapshot",
      network: false,
      delegation: false,
      operatorApproval: "required",
      hostChecks: "disabled; trusted offline containers only",
      gitOwner: "runner",
    },
    settingsSource: settings.source,
    phases: projections.filter(({ phase }) => phase !== "detailing"),
    detail: projections.find(({ phase }) => phase === "detailing") ?? null,
    commitPreparation: {
      paths: step.files,
      message: step.title,
      requiredEvidence: [
        "Exact staged diff within these paths",
        step.tests,
        "Passing checks and independent review of the same corrected tree",
      ],
      observedEvidence: null,
    },
    sources,
  });
}
export type TaskPreview = ReturnType<typeof preparePreview>;

export function previewTask(command: PreviewCommand) {
  const example = validatePreview(command.input);
  if (!example)
    return freeze({ kind: "rejected" as const, reason: "invalid-preview" });
  try {
    return preparePreview(command, example);
  } catch (error) {
    if (!(error instanceof GuidanceError)) throw error;
    return freeze({
      kind: "rejected" as const,
      reason: error.reason,
      source: error.source,
    });
  }
}
