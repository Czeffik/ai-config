import { expect, it } from "vitest";
import {
  guidanceScope,
  phases,
  projectCondition,
  projectDirectives,
  selectSections,
} from "../../src/domain/project-guidance-map.js";

it("keeps each group of instructions in its assigned phases", () => {
  // given: one representative source per group, without subject restrictions
  const groups = {
    all: "rules/collaboration.md#rules-for-the-task",
    work: "rules/review-scope.md#review-scope-and-timing",
    plan: "skills/define-task/references/task-plan.md#task-card",
    planner: "skills/deliver-task/SKILL.md#plan-or-resume",
    author: "skills/implement-change/SKILL.md#validate-and-prepare-execution",
    revision: "rules/review.md#corrections-and-completion",
    review: "rules/review.md#independence-and-evidence",
  };
  // when: mapping the complete lifecycle before subjects are known
  const audiences = Object.fromEntries(
    (Object.keys(phases) as (keyof typeof phases)[]).map((phase) => {
      const selected = selectSections(phase, guidanceScope([]));
      const active = Object.entries(groups)
        .filter(([, source]) =>
          selected.some((s) => s.source === source && s.delivery),
        )
        .map(([group]) => group);
      return [phase, active];
    }),
  );
  // then: review and authorship remain separate and only common rules reach Git
  expect(audiences).toEqual({
    planning: ["all", "work", "plan", "planner", "revision"],
    detailing: ["all", "work", "plan", "planner"],
    "plan-review": ["all", "work", "plan", "review"],
    implementing: ["all", "work", "author"],
    correcting: ["all", "work", "author", "revision"],
    "code-review": ["all", "work", "review"],
    committing: ["all"],
  });
});

it("keeps plan authors, independent reviews and the Git owner distinct", () => {
  // given: a domain-only change with no adapter or maintained document
  const scope = guidanceScope(["domain"]);
  // when: mapping the same change to the six responsibilities
  const chosen = (phase: Parameters<typeof selectSections>[0]) =>
    selectSections(phase, scope)
      .filter((s) => s.delivery)
      .map((s) => s.source);
  // then: only the planner receives the planning procedure
  expect(chosen("planning")).toContain(
    "skills/deliver-task/SKILL.md#plan-or-resume",
  );
  expect(chosen("plan-review")).not.toContain(
    "skills/deliver-task/SKILL.md#plan-or-resume",
  );
  for (const phase of ["plan-review", "code-review"] as const) {
    expect(chosen(phase)).toContain(
      "rules/review.md#independence-and-evidence",
    );
    expect(chosen(phase).join(" ")).not.toContain("implement-one-assignment");
  }
  expect(chosen("implementing")).toContain(
    "rules/testing.md#domain-unit-tests",
  );
  expect(chosen("correcting")).toContain("rules/testing.md#domain-unit-tests");
  expect(chosen("implementing").join(" ")).not.toMatch(
    /testing-adapters|testing-setup|documentation.md/,
  );
  expect(chosen("committing")).toContain("rules/commits.md#atomic-commits");
  expect(chosen("committing").join(" ")).not.toMatch(
    /testing.md|architecture.md/,
  );
});

it("selects only the affected boundary checks and their shared setup", () => {
  // given: an interface change without a new infrastructure client
  const scope = guidanceScope(["entry-point", "documents"]);
  // when: reviewing the candidate
  const decisions = selectSections("code-review", scope);
  const selected = decisions.filter((s) => s.delivery).map((s) => s.source);
  // then: the conditional links follow their distinct obligations
  expect(selected).toContain(
    "rules/testing-adapters.md#interfaces-integration-tests",
  );
  expect(selected).toContain(
    "rules/testing-setup.md#integration-and-component-test-setup",
  );
  expect(selected).toContain(
    "rules/documentation.md#commands-examples-and-accuracy",
  );
  expect(selected.join(" ")).not.toMatch(
    /infrastructure-integration-tests|testing-flows|system-architecture/,
  );
  expect(decisions).toContainEqual(
    expect.objectContaining({
      source: "rules/testing-flows.md#component-complete-business-flows",
      reason: "outside scope: complete-flow",
    }),
  );
});

it("ignores examples and resolves each required link relative to its source", () => {
  // given: nested instructions with a conditional map, a plain reference and a fenced example
  const content =
    "Read [one](../one.md#rule) and [two](two.md).\n- Code → [tests](tests.md)\nSee [index](index.md).\n~~~\nRead [fake](bad.md)\n~~~";
  // when: decoding the applicable project directives
  const links = projectDirectives("src/AGENTS.md", content);
  // then: only actual requirements and conditional reads enter the map
  expect(links).toEqual([
    { source: "one.md#rule" },
    { source: "src/two.md" },
    { source: "src/tests.md", condition: "code" },
  ]);
});

it("includes application boundaries for a design without code", () => {
  // given: a design-only plan
  const scope = guidanceScope(["design"]);
  // when: the reviewer prepares to check responsibilities
  const selected = selectSections("plan-review", scope)
    .filter((s) => s.delivery)
    .map((s) => s.source);
  // then: the architecture applies and implementation tests stay outside scope
  expect(selected).toContain(
    "rules/architecture.md#application-and-component-architecture",
  );
  expect(selected).not.toContain("rules/testing.md#scenario-structure");
});

it("restricts mapped project reads by subject and phase", () => {
  // given: a service entry point without any deployed checks
  const scope = guidanceScope(["entry-point"]);
  // when: evaluating the collaboration and testing maps
  const condition = (label: string) =>
    projectCondition(label, "correcting", scope);
  // then: only relevant instructions are required
  expect(condition("entry points or external integrations")).toBe(true);
  expect(condition("complete business flows or deployed checks")).toBe(false);
  expect(condition("requirements")).toBe(false);
  expect(condition("review")).toBe(false);
  expect(condition("correcting")).toBe(true);
  expect(() => condition("unrecognized")).toThrow("unknown-condition");
});

it("leaves prohibited reads and optional references out of a mandatory list", () => {
  // given: two affirmative links followed by examples and prohibitions
  const text =
    "Read [first](one.md), [second](two.md), and see [background](three.md) if useful. Never read [old](old.md). Do not read [private](private.md). Read [third](mandatory.md), but do not read [private](private.md). You may also read [optional](optional.md). Never under any circumstances read [hidden](hidden.md).";
  // when: decoding mandatory links
  const required = projectDirectives("AGENTS.md", text);
  // then: only affirmative obligations survive
  expect(required).toEqual([
    { source: "one.md" },
    { source: "two.md" },
    { source: "mandatory.md" },
  ]);
});
