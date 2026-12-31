import { expect, it } from "vitest";
import { previewInputs } from "../fixtures/project-guidance.js";
import { exampleDraft as draft } from "../fixtures/project-task.js";
import {
  resolveGuidance,
  previewTask,
} from "../../src/domain/project-guidance.js";

it.each(["ask", "recommended"])(
  "keeps configured project defaults for %s selection",
  (selection) => {
    // given: local tasks have no recommendation scope or interactive team selector
    const { command, documents } = previewInputs();
    const file = documents.get("config/models.json")!;
    const config = JSON.parse(file.text);
    const initial = previewTask(command);
    config.defaults.selection = selection;
    documents.set(file.path, { ...file, text: JSON.stringify(config) });
    // when: previewing the same task with the standalone selection preference
    const result = previewTask(command);
    // then: project tasks keep the configured delivery assignments
    if (initial.kind !== "preview" || result.kind !== "preview")
      throw Error("Expected configured choices");
    expect(result.phases.map((p) => p.requested)).toEqual(
      initial.phases.map((p) => p.requested),
    );
  },
);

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
  expect(result.sources).toEqual(initial.sources);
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

it("reuses role slices when project guidance points back to the standalone coordinator", () => {
  // given: an ai-config project that explicitly links its own planning skill
  const { command, documents } = previewInputs();
  const skill = "skills/deliver-task/SKILL.md";
  const guide = { text: "Follow [planning](" + skill + ").", sections: [] };
  const project = {
    revision: command.project.revision,
    paths: ["AGENTS.md", skill],
    read: (path: string) =>
      path === "AGENTS.md" ? guide : documents.get(path),
  };
  // when: the same procedure is reachable as both project and distribution guidance
  const result = previewTask({ ...command, project });
  // then: reviewers and authors cannot inherit the planning coordinator's instructions
  if (result.kind !== "preview") throw Error(result.reason);
  expect(result.sources["project:" + skill]).toBeUndefined();
  expect(
    result.sources["distribution:" + skill + "#plan-or-resume"]!.text,
  ).toContain("Present requirements");
  expect(
    Object.values(result.sources)
      .map((s) => s.text)
      .join(" "),
  ).not.toContain("Act as planning coordinator");
  for (const phase of result.phases) {
    expect(phase.skipped).toContainEqual({
      source: "project:" + skill,
      reason: "same pinned procedure, scoped by role",
    });
    expect(
      phase.selected.some((s) => s.source.startsWith("distribution:" + skill)),
    ).toBe(phase.role === "planner");
  }
});

it.each([
  "skills/deliver-task/SKILL.md",
  "skills/implement-change/references/implement-one-assignment.md",
  "skills/example/references/maintainer.md",
  "tools/example/SKILL.md",
])(
  "blocks unresolved standalone procedure %s at the project revision",
  (procedure) => {
    // given: a required procedure has no matching content at the pinned launcher revision
    const { command } = previewInputs();
    const project = {
      revision: command.project.revision,
      paths: ["AGENTS.md", procedure],
      read: (path: string) => ({
        text:
          path === "AGENTS.md"
            ? "Read [procedure](" + procedure + ")."
            : "Start another coordinator.",
        sections: [],
      }),
    };
    // when: previewing that project
    const result = previewTask({ ...command, project });
    // then: unresolved procedures require scope resolution before any handoff
    expect(result).toEqual({
      kind: "rejected",
      reason: "unresolved-procedure",
      source: "project:" + procedure,
    });
  },
);

it("previews the complete planning template before and after scope discovery", () => {
  // given: no project instructions and a one-step example
  const { command } = previewInputs();
  // when: preview prepares both possible root submissions
  const out = previewTask(command);
  if (out.kind !== "preview") throw Error(out.reason);
  // then: role boundaries are identical, selected subject guidance differs
  const scoped = out.phases.find((item) => item.phase === "planning")!;
  expect(out.initialPlanning.template).toContain("single read-only role");
  expect(out.initialPlanning.templateDigest).toBe(scoped.templateDigest);
  expect(out.initialPlanning.deliveredDigest).not.toBe(scoped.deliveredDigest);
  expect(
    out.initialPlanning.selected.map((entry) => entry.source),
  ).not.toContain("distribution:rules/testing.md#testing");
  expect(scoped.instructionBytes).toBeGreaterThan(scoped.bytes);
});

it("charges the role template at the exact 64 KiB preview boundary", () => {
  // given: four small mandatory guides, with room in each file for padding
  const { command } = previewInputs();
  const names = ["a.md", "b.md", "c.md", "d.md"];
  function fixture(extra: number) {
    const files = new Map([
      [
        "AGENTS.md",
        names.map((name) => "- Planning → [rule](" + name + ")").join("\n"),
      ],
    ]);
    names.forEach((name, index) =>
      files.set(
        name,
        ".".repeat(1 + Math.floor(extra / 4) + Number(index < extra % 4)),
      ),
    );
    return {
      ...command,
      project: {
        ...command.project,
        paths: [...files.keys()],
        read(path: string) {
          const text = files.get(path);
          return text ? { text, sections: [] } : undefined;
        },
      },
    };
  }
  const baseline = previewTask(fixture(0));
  if (baseline.kind !== "preview") throw Error(baseline.reason);
  const limit = 64 * 1024;
  const room =
    limit -
    baseline.phases.find((p) => p.phase === "planning")!.instructionBytes;
  // when: a one-byte increase still fits the selected projection alone
  const atLimit = previewTask(fixture(room));
  const over = fixture(room + 1);
  const selected = resolveGuidance({
    ...over,
    phase: "planning",
    scope: [{ files: draft.steps[0]!.files, subjects: ["code"] }],
  });
  // then: only the complete rendered instructions exceed the cap
  expect(selected.kind).toBe("resolved");
  expect(atLimit.kind).toBe("preview");
  expect(previewTask(over)).toMatchObject({
    kind: "rejected",
    reason: "instruction-limit",
    source: "planning",
  });
});

it("previews the single step's final reviewer and inherits detail settings", () => {
  // given: the review and planning activities have independent overrides
  const { command } = previewInputs();
  const planner = { model: "parent", effort: "medium" } as const;
  const finalReviewer = { model: "final", effort: "high" } as const;
  // when: previewing one final step and its optional detailing prompt
  const preview = previewTask({
    ...command,
    overrides: { planner, finalReviewer },
  });
  if (preview.kind !== "preview") throw Error(preview.reason);
  // then: the projected requests agree with the activities that can be dispatched
  expect(preview.detail.requested).toMatchObject(planner);
  expect(
    preview.phases.find((p) => p.phase === "code-review")!.requested,
  ).toMatchObject(finalReviewer);
});
