import { historyLimits } from "../../../src/domain/review/history/bounds.js";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import {
  localContextWorkspace,
  personalMarker,
} from "../../fixtures/cli/local-context.js";

it("previews both strategies through the launcher from a foreign directory without effects", (context) => {
  // given: clean flat Java, an unrelated personal setting and an empty store
  const fixture = localContextWorkspace();
  context.onTestFinished(fixture.dispose);
  const before = fixture.state();
  // when: the operator compares original and team guidance in JSON and text
  const baseline = fixture.cli();
  const team = fixture.cli(["--context", "team"]);
  const text = fixture.cli(["--context", "team"], { json: false });
  // then: all six roles are predicted without claiming actual settings or changing state
  expect([baseline.code, team.code, text.code]).toEqual([0, 0, 0]);
  expect([baseline.stderr, team.stderr, text.stderr]).toEqual(["", "", ""]);
  expect(baseline.data).toMatchObject({
    mode: "baseline",
    selectionSource: "default",
    coverage: "original-workflow",
    projectHead: fixture.head,
  });
  expect(team.data).toMatchObject({
    mode: "team",
    selectionSource: "explicit",
    coverage: "project-and-package-guidance",
    projectHead: fixture.head,
  });
  for (const result of [baseline, team])
    expect(result.data).toMatchObject({
      templateVersion: 3,
      limits: { experiment: { historyPacketBytes: historyLimits.packet } },
    });
  expect(team.data.policyDigest).toBe(baseline.data.policyDigest);
  expect(team.data.variantDigest).not.toBe(baseline.data.variantDigest);
  expect(Object.keys(team.data.roles)).toEqual([
    "analyst",
    "planner",
    "planReviewer",
    "implementer",
    "codeReviewer",
    "corrector",
  ]);
  for (const role of Object.values(team.data.roles)) {
    expect(role).toMatchObject({
      requested: { model: "gpt-6.2-sol", effort: "high" },
      actualModel: null,
      actualEffort: null,
      maxTemplateBytes: expect.any(Number),
    });
  }
  expect(team.stdout).toContain("application-and-component-architecture");
  expect(team.stdout).toContain(
    "skills/define-task/references/plan-one-service.md",
  );
  expect(team.stdout).not.toContain(personalMarker);
  expect(team.stdout).not.toContain(fixture.task);
  expect(team.stdout).not.toContain(fixture.home);
  expect(text.stdout).toContain("team");
  expect(text.stdout).toContain("planner");
  expect(text.stdout).toContain(team.data.variantDigest);
  expect(fixture.state()).toEqual(before);
  expect(existsSync(fixture.store)).toBe(false);
});

it("honors a validated preference, explicit precedence and a stable variant pin", (context) => {
  // given: a private preferred team and no risk consent
  const fixture = localContextWorkspace();
  context.onTestFinished(fixture.dispose);
  const flags = [
    "--context-config",
    fixture.config('{"version":1,"context":"team"}'),
  ];
  // when: the operator overrides team, then pins the preferred result
  const preferred = fixture.cli(flags);
  const explicit = fixture.cli([...flags, "--context", "baseline"]);
  fixture.config(
    JSON.stringify({
      version: 1,
      context: "team",
      expectedDigest: preferred.data.variantDigest,
    }),
  );
  const pinned = fixture.cli(flags);
  // then: a valid pin reproduces the identified inputs and a new project HEAD invalidates it
  expect(preferred.data).toMatchObject({
    mode: "team",
    selectionSource: "preference",
  });
  expect(explicit.data).toMatchObject({
    mode: "baseline",
    selectionSource: "explicit",
  });
  expect(pinned.data.variantDigest).toBe(preferred.data.variantDigest);
  fixture.write("src/Orders.java", "class Orders { int changed; }\n");
  fixture.commit();
  const changed = fixture.cli(flags);
  expect(changed.code).toBe(1);
  expect(changed.stderr).toContain("variant-mismatch");
  expect(changed.stdout).toBe("");
});

it("previews role overrides and a reduced budget together without starting work", (context) => {
  // given: a role override and a budget below the three calls needed to start planning
  const fixture = localContextWorkspace();
  context.onTestFinished(fixture.dispose);
  const requested = { model: "fixture-model", effort: "medium" };
  const limits = {
    planRevisions: 0,
    codeCorrections: 1,
    maxCalls: 2,
    maxElapsedSeconds: 16,
  };
  const settings = fixture.config(
    JSON.stringify({ corrector: requested, limits }),
  );
  const before = fixture.state();
  // when: previewing the repository with both settings
  const result = fixture.cli(["--settings", settings]);
  // then: the baseline role projection and the budget refusal share the same inputs
  expect(result.code, result.stderr).toBe(0);
  expect(result.data).toMatchObject({
    mode: "baseline",
    selectionSource: "default",
    roles: {
      corrector: {
        requested,
        settings: { modelSource: "explicit", effortSource: "explicit" },
      },
    },
    limits: {
      experiment: {
        planRounds: 1,
        corrections: 1,
        maxCalls: 2,
        configuredMaxCalls: 2,
        maxElapsedSeconds: 16,
      },
    },
    budget: {
      limits,
      maximumCalls: 2,
      starts: 0,
      nextRole: null,
      reasons: ["call-limit"],
    },
  });
  expect(fixture.state()).toEqual(before);
  expect(existsSync(fixture.store)).toBe(false);
});

it("invalidates a variant pin when either the configured call cap or the deadline changes", (context) => {
  // given: a baseline context pinned with a cap above the effective ceiling and a deadline
  const fixture = localContextWorkspace();
  context.onTestFinished(fixture.dispose);
  const limits = { maxCalls: 22, maxElapsedSeconds: 60 };
  const writeSettings = (value: typeof limits) =>
    fixture.config(JSON.stringify({ limits: value }));
  const settings = writeSettings(limits);
  const flags = ["--settings", settings];
  const initial = fixture.cli(flags);
  expect(initial.code, initial.stderr).toBe(0);
  expect(initial.data.limits.experiment).toMatchObject({
    maxCalls: 14,
    configuredMaxCalls: 22,
    maxElapsedSeconds: 60,
  });
  const preferences = `${settings}.pin`;
  writeFileSync(
    preferences,
    JSON.stringify({
      version: 1,
      expectedDigest: initial.data.variantDigest,
    }),
    { mode: 0o600 },
  );
  const pinnedFlags = [...flags, "--context-config", preferences];
  expect(fixture.cli(pinnedFlags).data.variantDigest).toBe(
    initial.data.variantDigest,
  );
  for (const change of [{ maxCalls: 21 }, { maxElapsedSeconds: 61 }]) {
    // when: one configured limit changes while the computed maximum calls stay the same
    writeSettings({ ...limits, ...change });
    const result = fixture.cli(pinnedFlags);
    // then: the stale pin is refused
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("variant-mismatch");
    expect(result.stdout).toBe("");
  }
});

it.each([
  '{"maxCalls":1.00000000000000001}',
  '{"maxCalls":1,"max\\u0043alls":2}',
])(
  "refuses ambiguous or inexact limits %s before checkout preflight",
  (limits) => {
    // given: invalid settings and an unavailable checkout
    const fixture = localContextWorkspace();
    onTestFinished(fixture.dispose);
    const settings = fixture.config(`{"limits":${limits}}`);
    renameSync(fixture.repository, `${fixture.repository}-moved`);
    // when: requesting the repository preview
    const result = fixture.cli(["--settings", settings]);
    // then: report the settings error before attempting checkout validation
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Invalid local model settings");
    expect(result.stdout).toBe("");
    expect(existsSync(fixture.store)).toBe(false);
  },
);

it("previews the real nested Wallet checkout and reports the bounded integrity and release requirements", (context) => {
  // given: a fresh checkout of the maintained nested evaluation project
  const fixture = localContextWorkspace("wallet");
  context.onTestFinished(fixture.dispose);
  const before = fixture.state();
  // when: the launcher prepares team guidance
  const result = fixture.cli(["--context", "team"]);
  // then: the result reflects the fixture requirements and the future scopes
  expect(result.code, result.stderr).toBe(0);
  expect(result.data).toMatchObject({
    layout: "nested-java",
    release: {
      commitsAvailable: false,
      required: true,
      walletIntegrityRequirementAvailable: true,
      walletIntegrityVerified: null,
    },
  });
  expect(result.data.roles.codeReviewer.scope).toBe("candidate");
  expect(result.stdout).toContain("delivery-and-recovery");
  expect(fixture.state()).toEqual(before);
});

it("refuses preview consent and leaves execution with new flags gated", (context) => {
  // given: valid local inputs in an unattended terminal
  const fixture = localContextWorkspace();
  context.onTestFinished(fixture.dispose);
  const before = fixture.state();
  // when: cost consent is supplied in preview or execution omits required authority
  const conflict = fixture.cli(["--accept-credit-risk"]);
  const noConsent = fixture.cli(["--context", "team"], { preview: false });
  const noTerminal = fixture.cli(
    ["--context", "team", "--accept-credit-risk"],
    { preview: false },
  );
  // then: no protected effects occur
  expect(conflict.code).toBe(2);
  expect(conflict.stderr).toContain("preview");
  expect(noConsent.stderr).toContain("--accept-credit-risk");
  expect(noTerminal.stderr).toContain("terminal");
  expect([noConsent.code, noTerminal.code]).toEqual([1, 1]);
  expect(fixture.state()).toEqual(before);
});
