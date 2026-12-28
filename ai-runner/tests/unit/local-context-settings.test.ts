import { expect, it } from "vitest";
import {
  prepareLocalContext,
  type LocalContextCommand,
} from "../../src/domain/local-context.js";
import {
  localContextFixture,
  modelFixture,
  sha256,
} from "../fixtures/local-context.js";

function preview(patch: Partial<LocalContextCommand>) {
  const outcome = prepareLocalContext(
    { ...localContextFixture(), ...patch },
    sha256,
  );
  expect(outcome.kind).toBe("prepared");
  if (outcome.kind !== "prepared") throw Error(outcome.reason);
  return outcome.preview;
}

it.each(["baseline", "team"] as const)(
  "changes only the explicit code reviewer in %s",
  (explicit) => {
    // given: the unchanged team and an explicit pair equal to the selected values
    const initial = preview({ explicit });
    const equal = preview({
      explicit,
      overrides: { codeReviewer: { model: "gpt-6.2-sol", effort: "high" } },
    });
    // when: only the code reviewer gets another explicit pair
    const changed = preview({
      explicit,
      overrides: { codeReviewer: { model: "user-model", effort: "low" } },
    });
    // then: all other roles keep their complete projection and the equal pair has explicit provenance
    for (const [role, output] of Object.entries(initial.roles)) {
      if (role !== "codeReviewer")
        expect(changed.roles[role as keyof typeof changed.roles]).toEqual(
          output,
        );
    }
    expect(changed.roles.codeReviewer.requested).toEqual({
      model: "user-model",
      effort: "low",
    });
    expect(equal.roles.codeReviewer.requested).toEqual(
      initial.roles.codeReviewer.requested,
    );
    expect(equal.roles.codeReviewer.settings.modelSource).toBe("explicit");
    expect(equal.roles.codeReviewer.settings.effortSource).toBe("explicit");
    expect(equal.variantDigest).not.toBe(initial.variantDigest);
  },
);

it("resolves provider roles and defaults, independent fields, aliases and tier effort", () => {
  // given: partial role settings and overlapping alias and provider-tier names
  const models = {
    ...modelFixture,
    defaults: {
      ...modelFixture.defaults,
      worker: { tier: "worker", effort: "medium" },
      reviewer: { tier: "standard" },
    },
    providers: {
      ...modelFixture.providers,
      openai: {
        ...modelFixture.providers.openai,
        worker: "direct-provider-tier",
      },
    },
    provider_overrides: {
      ...modelFixture.provider_overrides,
      openai: { roles: { "deliver-task": { planner: { effort: "low" } } } },
    },
  };
  // when: the configured selectors resolve each field
  const result = preview({ models });
  // then: provider effort wins, alias resolves through the default direct tier, and legacy effort survives
  expect(result.roles.planner.requested).toEqual({
    model: "direct-provider-tier",
    effort: "low",
  });
  expect(result.roles.planner.settings.effortSource).toBe("provider-role");
  expect(result.roles.implementer.requested).toEqual({
    model: "direct-provider-tier",
    effort: "medium",
  });
  expect(result.roles.planReviewer.requested).toEqual({
    model: "gpt-6.1-terra",
    effort: "medium",
  });
  expect(result.roles.planReviewer.settings.effortSource).toBe("provider-tier");
});

it("omits client default effort and resolves inherit without reading a session", () => {
  // given: a resolved coordinator and a worker assigning inherit and default effort
  const models = {
    ...modelFixture,
    defaults: {
      ...modelFixture.defaults,
      worker: { tier: "inherit", effort: "default" },
    },
  };
  // when: both that team and a team with an absent effort mapping are projected
  const inherited = preview({ models });
  const { efforts: _efforts, ...noMapping } = modelFixture;
  const portable = preview({ models: noMapping });
  // then: the worker inherits the coordinator, the default is absent and unmapped configuration uses the portable effort
  expect(inherited.roles.implementer.requested).toEqual({
    model: "gpt-6.3-astra",
  });
  expect(inherited.roles.implementer.settings.modelState).toBe("inherit");
  expect(portable.roles.implementer.requested.effort).toBe("high");
});

it.each(["session", "inherit", "missing-map", "missing-tier", "bad-effort"])(
  "refuses unresolved or missing settings %s",
  (kind) => {
    // given: one broken provider setting or unresolved model
    let models: Record<string, unknown> = structuredClone(modelFixture);
    if (kind === "missing-map")
      models = {
        ...models,
        efforts: { openai: { codex: { medium: "medium" } } },
      };
    else
      models = {
        ...models,
        defaults: {
          ...modelFixture.defaults,
          coordinator: "session",
          worker: {
            tier: kind === "bad-effort" ? "advanced" : kind,
            effort: kind === "bad-effort" ? "maximum" : "high",
          },
        },
      };
    // when: the unresolved settings are used
    const result = prepareLocalContext(
      { ...localContextFixture(), models },
      sha256,
    );
    // then: the preflight fails without a partially configured team
    expect(result).toEqual({ kind: "rejected", reason: "invalid-settings" });
  },
);

it("requires a single confirmed recommendation scope or explicit configured selection", () => {
  // given: ask mode with one provider recommendation replacing the planner entry
  const scope = "Orders with a confirmed scope";
  const models = {
    ...modelFixture,
    defaults: { ...modelFixture.defaults, selection: "ask" },
    skills: {
      ...modelFixture.skills,
      "deliver-task": {
        ...modelFixture.skills["deliver-task"],
        recommendations: { openai: { scope, planner: { tier: "standard" } } },
      },
    },
  };
  const command = { ...localContextFixture(), models };
  // when: the operator leaves ask unanswered, confirms the exact scope or chooses configured
  const unanswered = prepareLocalContext(command, sha256);
  const badScope = prepareLocalContext(
    { ...command, selection: "recommended", recommendationScope: "Other" },
    sha256,
  );
  const recommended = preview({
    models,
    selection: "recommended",
    recommendationScope: scope,
  });
  const configured = preview({ models, selection: "configured" });
  // then: no fallback runs silently and the recommended field replaces the role entry
  expect(unanswered).toMatchObject({
    kind: "rejected",
    reason: "selection-required",
    availableSelections: ["configured", "recommended"],
  });
  expect(badScope).toMatchObject({
    kind: "rejected",
    reason: "recommendation-unavailable",
  });
  expect(recommended.roles.planner.requested).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
  expect(recommended.roles.planner.settings.tierSource).toBe("recommendation");
  expect(configured.roles.planner.requested.model).toBe("gpt-6.2-sol");
});

it("requires explicit configured fallback when a required recommendation is unavailable", () => {
  // given: recommended policy without recommendations for this provider or procedure
  const models = {
    ...modelFixture,
    defaults: { ...modelFixture.defaults, selection: "recommended" },
  };
  const command = { ...localContextFixture(), models };
  // when: preflight runs with and without explicit fallback
  const unavailable = prepareLocalContext(command, sha256);
  const configured = preview({ models, selection: "configured" });
  // then: only the explicit operator selection permits the configured team
  expect(unavailable).toMatchObject({
    kind: "rejected",
    reason: "recommendation-unavailable",
    availableSelections: ["configured"],
  });
  expect(configured.modelSelection).toMatchObject({
    policy: "recommended",
    selected: "configured",
  });
});

it("uses provider defaults before global fields and omits a truly absent effort", () => {
  // given: worker settings supplied by the provider and a reviewer tier without any effort field
  const models = {
    ...modelFixture,
    defaults: { ...modelFixture.defaults, reviewer: "advanced" },
    provider_overrides: {
      ...modelFixture.provider_overrides,
      openai: { defaults: { worker: { tier: "lightweight", effort: "low" } } },
    },
  };
  // when: the team is projected
  const result = preview({ models });
  // then: provider defaults take precedence and missing effort remains absent
  expect(result.roles.planner.requested).toEqual({
    model: "gpt-6-luna",
    effort: "low",
  });
  expect(result.roles.planner.settings).toMatchObject({
    tierSource: "provider-default",
    effortSource: "provider-default",
  });
  expect(result.roles.planReviewer.requested).toEqual({ model: "gpt-6.2-sol" });
  expect(result.roles.planReviewer.settings.effortSource).toBe(
    "client-default",
  );
});

it("accepts six explicit settings without resolving a coordinator and still requires one for inherit", () => {
  // given: no configured coordinator and explicit pairs for the six workflow roles
  const { coordinator: _coordinatorDefault, ...defaults } =
    modelFixture.defaults;
  const { coordinator: _coordinatorRole, ...roles } =
    modelFixture.skills["deliver-task"].roles;
  const models = {
    ...modelFixture,
    defaults,
    skills: { ...modelFixture.skills, "deliver-task": { roles } },
  };
  const choice = { model: "override-model", effort: "low" } as const;
  const peers = {
    analyst: choice,
    planner: choice,
    planReviewer: choice,
    implementer: choice,
    codeReviewer: choice,
  };
  // when: the sixth role is first explicit and then depends on a missing coordinator via inherit
  const all = prepareLocalContext(
    {
      ...localContextFixture(),
      models,
      overrides: { ...peers, corrector: choice },
    },
    sha256,
  );
  const inheritModels = {
    ...models,
    defaults: {
      ...models.defaults,
      worker: { tier: "inherit", effort: "high" },
    },
  };
  const needsCoordinator = prepareLocalContext(
    { ...localContextFixture(), models: inheritModels, overrides: peers },
    sha256,
  );
  // then: only the role that needs a coordinator model blocks preflight
  expect(all).toMatchObject({
    kind: "prepared",
    preview: { roles: { corrector: { requested: choice } } },
  });
  expect(needsCoordinator).toEqual({
    kind: "rejected",
    reason: "invalid-settings",
  });
});
