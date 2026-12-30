import { z } from "zod";
import { containsCredential, freeze } from "./contract-values.js";
import { resolveTeam } from "./models/selection.js";
import {
  validateDraft,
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
import type {
  Document,
  GuidanceCommand,
  GuidanceSource,
} from "./project-guidance-resolver.js";

export {
  resolveGuidance,
  type GuidanceCommand,
} from "./project-guidance-resolver.js";

export type PreviewCommand = Pick<
  GuidanceCommand,
  "distribution" | "project" | "digest"
> &
  Readonly<{ input: unknown; overrides: Project["models"] }>;

const modelsPath = "config/models.json";
const assignments = {
  planner: "planner",
  planReviewer: "reviewer",
  implementer: "implementer",
  corrector: "implementer",
  codeReviewer: "reviewer",
} as const satisfies Record<TaskRole, string>;
const roleNames = Object.keys(assignments) as TaskRole[];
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
      const override = command.overrides[role];
      const choice = override ?? { model: base?.model, effort: base?.effort };
      const settings = validateProject({ models: { [role]: choice } })?.models[
        role
      ];
      if (!base || !settings) throw new GuidanceError("invalid-settings", path);
      return [
        role,
        {
          ...settings,
          profile: profiles[role] ?? null,
          assignment: assigned,
          modelSource: override ? "recipe.models." + role : base.tierSource,
          effortSource: override ? "recipe.models." + role : base.effortSource,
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
  function projection(phase: GuidancePhase, scope: GuidanceCommand["scope"]) {
    const result = taskInstructions({
      ...command,
      distribution,
      scope,
      phase,
    });
    if (result.kind === "rejected")
      throw new GuidanceError(result.reason, result.source);
    Object.assign(sources, result.sources);
    return {
      ...result.projection,
      template: result.template,
      templateDigest: result.evidence.templateDigest,
      deliveredDigest: result.evidence.deliveredDigest,
      instructionBytes: result.evidence.instructionBytes,
      requested:
        result.projection.role === "runner"
          ? null
          : settings.choices.get(result.projection.role)!,
      observedSettings: null,
      observedUse: null,
    };
  }
  const projections = (Object.keys(phases) as GuidancePhase[]).map((phase) =>
    projection(phase, [{ files: step.files, subjects }]),
  );
  const initialPlanning = projection("planning", []);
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
    policy: {
      permission: "read-only",
      isolation: "separate role snapshot",
      network: false,
      delegation: false,
      operatorApproval: "required",
      hostChecks: "explicit trust required",
      gitOwner: "runner",
    },
    settingsSource: settings.source,
    phases: projections.filter(({ phase }) => phase !== "detailing"),
    detail: projections.find(({ phase }) => phase === "detailing")!,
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
