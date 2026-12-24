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

export function resolveTeam(raw: unknown) {
  const parsed = commandSchema.safeParse(raw);
  if (!parsed.success)
    return freeze({ kind: "rejected" as const, reason: "Invalid command" });
  try {
    const c = parsed.data;
    const cfg = c.config;
    const providers = object(cfg.providers);
    if (!Object.hasOwn(providers, c.provider))
      throw new Error("Unknown provider");
    const tiers = object(providers[c.provider]);
    const skills = object(cfg.skills);
    const requestedSkill = c.skill;
    const skill = c.authoritySkill ?? requestedSkill;
    if (
      (requestedSkill && !Object.hasOwn(skills, requestedSkill)) ||
      (skill && !Object.hasOwn(skills, skill))
    )
      throw new Error("Unknown skill");
    const settings = object(skill ? skills[skill] : undefined);
    const sharedRoles = object(settings.roles);
    const defaults = object(cfg.defaults);
    const provider = object(object(cfg.provider_overrides)[c.provider]);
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
          ...(c.roles?.length
            ? c.roles
            : Object.keys(requestedRoles).length
              ? Object.keys(requestedRoles)
              : groups),
          ...(c.specialists ?? []),
        ].map(roleName),
      ),
    ];
    const overrides = new Map<
      string,
      NonNullable<typeof c.overrides>[number]
    >();
    for (const override of c.overrides ?? []) {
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
        : object(object(settings.recommendations)[c.provider]);
    const scope =
      recommendation.scope === undefined ? null : text(recommendation.scope);
    const defaultEntries = (group: string) => [
      ...entry(
        providerDefaults,
        group,
        `provider_overrides.${c.provider}.defaults`,
      ),
      ...entry(defaults, group, "defaults"),
    ];
    const first = (
      entries: Entry[],
      wanted: "tier" | "effort",
      inDefaults = false,
      aliases: string[] = [],
    ): Setting | undefined => {
      const effortAliases: Setting[] = [];
      const alias = (tier: Setting): Setting | undefined => {
        if (aliases.includes(tier.value))
          throw new Error("Cyclic default alias");
        const values = defaultEntries(tier.value);
        const found = first(values, wanted, true, [...aliases, tier.value]);
        return (
          found ??
          (wanted === "tier" &&
          (!values.length || Object.hasOwn(tiers, tier.value))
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
    };
    const roleEntries = (role: string, recommend: boolean): Entry[] => {
      if (c.specialists?.includes(role))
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
            `skills.${skill}.recommendations.${c.provider}`,
          )
        : [];
      return recommended.length
        ? recommended
        : [
            ...roleEntry(
              providerRoles,
              `provider_overrides.${c.provider}.roles.${skill}`,
            ),
            ...roleEntry(sharedRoles, `skills.${skill}.roles`),
          ];
    };
    const assign = (role: string, recommend: boolean): Assignment => {
      const override = overrides.get(role);
      const explicit: Obj = {};
      if (override?.tier !== undefined) explicit.tier = override.tier;
      if (override?.effort !== undefined) explicit.effort = override.effort;
      const entries = [
        ...(Object.keys(explicit).length
          ? [{ value: explicit, path: `request.${role}` }]
          : []),
        ...roleEntries(role, recommend),
      ];
      const group =
        c.specialists?.includes(role) || role === "source_reviewer"
          ? "reviewer"
          : role === "coordinator" || role === "reviewer"
            ? role
            : "worker";
      const defaultValues = defaultEntries(group);
      let tier: string | null = null,
        model: string | null = null,
        tierSource = `request.${role}.model`,
        modelState = "model";
      let legacy: Setting | undefined;
      if (override?.model !== undefined) model = text(override.model);
      else {
        const setting =
          first(entries, "tier") ??
          first(defaultValues, "tier", true) ??
          (role === "coordinator" && c.sessionModel
            ? { value: "session", source: "session" }
            : undefined);
        if (!setting) throw new Error("Missing tier");
        tier = setting.value;
        tierSource = setting.source;
        if (tier === "session" || tier === "inherit") {
          modelState = tier;
          model =
            tier === "session" || role === "coordinator"
              ? (c.sessionModel ?? null)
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
                source: `providers.${c.provider}.${tier}.effort`,
              };
          }
        }
      }
      const effort =
        first(entries, "effort") ??
        first(defaultValues, "effort", true) ??
        legacy;
      let mapped: string | null = null;
      if (effort && effort.value !== "default") {
        if (!["low", "medium", "high"].includes(effort.value))
          throw new Error("Unknown effort");
        if (cfg.efforts === undefined) mapped = effort.value;
        else {
          const client =
            c.client ??
            (c.provider === "openai"
              ? "codex"
              : c.provider === "anthropic"
                ? "claude"
                : "");
          mapped = text(
            object(object(object(cfg.efforts)[c.provider])[client])[
              effort.value
            ],
          );
          if (/\s/.test(mapped)) throw new Error("Invalid mapped effort");
        }
      }
      return {
        role,
        tier,
        model,
        effort: mapped,
        tierSource,
        effortSource: effort?.source ?? "client default",
        modelState,
        portableEffort: effort?.value ?? null,
      };
    };
    const team = (recommend: boolean): Assignment[] => {
      const assignments = roles.map((role) => assign(role, recommend));
      if (
        !assignments.some(
          (a) => a.modelState === "inherit" && a.role !== "coordinator",
        )
      )
        return assignments;
      const coordinator =
        assignments.find((a) => a.role === "coordinator") ??
        assign("coordinator", recommend);
      return assignments.map((a) =>
        a.modelState === "inherit" && a.role !== "coordinator"
          ? { ...a, model: coordinator.model }
          : a,
      );
    };
    const configured = team(false);
    const recommended =
      mode !== "configured" &&
      c.scopeMatches &&
      Object.keys(recommendation).some((k) => k !== "scope")
        ? team(true)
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
