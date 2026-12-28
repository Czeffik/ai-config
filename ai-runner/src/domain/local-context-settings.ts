import { containsCredential } from "./contract-values.js";
import {
  localContextRoles,
  refuse,
  type LocalContextCommand,
  type LocalRequestedSettings,
  type LocalTeamSelection,
} from "./local-context-facts.js";
import type { Role } from "./local.js";
import { resolveTeam } from "./models/selection.js";

const authority = {
  analyst: "planner",
  planner: "planner",
  planReviewer: "reviewer",
  implementer: "implementer",
  codeReviewer: "reviewer",
  corrector: "implementer",
} as const satisfies Record<Role, string>;

const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const efforts = ["low", "medium", "high"] as const;
type Effort = (typeof efforts)[number];
const acceptedEffort = (value: string): value is Effort =>
  efforts.some((effort) => value === effort);

function object(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function validateRequested(
  model: string | null,
  effort: string | null,
): LocalRequestedSettings {
  if (
    typeof model !== "string" ||
    !modelPattern.test(model) ||
    containsCredential(model)
  )
    refuse("invalid-settings");
  if (effort === null) return { model };
  if (!acceptedEffort(effort)) refuse("invalid-settings");
  return { model, effort };
}

function provenance(source: string) {
  if (source.startsWith("provider_overrides.openai.roles.deliver-task."))
    return "provider-role";
  if (source.startsWith("skills.deliver-task.recommendations.openai."))
    return "recommendation";
  if (source.startsWith("skills.deliver-task.roles.")) return "skill-role";
  if (source.startsWith("provider_overrides.openai.defaults."))
    return "provider-default";
  if (source.startsWith("defaults.")) return "global-default";
  if (source.startsWith("providers.openai.")) return "provider-tier";
  return "client-default";
}

function chooseTeam(
  policy: LocalTeamSelection | "ask",
  hasRecommendation: boolean,
  scopeMatches: boolean,
  selection: LocalTeamSelection | undefined,
) {
  const availableSelections: readonly LocalTeamSelection[] = hasRecommendation
    ? ["configured", "recommended"]
    : ["configured"];
  if (policy === "configured") {
    if (selection === "recommended")
      refuse("selection-conflict", availableSelections);
    return "configured";
  }
  if (policy === "ask" && selection === undefined)
    refuse("selection-required", availableSelections);
  if (policy === "recommended" && scopeMatches && selection === "configured")
    refuse("selection-conflict", availableSelections);
  if (selection === "configured") return selection;
  if (!scopeMatches) refuse("recommendation-unavailable", availableSelections);
  return "recommended";
}

export function localContextSettings({
  models,
  overrides = {},
  selection,
  recommendationScope,
}: LocalContextCommand) {
  if (
    containsCredential(models) ||
    containsCredential(overrides) ||
    containsCredential(recommendationScope)
  )
    refuse("invalid-settings");
  const explicitByRole = new Map<Role, LocalRequestedSettings>();
  for (const [role, values] of Object.entries(overrides)) {
    if (
      !localContextRoles.some((known) => role === known) ||
      !values ||
      Object.keys(values).length !== 2 ||
      !Object.hasOwn(values, "model") ||
      !Object.hasOwn(values, "effort") ||
      typeof values.effort !== "string"
    )
      refuse("invalid-settings");
    explicitByRole.set(
      role as Role,
      validateRequested(values.model, values.effort),
    );
  }
  const definition = object(object(models.skills)?.["deliver-task"]);
  if (!definition || !object(object(models.providers)?.openai))
    refuse("invalid-settings");
  const recommendation = object(object(definition.recommendations)?.openai);
  const scope = recommendation?.scope;
  const hasRecommendation =
    typeof scope === "string" &&
    Boolean(scope.trim()) &&
    ["coordinator", "planner", "reviewer", "implementer"].some((role) =>
      Object.hasOwn(recommendation!, role),
    );
  const scopeMatches = hasRecommendation && scope === recommendationScope;
  const policy = object(models.defaults)?.selection ?? "configured";
  if (policy !== "configured" && policy !== "recommended" && policy !== "ask")
    refuse("invalid-settings");
  const selected = chooseTeam(
    policy,
    hasRecommendation,
    scopeMatches,
    selection,
  );
  const roles = [
    ...new Set(
      localContextRoles
        .filter((role) => !explicitByRole.has(role))
        .map((role) => authority[role]),
    ),
  ];
  const resolution =
    roles.length === 0
      ? undefined
      : resolveTeam({
          config: models,
          skill: "deliver-task",
          provider: "openai",
          client: "codex",
          scopeMatches,
          roles,
        });
  if (resolution?.kind === "rejected") refuse("invalid-settings");
  const assignments =
    selected === "recommended"
      ? resolution?.recommendation
      : resolution?.configured;
  if (resolution && !assignments)
    refuse("recommendation-unavailable", ["configured"]);
  const byRole = localContextRoles.map((role) => {
    const explicit = explicitByRole.get(role);
    if (explicit)
      return [
        role,
        {
          requested: explicit,
          settings: {
            tier: null,
            modelState: "model",
            tierSource: "explicit",
            modelSource: "explicit",
            effortSource: "explicit",
            portableEffort: explicit.effort!,
          },
        },
      ] as const;
    const assignment = assignments?.find(
      (item) => item.role === authority[role],
    );
    if (!assignment) refuse("invalid-settings");
    const requested = validateRequested(assignment.model, assignment.effort);
    const { tier, modelState, portableEffort } = assignment;
    if (
      (tier !== null && !modelPattern.test(tier)) ||
      !["model", "inherit"].includes(modelState)
    )
      refuse("invalid-settings");
    return [
      role,
      {
        requested,
        settings: {
          tier,
          modelState,
          portableEffort,
          tierSource: provenance(assignment.tierSource),
          modelSource:
            modelState === "inherit" ? "coordinator" : "provider-tier",
          effortSource: provenance(assignment.effortSource),
        },
      },
    ] as const;
  });
  return {
    modelSelection: {
      policy,
      selected,
      status:
        resolution?.status ??
        (policy === "recommended" && !scopeMatches
          ? "recommendation_unavailable"
          : policy),
      recommendationAvailable: hasRecommendation,
      recommendationScopeConfirmed: scopeMatches,
    },
    byRole: Object.fromEntries(byRole) as Record<
      Role,
      (typeof byRole)[number][1]
    >,
  };
}
