import { z } from "zod";
import { freeze } from "../contracts.js";

type Obj = Record<string, unknown>;
type Setting = { value: string; source: string };
type Entry = { value: unknown; path: string };
const groups = ["coordinator", "worker", "reviewer"];
const commandSchema = z.strictObject({
  config: z.record(z.string(), z.unknown()),
  provider: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0),
  skill: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0)
    .optional(),
  authoritySkill: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0)
    .optional(),
  client: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0)
    .optional(),
  roles: z
    .array(
      z
        .string()
        .min(1)
        .refine((value) => value.trim().length > 0),
    )
    .optional(),
  specialists: z
    .array(
      z
        .string()
        .min(1)
        .refine((value) => value.trim().length > 0),
    )
    .optional(),
  scopeMatches: z.boolean().optional(),
  sessionModel: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0)
    .optional(),
  overrides: z
    .array(
      z.strictObject({
        role: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0),
        tier: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0)
          .optional(),
        model: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0)
          .optional(),
        effort: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0)
          .optional(),
      }),
    )
    .optional(),
});
type Assignment = {
  role: string;
  tier: string | null;
  model: string | null;
  effort: string | null;
  tierSource: string;
  effortSource: string;
  modelState: string;
  portableEffort: string | null;
};
function object(value: unknown): Obj {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected object");
  return value as Obj;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error("Expected nonempty string");
  return value;
}
function entry(parent: Obj, key: string, path: string): Entry[] {
  return Object.hasOwn(parent, key)
    ? [{ value: parent[key], path: `${path}.${key}` }]
    : [];
}
function field(entry: Entry, name: "tier" | "effort"): Setting | undefined {
  if (typeof entry.value === "string")
    return name === "tier"
      ? { value: text(entry.value), source: entry.path }
      : undefined;
  const value = object(entry.value);
  if (
    !Object.keys(value).length ||
    Object.keys(value).some((k) => k !== "tier" && k !== "effort")
  )
    throw new Error("Invalid role setting");
  return Object.hasOwn(value, name)
    ? { value: text(value[name]), source: `${entry.path}.${name}` }
    : undefined;
}

type TeamCommand = z.infer<typeof commandSchema>;
const validateTeamInput = commandSchema.safeParse;

function validateTeamConfiguration(command: TeamCommand) {
  const cfg = command.config;
  const providers = object(cfg.providers);
  if (!Object.hasOwn(providers, command.provider))
    throw new Error("Unknown provider");
  const tiers = object(providers[command.provider]);
  const skills = object(cfg.skills);
  const requestedSkill = command.skill;
  const skill = command.authoritySkill ?? requestedSkill;
  if (
    (requestedSkill && !Object.hasOwn(skills, requestedSkill)) ||
    (skill && !Object.hasOwn(skills, skill))
  )
    throw new Error("Unknown skill");
  const settings = object(skill ? skills[skill] : undefined);
  const sharedRoles = object(settings.roles);
  const defaults = object(cfg.defaults);
  const provider = object(object(cfg.provider_overrides)[command.provider]);
  const providerDefaults = object(provider.defaults);
  const providerRoles = object(object(provider.roles)[skill ?? ""]);
  const specialists = object(cfg.review_specialists);
  const requestedRoles = object(
    requestedSkill ? object(skills[requestedSkill]).roles : settings.roles,
  );
  const roleName = (role: string) =>
    (requestedSkill ?? skill) === "research-topic" &&
    role === "language_researcher"
      ? "researcher"
      : role;
  const roles = [
    ...new Set(
      [
        ...(command.roles?.length
          ? command.roles
          : Object.keys(requestedRoles).length
            ? Object.keys(requestedRoles)
            : groups),
        ...(command.specialists ?? []),
      ].map(roleName),
    ),
  ];
  const overrides = new Map<
    string,
    NonNullable<typeof command.overrides>[number]
  >();
  for (const override of command.overrides ?? []) {
    const role = roleName(override.role);
    if (
      (!roles.includes(role) && role !== "coordinator") ||
      overrides.has(role) ||
      (override.model && override.tier)
    )
      throw new Error("Invalid override");
    overrides.set(role, override);
  }
  const mode = skill
    ? defaults.selection === undefined
      ? "configured"
      : defaults.selection
    : "configured";
  if (mode !== "configured" && mode !== "recommended" && mode !== "ask")
    throw new Error("Unknown selection mode");
  const recommendation =
    mode === "configured"
      ? {}
      : object(object(settings.recommendations)[command.provider]);
  const scope =
    recommendation.scope === undefined ? null : text(recommendation.scope);
  return {
    command,
    tiers,
    skill,
    sharedRoles,
    defaults,
    providerDefaults,
    providerRoles,
    specialists,
    roles,
    overrides,
    mode,
    recommendation,
    scope,
  };
}

type TeamSelection = ReturnType<typeof validateTeamConfiguration>;

function defaultEntries(selection: TeamSelection, group: string) {
  const { command, providerDefaults, defaults } = selection;
  return [
    ...entry(
      providerDefaults,
      group,
      `provider_overrides.${command.provider}.defaults`,
    ),
    ...entry(defaults, group, "defaults"),
  ];
}

function firstSetting(
  selection: TeamSelection,
  entries: Entry[],
  wanted: "tier" | "effort",
  inDefaults = false,
  aliases: string[] = [],
): Setting | undefined {
  const { tiers } = selection;
  const effortAliases: Setting[] = [];
  const alias = (tier: Setting): Setting | undefined => {
    if (aliases.includes(tier.value)) throw new Error("Cyclic default alias");
    const values = defaultEntries(selection, tier.value);
    const found = firstSetting(selection, values, wanted, true, [
      ...aliases,
      tier.value,
    ]);
    return (
      found ??
      (wanted === "tier" && (!values.length || Object.hasOwn(tiers, tier.value))
        ? tier
        : undefined)
    );
  };
  for (const item of entries) {
    const tier = field(item, "tier");
    const isAlias =
      tier &&
      groups.includes(tier.value) &&
      !(inDefaults && Object.hasOwn(tiers, tier.value));
    if (wanted === "tier") {
      const found = isAlias ? alias(tier) : tier;
      if (found) return found;
    } else {
      const found = field(item, "effort");
      if (found) return found;
      if (isAlias) effortAliases.push(tier);
    }
  }
  for (const tier of effortAliases) {
    const found = alias(tier);
    if (found) return found;
  }
  return undefined;
}

function roleEntries(
  selection: TeamSelection,
  role: string,
  recommend: boolean,
): Entry[] {
  const {
    command,
    specialists,
    skill,
    recommendation,
    providerRoles,
    sharedRoles,
  } = selection;
  if (command.specialists?.includes(role))
    return entry(specialists, role, "review_specialists");
  const roleEntry = (mapping: Obj, path: string): Entry[] => {
    const key =
      skill === "research-topic" &&
      role === "researcher" &&
      !Object.hasOwn(mapping, role)
        ? "language_researcher"
        : role;
    return entry(mapping, key, path);
  };
  const recommended = recommend
    ? roleEntry(
        recommendation,
        `skills.${skill}.recommendations.${command.provider}`,
      )
    : [];
  return recommended.length
    ? recommended
    : [
        ...roleEntry(
          providerRoles,
          `provider_overrides.${command.provider}.roles.${skill}`,
        ),
        ...roleEntry(sharedRoles, `skills.${skill}.roles`),
      ];
}

function roleModel(
  selection: TeamSelection,
  role: string,
  modelOverride: string | undefined,
  entries: Entry[],
  defaultValues: Entry[],
) {
  const { command, tiers } = selection;
  let tier: string | null = null,
    model: string | null = null,
    tierSource = `request.${role}.model`,
    modelState = "model";
  let legacy: Setting | undefined;
  if (modelOverride !== undefined) model = text(modelOverride);
  else {
    const setting =
      firstSetting(selection, entries, "tier") ??
      firstSetting(selection, defaultValues, "tier", true) ??
      (role === "coordinator" && command.sessionModel
        ? { value: "session", source: "session" }
        : undefined);
    if (!setting) throw new Error("Missing tier");
    tier = setting.value;
    tierSource = setting.source;
    if (tier === "session" || tier === "inherit") {
      modelState = tier;
      model =
        tier === "session" || role === "coordinator"
          ? (command.sessionModel ?? null)
          : null;
    } else {
      if (!Object.hasOwn(tiers, tier)) throw new Error("Unknown tier");
      const value = tiers[tier];
      if (typeof value === "string") model = text(value);
      else {
        const item = object(value);
        model = text(item.model);
        if (item.effort !== undefined)
          legacy = {
            value: text(item.effort),
            source: `providers.${command.provider}.${tier}.effort`,
          };
      }
    }
  }
  return { tier, model, tierSource, modelState, legacy };
}

function mappedEffort(command: TeamCommand, effort: Setting | undefined) {
  if (!effort || effort.value === "default") return null;
  if (!["low", "medium", "high"].includes(effort.value))
    throw new Error("Unknown effort");
  if (command.config.efforts === undefined) return effort.value;
  const client =
    command.client ??
    (command.provider === "openai"
      ? "codex"
      : command.provider === "anthropic"
        ? "claude"
        : "");
  const provider = object(object(command.config.efforts)[command.provider]);
  const mapped = text(object(provider[client])[effort.value]);
  if (/\s/.test(mapped)) throw new Error("Invalid mapped effort");
  return mapped;
}

function assignRole(
  selection: TeamSelection,
  role: string,
  recommend: boolean,
): Assignment {
  const { command, overrides } = selection;
  const override = overrides.get(role);
  const explicit: Obj = {};
  if (override?.tier !== undefined) explicit.tier = override.tier;
  if (override?.effort !== undefined) explicit.effort = override.effort;
  const entries = [
    ...(Object.keys(explicit).length
      ? [{ value: explicit, path: `request.${role}` }]
      : []),
    ...roleEntries(selection, role, recommend),
  ];
  const group =
    command.specialists?.includes(role) || role === "source_reviewer"
      ? "reviewer"
      : role === "coordinator" || role === "reviewer"
        ? role
        : "worker";
  const defaultValues = defaultEntries(selection, group);
  const { tier, model, tierSource, modelState, legacy } = roleModel(
    selection,
    role,
    override?.model,
    entries,
    defaultValues,
  );
  const effort =
    firstSetting(selection, entries, "effort") ??
    firstSetting(selection, defaultValues, "effort", true) ??
    legacy;
  return {
    role,
    tier,
    model,
    effort: mappedEffort(command, effort),
    tierSource,
    effortSource: effort?.source ?? "client default",
    modelState,
    portableEffort: effort?.value ?? null,
  };
}

function teamAssignments(
  selection: TeamSelection,
  recommend: boolean,
): Assignment[] {
  const assignments = selection.roles.map((role) =>
    assignRole(selection, role, recommend),
  );
  if (
    !assignments.some(
      (a) => a.modelState === "inherit" && a.role !== "coordinator",
    )
  )
    return assignments;
  const coordinator =
    assignments.find((a) => a.role === "coordinator") ??
    assignRole(selection, "coordinator", recommend);
  return assignments.map((a) =>
    a.modelState === "inherit" && a.role !== "coordinator"
      ? { ...a, model: coordinator.model }
      : a,
  );
}

export function resolveTeam(raw: unknown) {
  const parsed = validateTeamInput(raw);
  if (!parsed.success)
    return freeze({ kind: "rejected" as const, reason: "Invalid command" });
  try {
    const selection = validateTeamConfiguration(parsed.data);
    const { mode, recommendation, scope } = selection;
    const configured = teamAssignments(selection, false);
    const recommended =
      mode !== "configured" &&
      parsed.data.scopeMatches &&
      Object.keys(recommendation).some((k) => k !== "scope")
        ? teamAssignments(selection, true)
        : null;
    const status =
      mode === "recommended" && !recommended
        ? "recommendation_unavailable"
        : mode;
    return freeze({
      kind: "resolved" as const,
      mode,
      status,
      configured,
      recommendation: recommended,
      recommendationScope: scope,
      selected:
        status === "configured"
          ? configured
          : status === "recommended"
            ? recommended
            : null,
    });
  } catch {
    return freeze({ kind: "rejected" as const, reason: "Invalid selection" });
  }
}
