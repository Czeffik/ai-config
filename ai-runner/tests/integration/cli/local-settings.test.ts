import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { localSettings } from "../../../src/infrastructure/config/local-settings.js";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";

it("keeps local model choices independent and rejects unknown roles", () => {
  // given: an explicit correction-only selection
  const fixture = cliWorkspace();
  try {
    const path = join(fixture.repository, "settings.json");
    const corrector = { model: "custom-model", effort: "medium" };
    writeFileSync(path, JSON.stringify({ corrector }));
    // when: resolving with shared team settings
    const team = localSettings(path);
    // then: don't substitute for other roles
    expect(team.corrector).toEqual(corrector);
    expect(team.implementer).toEqual(localSettings().implementer);
    expect(Object.keys(team)).toHaveLength(6);
    // when: a role is misspelled
    writeFileSync(path, JSON.stringify({ correctr: corrector }));
    // then: refuse to default silently
    expect(() => localSettings(path)).toThrow("Invalid local model settings");
  } finally {
    fixture.dispose();
  }
});
