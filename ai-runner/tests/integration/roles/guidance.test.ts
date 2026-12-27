import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { assembleRoleGuidance } from "../../../src/infrastructure/config/composition-role-context.js";
import { repository } from "../../fixtures/git/repository.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});

function guidanceRepository() {
  const fixture = repository();
  roots.push(fixture.root);
  const write = (path: string, content: string) => {
    const file = join(fixture.repository, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const commit = () => {
    fixture.git("add", ".");
    fixture.git("commit", "-m", "Test committed role guidance");
    return fixture.git("rev-parse", "HEAD");
  };
  return { ...fixture, write, commit };
}

it("selects committed root, applicable nested guidance and linked project rules", () => {
  // given: a pinned repository and an owner-approved scope for future source files
  const { session, write, commit } = guidanceRepository();
  write(
    "AGENTS.md",
    "ROOT-GUIDANCE\n[rule](rules/refunds.md#formula)\n[env](src/.env)\n[editor](.codex/config.toml)\n[other guide](rules/unrelated/AGENTS.md)\n",
  );
  write("src/AGENTS.md", "SOURCE-GUIDANCE\n[rule](../rules/refunds.md)\n");
  write("src/policy/AGENTS.md", "NESTED-GUIDANCE\n");
  write("src/other/AGENTS.md", "UNRELATED-NESTED\n");
  write("src-extra/AGENTS.md", "SIBLING-GUIDANCE\n");
  write("rules/refunds.md", "REFUND-RULE\n[secret](../src/.env)\n");
  write("rules/unrelated.md", "UNREFERENCED-RULE\n");
  write("rules/unrelated/AGENTS.md", "UNRELATED-LINKED-GUIDE\n");
  write("src/.env", "UNRELATED-SECRET\n");
  write(".codex/config.toml", "UNRELATED-CONFIG\n");
  const approvedHead = commit();
  write("AGENTS.md", "LATER-COMMIT\n");
  commit();
  write("src/policy/AGENTS.md", "UNCOMMITTED-GUIDANCE\n");
  // when: the role packet obtains its rules at the pinned approved commit
  const rules = assembleRoleGuidance(
    session(),
    approvedHead,
    ["src/pol*/new.ts"],
    "Perform the approved turn.",
  );
  // then: only verified instruction sources supplement the role without a changed grant
  expect(rules).toContain(approvedHead);
  for (const text of [
    "ROOT-GUIDANCE",
    "SOURCE-GUIDANCE",
    "NESTED-GUIDANCE",
    "REFUND-RULE",
  ])
    expect(rules).toContain(text);
  expect(rules.match(/REFUND-RULE/g)).toHaveLength(1);
  expect(rules).not.toMatch(
    /UNRELATED-|SIBLING-GUIDANCE|UNREFERENCED-RULE|LATER-COMMIT|UNCOMMITTED-GUIDANCE/,
  );
});

it("follows required rule links from the approved reading map through shared rules and cycles", () => {
  // given: an approved reading map delegates to rules with their own requirements
  const { session, write, commit } = guidanceRepository();
  write("AGENTS.md", "Read [collaboration](rules/collaboration.md).\n");
  write("src/AGENTS.md", "Read [Setup](../rules/quality/setup.md#checks).\n");
  write("other/AGENTS.md", "Read [sibling](../rules/sibling.md).\n");
  write(
    "rules/collaboration.md",
    "- Code (including scripts) → [Testing](./testing.md) for affected checks\n",
  );
  write(
    "rules/testing.md",
    [
      "# TESTING-RULE",
      "- Entry points or external integrations → [Adapter integration tests](quality/adapters.md)",
      "See [background](background.md) for examples.",
      "```markdown",
      "- Example → [uncommitted example](example.md)",
      "```",
    ].join("\n"),
  );
  write(
    "rules/quality/adapters.md",
    "# ADAPTER-RULE\nApply [shared testing rules](../testing.md) and [test setup](./setup.md).\nRead [collaboration](../collaboration.md), [secret](../../src/.env), and [other guide](../other/AGENTS.md).\n",
  );
  write("rules/quality/setup.md", "# SETUP-RULE\n");
  write("rules/background.md", "UNRELATED-REFERENCE\n");
  write("rules/sibling.md", "UNRELATED-SIBLING\n");
  write("rules/other/AGENTS.md", "UNRELATED-GUIDE\n");
  write("src/.env", "UNRELATED-SECRET\n");
  const approvedHead = commit();
  write("rules/quality/setup.md", "LATER-COMMIT\n");
  commit();
  write("rules/quality/adapters.md", "UNCOMMITTED-GUIDANCE\n");

  // when: a source assignment obtains its scoped rules at the pinned commit
  const guidance = assembleRoleGuidance(
    session(),
    approvedHead,
    ["src/**"],
    "Perform the approved turn.",
  );

  // then: each required rule appears once and unrelated content stays outside
  for (const marker of ["TESTING-RULE", "ADAPTER-RULE", "SETUP-RULE"])
    expect(guidance.split(marker)).toHaveLength(2);
  expect(guidance.match(/^## rules\/collaboration\.md$/gmu)).toHaveLength(1);
  expect(guidance).not.toMatch(/UNRELATED-|LATER-COMMIT|UNCOMMITTED-GUIDANCE/);
});

it("refuses required linked rules missing from the approved tree", () => {
  // given: a required rule exists only in the mutable checkout
  const { session, write, commit } = guidanceRepository();
  write("AGENTS.md", "Read [collaboration](rules/collaboration.md).\n");
  write("rules/collaboration.md", "- Code → [Testing](testing.md)\n");
  const approvedHead = commit();
  write("rules/testing.md", "Unapproved testing instructions.\n");

  // when and then: the approved guidance cannot be assembled
  expect(() =>
    assembleRoleGuidance(session(), approvedHead, ["src/**"], "Review."),
  ).toThrow("Linked project guidance is unavailable at the approved HEAD");
});

it.each([
  ["file count", 31, 0, "Role guidance exceeds its file limit"],
  ["file bytes", 1, 16_384, "Role guidance exceeds its byte limit"],
  ["total bytes", 4, 16_370, "Role guidance exceeds its byte limit"],
] as const)(
  "enforces the %s limit on required linked rules",
  (_, files, padding, error) => {
    // given: required linked rule files exceed one of the guidance budgets
    const { session, write, commit } = guidanceRepository();
    write("AGENTS.md", "Read [collaboration](rules/collaboration.md).\n");
    write(
      "rules/collaboration.md",
      Array.from(
        { length: files },
        (_, index) => `- Code → [Rule](rule-${index}.md)`,
      ).join("\n"),
    );
    for (let index = 0; index < files; index++)
      write(`rules/rule-${index}.md`, `Rule ${index}\n${"x".repeat(padding)}`);
    const approvedHead = commit();

    // when and then: exceeding that budget blocks assembly
    expect(() =>
      assembleRoleGuidance(session(), approvedHead, ["src/**"], "Review."),
    ).toThrow(error);
  },
);

it("excludes oversized unrelated files and refuses guidance over its byte budget", () => {
  // given: a large unrelated file and ordinary root guidance
  const { session, write, commit } = guidanceRepository();
  write("AGENTS.md", "ROOT-GUIDANCE\n");
  write("src/private.txt", "x".repeat(80_000));
  const small = commit();
  write("AGENTS.md", "x".repeat(80_000));
  const oversized = commit();
  // when and then: the approved source is read only within its independent limit
  expect(
    assembleRoleGuidance(session(), small, ["src/**"], "Review."),
  ).toContain("ROOT-GUIDANCE");
  expect(() =>
    assembleRoleGuidance(session(), oversized, ["src/**"], "Review."),
  ).toThrow("Role guidance exceeds its byte limit");
});

it("does not follow a guidance symlink outside the approved tree", () => {
  // given: a committed AGENTS symlink to a file outside the repository
  const fixture = guidanceRepository();
  const outside = join(fixture.root, "outside.md");
  writeFileSync(outside, "UNRELATED-OUTSIDE-CONTENT");
  symlinkSync(outside, join(fixture.repository, "AGENTS.md"));
  const head = fixture.commit();
  // when and then: the approved tree is rejected before that file can be read
  expect(() =>
    assembleRoleGuidance(fixture.session(), head, ["src/**"], "Review."),
  ).toThrow("unsupported Git file mode");
});

it("rejects a required linked rule committed as a symlink", () => {
  // given: an approved reading map links to a symlink outside the repository
  const fixture = guidanceRepository();
  const outside = join(fixture.root, "outside.md");
  writeFileSync(outside, "UNRELATED-OUTSIDE-CONTENT");
  fixture.write("AGENTS.md", "Read [collaboration](rules/collaboration.md).\n");
  fixture.write("rules/collaboration.md", "- Code → [Testing](testing.md)\n");
  symlinkSync(outside, join(fixture.repository, "rules/testing.md"));
  const approvedHead = fixture.commit();

  // when and then: the approved tree is rejected before that file can be read
  expect(() =>
    assembleRoleGuidance(
      fixture.session(),
      approvedHead,
      ["src/**"],
      "Review.",
    ),
  ).toThrow("unsupported Git file mode");
});
