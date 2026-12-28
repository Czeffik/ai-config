import {
  chmodSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { prepareLocalExperimentContext } from "../../../src/infrastructure/config/local-context.js";
import {
  localContextWorkspace,
  personalMarker,
} from "../../fixtures/cli/local-context.js";

it("selects nested override guidance and follows only in-scope Markdown sections", () => {
  // given: a chosen override, an ignored original, and scoped rules with a nested link
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  fixture.write(
    "AGENTS.md",
    "# Project guidance\n\nRead [general rule](rules/general.md#general).\n",
  );
  fixture.write(
    "src/AGENTS.override.md",
    "# Scoped guidance\n\nFollow [implementation rule](../rules/implementation.md#implemented).\nRequires: runner-java-check\n",
  );
  fixture.write("src/AGENTS.md", `Requires: shell\n${"a".repeat(16 * 1024)}\n`);
  fixture.write("other/AGENTS.md", "Requires: shell\n");
  fixture.write(
    "rules/general.md",
    "# General\n\nUse immutable values.\n\n- Complete-flow → [absent](absent.md)\n\n```text\nRequires: shell\n```\n\n# Ignore me\nRequires: shell\n",
  );
  fixture.write(
    "rules/implementation.md",
    "# Implemented\n\nRead [detail](./nested/details.md#detail).\n",
  );
  fixture.write(
    "rules/nested/details.md",
    "# Detail\n\nKeep assertions intact.\n",
  );
  fixture.commit();
  const before = fixture.state();
  // when: previewing and preparing a request from the same production snapshot builder
  const result = fixture.cli(["--context", "team"]);
  const probe = fixture.request(`sha256:${"a".repeat(64)}`);
  // then: only chosen, applicable guidance influences the snapshot
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.roles.planner.requirements).toContainEqual({
    capability: "runner-java-check",
    owner: "runner",
  });
  expect(
    result.data.roles.planner.sources.filter(
      (source: { root: string }) => source.root === "project",
    ),
  ).toHaveLength(5);
  expect(result.data.roles.planner.skipped).toContainEqual({
    root: "project",
    sourceId: expect.stringMatching(/^source:sha256:[a-f0-9]{64}$/u),
    sectionId: null,
    reason: "overridden",
  });
  expect(result.stdout).not.toContain("rules/nested/details.md");
  expect(probe.code, probe.stderr).toBe(0);
  expect(probe.data.kind).toBe("ready");
  const serialized = probe.stdout;
  expect(serialized).toContain("Keep assertions intact.");
  expect(serialized).not.toContain("Ignore me");
  expect(serialized).not.toContain(personalMarker);
  expect(fixture.state()).toEqual(before);
});

it("ends the selected Markdown section at an indented ATX heading", () => {
  // given: a link to one section and a sibling with an out-of-scope requirement
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  fixture.write("AGENTS.md", "Read [rule](rules/a.md#active).\n");
  fixture.write(
    "rules/a.md",
    "# Active\nKeep the state immutable.\n  ## End\nUNSELECTED_GUIDANCE\nRead [unused](unused.md).\n",
  );
  fixture.commit();
  // when: previewing and preparing the planner request in a private process
  const preview = fixture.cli(["--context", "team"]);
  const request = fixture.request(`sha256:${"a".repeat(64)}`);
  // then: the inactive section needs no source and contributes no bytes to the request
  expect(preview.code, preview.stderr).toBe(0);
  expect(request.code, request.stderr).toBe(0);
  expect(request.data.request.prompt).toContain("Keep the state immutable.");
  expect(request.data.request.prompt).not.toContain("UNSELECTED_GUIDANCE");
  expect(request.data.request.prompt).not.toContain("unused.md");
});

it("selects underscored ATX headings and decodes CRLF list capabilities", () => {
  // given: an underscored heading with an optional closing sequence and CRLF
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  fixture.write("AGENTS.md", "1. Read [rule](rules/a.md#foo_bar).\r\n");
  fixture.write(
    "rules/a.md",
    "   # Foo_Bar ###\r\n- Requires: runner-java-check\r\n   ##\tEnd\r\nRequires: shell\r\n",
  );
  fixture.commit();
  // when: selecting the heading by its canonical fragment
  const preview = fixture.cli(["--context", "team"]);
  // then: the allowed runner capability belongs to that section only
  expect(preview.code, preview.stderr).toBe(0);
  expect(preview.data.roles.planner.requirements).toEqual([
    { capability: "runner-java-check", owner: "runner" },
  ]);
});

it("refuses an ambiguous Setext section boundary before following links", () => {
  // given: a linked section followed by a heading in unsupported Setext syntax
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  fixture.write("AGENTS.md", "Read [rule](rules/a.md#active).\n");
  fixture.write(
    "rules/a.md",
    "# Active\nKeep the state immutable.\n\nUnselected\n---\nRead [unused](unused.md).\n",
  );
  fixture.commit();
  // when: previewing team
  const preview = fixture.cli(["--context", "team"]);
  // then: the format is refused before discovery in the ambiguous section
  expect(preview.code).toBe(1);
  expect(preview.stderr).toContain("invalid-source");
});

it.each([
  ["escape", "Read [outside](../private.md).", "invalid-source"],
  ["missing rule", "Read [missing](rules/missing.md).", "missing-source"],
  ["encoded alias", "Read [encoded](rules/%61bc.md).", "invalid-source"],
  ["undeclared tool", "Requires: shell", "unsupported-capability"],
  ["bullet tool requirement", "- Requires: shell", "unsupported-capability"],
  [
    "ordered-list tool requirement",
    "1. Requires: shell",
    "unsupported-capability",
  ],
  ["lone carriage return", "Title\rRequires: shell\r", "invalid-source"],
  ["incomplete directive", "Must read [reference]", "unsupported-directive"],
  ["recognizable secret", `Token sk-${"a1".repeat(18)}.`, "unsafe-source"],
])("refuses %s without disclosure or effects", (_case, guidance, reason) => {
  // given: a committed guidance document with one unsafe or missing input
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  fixture.write("AGENTS.md", `${guidance}\n`);
  fixture.commit();
  const before = fixture.state();
  // when: preparing team guidance
  const result = fixture.cli(["--context", "team"]);
  // then: refuse without returning the rejected text or touching project or home
  expect(result.code).toBe(1);
  expect(result.stderr).toContain(reason);
  expect(result.stderr).not.toContain(guidance);
  expect(result.stdout).toBe("");
  expect(fixture.state()).toEqual(before);
});

it("refuses a tracked guidance symlink and a HEAD change after preparation", () => {
  // given: a prepared project and symlink created in a later revision
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  const { verifyHead } = prepareLocalExperimentContext({
    repo: fixture.repository,
    task: fixture.task,
    explicit: "team",
    image: `sha256:${"a".repeat(64)}`,
    settings: undefined,
    contextConfig: undefined,
  });
  symlinkSync(
    fixture.config("project-private-fixture"),
    join(fixture.repository, "AGENTS.md"),
  );
  fixture.commit();
  // when: checking the old snapshot and previewing the new HEAD
  const result = fixture.cli(["--context", "team"]);
  // then: neither the old snapshot nor the new symlink permits a preview
  expect(verifyHead).toThrow("stale-project");
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("regular files");
  expect(result.stderr).not.toContain("project-private-fixture");
});

it("loads guidance from the launcher worktree and refuses a changed package map", () => {
  // given: an independent distribution worktree with its own immutable build
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  const distribution = fixture.copyDistribution();
  const source = join(
    distribution,
    "skills/define-task/references/plan-one-service.md",
  );
  // when: previewing before and after modifying only the copy's required procedure
  const initial = fixture.cli(["--context", "team"], { distribution });
  writeFileSync(
    source,
    `${readFileSync(source, "utf8")}\nNew procedure version.\n`,
  );
  const changed = fixture.cli(["--context", "team"], { distribution });
  // then: the approved source projects into the planner and changed bytes invalidate the map
  expect(initial.code, initial.stderr).toBe(0);
  expect(initial.data.roles.planner.sources).toContainEqual({
    root: "distribution",
    path: "skills/define-task/references/plan-one-service.md",
    section: "draft-one-service-refinement",
    reason: "role-guidance",
  });
  expect(changed.code).toBe(1);
  expect(changed.stderr).toContain("unsupported-source-map");
});

it("distinguishes missing and aliased distribution guidance and skips it in baseline", () => {
  // given: a required procedure moved out of the copy's allowlisted inventory
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  const distribution = fixture.copyDistribution();
  const source = join(
    distribution,
    "skills/define-task/references/plan-one-service.md",
  );
  renameSync(source, `${source}.saved`);
  // when: previewing with the missing file, then a link to the original, then baseline
  const missing = fixture.cli(["--context", "team"], { distribution });
  symlinkSync(`${source}.saved`, source);
  const linked = fixture.cli(["--context", "team"], { distribution });
  const baseline = fixture.cli([], { distribution });
  // then: team explains each refusal safely and baseline reads its own allowed config only
  expect([missing.code, linked.code]).toEqual([1, 1]);
  expect(missing.stderr).toContain(
    "(missing-source) for skills/define-task/references/plan-one-service.md",
  );
  expect(linked.stderr).toContain(
    "(invalid-source) for skills/define-task/references/plan-one-service.md",
  );
  expect(missing.stderr).not.toContain(distribution);
  expect(linked.stderr).not.toContain(distribution);
  expect(baseline.code, baseline.stderr).toBe(0);
  expect(baseline.data.distributionSources).toEqual([]);
});

it("refuses an executable field outside the supported role format", () => {
  // given: a role TOML copy with an extra field
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  const distribution = fixture.copyDistribution();
  const source = join(distribution, "clients/codex/agents/planner.toml");
  writeFileSync(
    source,
    `tools = ["fixture-forbidden-tool"]\n${readFileSync(source, "utf8")}`,
  );
  // when: previewing team
  const result = fixture.cli(["--context", "team"], { distribution });
  // then: report the allowlisted source and reject the field without printing the input
  expect(result.code).toBe(1);
  expect(result.stderr).toContain(
    "(unsupported-source-format) for clients/codex/agents/planner.toml",
  );
  expect(result.stderr).not.toContain("fixture-forbidden-tool");
});

it.each([
  [
    "unknown fields",
    '{"version":1,"context":"team","provider":"SYNTHETIC_IGNORED_PROVIDER"}',
  ],
  [
    "duplicate keys",
    '{"version":1,"context":"team","\\u0063ontext":"baseline"}',
  ],
  ["unrecognized version", '{"version":2,"context":"team"}'],
  ["oversized payload", `${" ".repeat(4 * 1024)}{"version":1}`],
  ["unconfirmed recommendation", '{"version":1,"selection":"recommended"}'],
])(
  "refuses operator config with %s even with explicit context",
  (_case, content) => {
    // given: an explicitly named invalid config
    const fixture = localContextWorkspace();
    onTestFinished(fixture.dispose);
    const path = fixture.config(content);
    // when: selecting a valid explicit mode that would otherwise win
    const result = fixture.cli([
      "--context-config",
      path,
      "--context",
      "baseline",
    ]);
    // then: reject with a bounded diagnostic
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Invalid context config");
    expect(result.stderr).not.toContain("SYNTHETIC_IGNORED_PROVIDER");
    expect(result.stdout).toBe("");
  },
);

it("requires a private owner-only config outside the checkout with no aliases", () => {
  // given: the same valid preference at public, linked and in-project paths
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  const content = '{"version":1,"context":"team"}';
  const config = fixture.config(content);
  const link = join(fixture.root, "linked.json");
  symlinkSync(config, link);
  chmodSync(config, 0o644);
  fixture.write("config.json", content);
  fixture.commit();
  const paths = [config, link, join(fixture.repository, "config.json")];
  // when: previewing with each path
  const results = paths.map((path) => fixture.cli(["--context-config", path]));
  // then: each is refused before use
  for (const result of results) {
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("private version 1 JSON file outside");
  }
});

it("preserves explicit role provenance and rejects duplicate settings keys", () => {
  // given: one role has a valid explicit selection equal to its default
  const fixture = localContextWorkspace();
  onTestFinished(fixture.dispose);
  const choice = '{"model":"gpt-6.2-sol","effort":"high"}';
  const path = fixture.config(`{"codeReviewer":${choice}}`);
  const flags = ["--settings", path];
  // when: reading once with the explicit role and again after duplicating it
  const one = fixture.cli(flags);
  fixture.config(`{"codeReviewer":${choice},"codeReviewer":${choice}}`);
  const duplicate = fixture.cli(flags);
  // then: field origins are preserved and ambiguity is refused
  expect(one.code, one.stderr).toBe(0);
  expect(one.data.roles.codeReviewer.settings).toMatchObject({
    modelSource: "explicit",
    effortSource: "explicit",
  });
  expect(one.data.roles.planReviewer.settings.modelSource).toBe(
    "provider-tier",
  );
  expect(duplicate.code).toBe(1);
  expect(duplicate.stderr).toContain("Invalid local model settings");
});
