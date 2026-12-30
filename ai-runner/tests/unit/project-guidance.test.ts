import { expect, it } from "vitest";
import { previewInputs } from "../fixtures/project-guidance.js";
import { draft } from "../fixtures/project-task.js";
import { previewTask } from "../../src/domain/project-guidance.js";

it.each([
  { subjects: ["unknown"] },
  { plan: { ...draft, questions: ["Unresolved"] } },
  { plan: { ...draft, steps: [] } },
  { profiles: { planner: { sandbox: "workspace-write" } } },
  { trust: true },
])("rejects an invalid preview before reading guidance (%j)", (change) => {
  // given: a port which must never be reached
  const read = (): never => {
    throw Error("unexpected read");
  };
  // when: an invalid scope or attempted policy override arrives
  const outcome = previewTask({
    input: { plan: draft, subjects: ["code"], correction: "fix", ...change },
    distribution: { revision: "a".repeat(40), read },
    project: { revision: "b".repeat(40), read, paths: [] },
    overrides: {},
    digest: read,
  });
  // then: this request cannot be prepared
  expect(outcome).toEqual({ kind: "rejected", reason: "invalid-preview" });
});

it("freezes canonical selections independently of execution preferences", () => {
  // given: an approved base and a role-specific model override
  const { command } = previewInputs();
  const initial = previewTask(command);
  // when: requesting a profile and changing only correction settings
  const result = previewTask({
    ...command,
    input: { ...command.input, profiles: { implementer: "development" } },
    overrides: { corrector: { model: "alternate", effort: "medium" } },
  });
  // then: changing preferences preserves the instructions and runner policy
  if (initial.kind !== "preview" || result.kind !== "preview")
    throw Error("Expected both previews");
  expect(result.phases.map((p) => p.digest)).toEqual(
    initial.phases.map((p) => p.digest),
  );
  expect(result.policy).toEqual(initial.policy);
  expect(
    result.phases.find((p) => p.role === "corrector")!.requested,
  ).toMatchObject({ model: "alternate", effort: "medium", profile: null });
  expect(
    result.phases.find((p) => p.role === "implementer")!.requested,
  ).toMatchObject({ profile: "development" });
  expect(Object.isFrozen(result.phases[0]!.selected)).toBe(true);
});

it.each([
  "rules/commits.md",
  "rules/testing.md",
  "skills/implement-change/SKILL.md",
])("blocks the whole preview if %s is missing", (path) => {
  // given: one missing mandatory source, even one used only at the end
  const { command, documents } = previewInputs();
  documents.delete(path);
  // when: preparing all phases
  const result = previewTask(command);
  // then: the operator can locate the unavailable obligation
  expect(result).toMatchObject({
    kind: "rejected",
    reason: "missing-source",
    source: expect.stringContaining(path),
  });
  expect(result).not.toHaveProperty("phases");
});

it("refuses an ambiguous standalone excerpt instead of guessing its meaning", () => {
  // given: an edited assignment now has two matching instructions
  const { command, documents } = previewInputs();
  const path = "skills/implement-change/references/implement-one-assignment.md";
  const file = documents.get(path)!;
  const text = file.text + "Never weaken a scenario to make it pass.";
  documents.set(path, {
    path,
    text,
    sections: [{ id: "implement-one-assignment", text }],
  });
  // when: preparing author guidance
  const result = previewTask(command);
  // then: a changed section needs an explicit mapping
  expect(result).toMatchObject({ kind: "rejected", reason: "missing-excerpt" });
});

it.each([
  ["source-limit", 33, 1],
  ["instruction-limit", 5, 15 * 1024],
] as const)(
  "refuses %s across individually bounded references",
  (reason, count, size) => {
    // given: small mandatory links that jointly exceed an independent limit
    const { command } = previewInputs();
    const links = Array.from(
      { length: count },
      (_, i) => "Read [policy](" + i + ".md).",
    );
    const rule = "Keep all checks.\n";
    const body = rule.repeat(Math.ceil(size / rule.length)).slice(0, size);
    const project = {
      revision: command.project.revision,
      paths: ["AGENTS.md"],
      read: (path: string) => ({
        text: path === "AGENTS.md" ? links.join("\n") : body,
        sections: [],
      }),
    };
    // when: the first phase would have to omit instructions to fit
    const result = previewTask({ ...command, project });
    // then: a rejection replaces the entire preview
    expect(result).toMatchObject({ kind: "rejected", reason });
    expect(result).not.toHaveProperty("phases");
  },
);
