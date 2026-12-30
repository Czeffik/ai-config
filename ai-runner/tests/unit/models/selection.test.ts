import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveTeam } from "../../../src/domain/models/selection.js";

const config = JSON.parse(
  readFileSync(
    new URL("../../../../config/models.json", import.meta.url),
    "utf8",
  ),
);
const command = { config, provider: "openai", skill: "deliver-task" };

describe("team selection", () => {
  it("matches the legacy OpenAI and Anthropic preview assignments", () => {
    // given: the shared provider configuration
    // when: preview resolves both providers
    const openai = resolveTeam(command);
    const anthropic = resolveTeam({ ...command, provider: "anthropic" });
    // then: provider defaults, overrides, and mappings determine assignments
    expect(openai).toMatchObject({
      kind: "resolved",
      status: "configured",
      configured: [
        {
          role: "coordinator",
          tier: "frontier",
          model: config.providers.openai.frontier,
          effort: null,
        },
        { role: "planner", tier: "advanced", effort: "high" },
        { role: "implementer", tier: "advanced", effort: "high" },
        { role: "reviewer", tier: "advanced", effort: "high" },
      ],
    });
    expect(anthropic).toMatchObject({
      kind: "resolved",
      configured: [
        { role: "coordinator", tier: "session", model: null },
        { role: "planner", tier: "inherit", model: null },
        {
          role: "implementer",
          tier: "lightweight",
          model: config.providers.anthropic.lightweight,
        },
        {
          role: "reviewer",
          tier: "standard",
          model: config.providers.anthropic.standard,
        },
      ],
    });
  });
  it("honors explicit choices and rejects conflicting or unavailable settings", () => {
    // given: an explicit model and portable effort
    const chosen = resolveTeam({
      ...command,
      roles: ["implementer"],
      overrides: [{ role: "implementer", model: "custom", effort: "low" }],
    });
    // when: the selection is resolved
    // then: request fields override configuration
    expect(chosen).toMatchObject({
      kind: "resolved",
      configured: [{ model: "custom", effort: "low" }],
    });
    expect(
      resolveTeam({
        ...command,
        overrides: [{ role: "implementer", model: "x", tier: "standard" }],
      }).kind,
    ).toBe("rejected");
    expect(resolveTeam({ ...command, provider: "missing" }).kind).toBe(
      "rejected",
    );
  });
  it("requires a scope match for recommended selection and leaves ask undecided", () => {
    // given: a skill recommendation with a declared scope
    const recommended = structuredClone(config);
    recommended.defaults.selection = "recommended";
    // when: scope is absent or matched
    // then: no recommendation is silently substituted
    expect(
      resolveTeam({
        config: recommended,
        provider: "openai",
        skill: "research-topic",
      }),
    ).toMatchObject({
      status: "recommendation_unavailable",
      recommendation: null,
    });
    expect(
      resolveTeam({
        config: recommended,
        provider: "openai",
        skill: "research-topic",
        scopeMatches: true,
      }),
    ).toMatchObject({
      status: "recommended",
      recommendation: expect.any(Array),
    });
    recommended.defaults.selection = "ask";
    expect(
      resolveTeam({
        config: recommended,
        provider: "openai",
        skill: "research-topic",
        scopeMatches: true,
      }),
    ).toMatchObject({ status: "ask" });
  });
});

it("uses the historical research role alias independently at each precedence level", () => {
  // given: shared settings use the modern name while provider overrides use the legacy alias
  const customized = structuredClone(config);
  customized.provider_overrides.openai = {
    roles: { "research-topic": { language_researcher: "lightweight" } },
  };
  // when: the researcher is resolved
  const result = resolveTeam({
    config: customized,
    provider: "openai",
    skill: "research-topic",
    roles: ["researcher"],
  });
  // then: the provider override wins over the shared role
  expect(result).toMatchObject({
    kind: "resolved",
    configured: [{ tier: "lightweight" }],
  });
});

it("matches both captured legacy preview assignment fields", () => {
  // given: the recorded F1a provider previews
  const fixture = JSON.parse(
    readFileSync(
      new URL("../../../../tests/runner-contract/models.json", import.meta.url),
      "utf8",
    ),
  );
  for (const provider of ["openai", "anthropic"]) {
    const expected = JSON.parse(
      fixture.scenarios.find(
        (item: { name: string }) => item.name === `models-${provider}`,
      ).stdout,
    );
    // when: the same supplied configuration is resolved
    const result = resolveTeam({ config, provider, skill: "deliver-task" });
    // then: all selection fields agree with the recorded result
    expect(result.kind).toBe("resolved");
    if (result.kind !== "resolved") continue;
    const actual = result.configured.map((item) => ({
      role: item.role,
      tier: item.tier,
      model: item.model,
      effort: item.effort,
      tier_source: item.tierSource,
      effort_source: item.effortSource,
      model_state: item.modelState,
      portable_effort: item.portableEffort,
    }));
    expect(actual).toEqual(
      expected.roles.map(
        ({ model_source: _source, ...rest }: { model_source: string }) => rest,
      ),
    );
  }
});

it("rejects cycles and unsupported client effort mappings", () => {
  // given: a cyclic alias and an unmapped client
  const cyclic = structuredClone(config);
  cyclic.defaults.worker = "reviewer";
  cyclic.defaults.reviewer = "worker";
  // when: a worker is resolved
  // then: resolution stops rather than guessing
  expect(
    resolveTeam({
      config: cyclic,
      provider: "openai",
      skill: "deliver-task",
      roles: ["implementer"],
    }).kind,
  ).toBe("rejected");
  expect(resolveTeam({ ...command, client: "unknown" }).kind).toBe("rejected");
});

it("applies direct role effort before the aliased group default", () => {
  // given: a role overriding only effort and inheriting its model tier
  const custom = structuredClone(config);
  custom.skills["deliver-task"].roles.implementer = {
    tier: "worker",
    effort: "low",
  };
  // when: the implementer is resolved
  // then: its explicit effort takes precedence over the worker default
  expect(
    resolveTeam({
      config: custom,
      provider: "openai",
      skill: "deliver-task",
      roles: ["implementer"],
    }),
  ).toMatchObject({
    kind: "resolved",
    configured: [{ tier: "advanced", effort: "low" }],
  });
});
it("rejects null mode and honors authority skill role aliases", () => {
  const invalid = structuredClone(config);
  invalid.defaults.selection = null;
  expect(
    resolveTeam({ config: invalid, provider: "openai", skill: "deliver-task" })
      .kind,
  ).toBe("rejected");
  expect(
    resolveTeam({
      config,
      provider: "openai",
      authoritySkill: "research-topic",
      roles: ["language_researcher"],
    }),
  ).toMatchObject({ kind: "resolved", configured: [{ role: "researcher" }] });
});
it("applies Anthropic research override with authority skill alone", () => {
  expect(
    resolveTeam({
      config,
      provider: "anthropic",
      authoritySkill: "research-topic",
      roles: ["language_researcher"],
    }),
  ).toMatchObject({
    kind: "resolved",
    configured: [
      {
        role: "researcher",
        tier: "lightweight",
        model: config.providers.anthropic.lightweight,
      },
    ],
  });
});
it.each([
  { provider: " " },
  { skill: " " },
  { authoritySkill: " " },
  { client: " " },
  { roles: [" "] },
  { specialists: [" "] },
  { sessionModel: " " },
  { overrides: [{ role: " " }] },
  { overrides: [{ role: "planner", tier: " " }] },
  { overrides: [{ role: "planner", model: " " }] },
  { overrides: [{ role: "planner", effort: " " }] },
])("rejects a blank selection field before resolving a team (%j)", (input) => {
  // given: an otherwise configured team with a blank request field
  // when: validating the request
  const result = resolveTeam({ ...command, ...input });
  // then: configuration fallback cannot hide an invalid command
  expect(result).toEqual({ kind: "rejected", reason: "Invalid command" });
});

it("keeps a tier's effort source separate from an explicit model override", () => {
  // given: a coordinator tier that supplies its own effort
  const settings = { ...config, defaults: { coordinator: "standard" } };
  const request = { ...command, config: settings, roles: ["coordinator"] };
  // when: comparing the tier with a directly requested model
  const fromTier = resolveTeam(request);
  const explicit = resolveTeam({
    ...request,
    overrides: [{ role: "coordinator", model: "custom" }],
  });
  // then: only the tier supplies the portable effort
  expect(fromTier).toMatchObject({
    configured: [
      {
        tier: "standard",
        effort: "medium",
        effortSource: "providers.openai.standard.effort",
      },
    ],
  });
  expect(explicit).toMatchObject({
    configured: [
      {
        tier: null,
        model: "custom",
        effort: null,
        effortSource: "client default",
      },
    ],
  });
});
