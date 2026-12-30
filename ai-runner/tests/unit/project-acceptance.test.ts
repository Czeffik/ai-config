import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ordersAcceptance } from "../fixtures/project-acceptance.js";

function read(relativePath: string) {
  return readFileSync(
    new URL("../../../" + relativePath, import.meta.url),
    "utf8",
  );
}

function canonicalSection(source: string) {
  const [path, anchor] = source.replace(/^distribution:/, "").split("#");
  const markdown = read(path!);
  const headings = [...markdown.matchAll(/^(#{1,6}) (.+)$/gm)];
  const index = headings.findIndex(
    (heading) =>
      heading[2]!
        .toLowerCase()
        .replace(/[^\w -]/g, "")
        .replaceAll(" ", "-") === anchor,
  );
  if (index < 0) throw Error(`Missing canonical heading ${source}`);
  const start = headings[index]!;
  const end = headings
    .slice(index + 1)
    .find((heading) => heading[1]!.length <= start[1]!.length);
  return markdown.slice(start.index, end?.index);
}

it("freezes the separate preview input, found and absent cases, and correction evidence", () => {
  // given: the recorded Orders input from the acceptance brief
  const { subjects, plan, correction, scenarios } = ordersAcceptance;
  // when: reading the independently maintained example
  const example = JSON.parse(read("ai-runner/examples/orders.json"));
  // then: paths, scope and both observable outcomes remain matched
  expect(example).toEqual({ subjects, plan, correction });
  expect(scenarios.found.stored).toContain(scenarios.found.lookup);
  expect(scenarios.found.expected).toBe(scenarios.found.lookup);
  expect(scenarios.absent.stored).not.toContain(scenarios.absent.lookup);
  expect(scenarios.absent.expected).toBeNull();
});

it("pins literal canonical guidance and default settings for each phase", () => {
  // given: phase expectations authored without invoking the selector
  const { initialPlanning, paths, subjects, phases } = ordersAcceptance;
  const settings = JSON.parse(read("config/models.json"));
  const roles = settings.skills["deliver-task"].roles;
  expect(roles).toMatchObject({
    planner: "worker",
    implementer: "worker",
    reviewer: "reviewer",
  });
  const expectedChoice = (group: "worker" | "reviewer") => ({
    model: settings.providers.openai[settings.defaults[group].tier],
    effort: settings.efforts.openai.codex[settings.defaults[group].effort],
  });
  // when: comparing with the original guidance sections and selected settings
  for (const [phase, expected] of Object.entries({
    initialPlanning,
    ...phases,
  })) {
    // then: every fragment occurs at its declared canonical heading
    const selected = expected.sources.map((entry) => entry.source);
    expect(new Set(selected).size, phase).toBe(selected.length);
    for (const { source, fragment } of expected.sources)
      expect(canonicalSection(source), `${phase}: ${source}`).toContain(
        fragment,
      );
    for (const source of expected.exclusions)
      expect(selected, phase).not.toContain(source);
    // and: the same inputs are bound to each scoped phase, with no model for Git
    expect(expected.paths, phase).toEqual(
      phase === "initialPlanning" ? [] : paths,
    );
    expect(expected.subjects, phase).toEqual(
      phase === "initialPlanning" ? [] : subjects,
    );
    const group = phase.endsWith("review") ? "reviewer" : "worker";
    expect(expected.choice, phase).toEqual(
      phase === "committing" ? null : expectedChoice(group),
    );
  }
});
