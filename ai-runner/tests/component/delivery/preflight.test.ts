import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";

beforeAll(buildCli, 25_000);

it("uses the same preflight denial for manual and automatic starts with no trusted runtime", () => {
  // given: an approved plan and a clean disposable Git repository
  const fixture = cliWorkspace();
  try {
    const ref = approve(fixture, "task", fixture.draft());
    const baseline = fixture.cli(["status", "task"]).data;
    const refs = fixture.git("show-ref");
    const authorized = ["--ref", ref, "--authorize"];
    // when: the owner attempts both foreground and manual live operation
    for (const command of [
      ["execute", "task", "--live"],
      ["execute", "task", "--resume", "--live"],
      ["assign", "task", "--live"],
      ["check", "task", "--live"],
      ["review", "task", "--live"],
    ]) {
      const result = fixture.cli([...command, ...authorized]);
      // then: missing trusted runtime fails closed before touching Git or starting a model
      expect(result.stderr, command.join(" ")).toContain("[preflight]");
      expect(result.code).toBe(1);
      expect(fixture.cli(["resume", "task"]).data).toEqual(baseline);
      expect(fixture.git("show-ref")).toBe(refs);
    }
  } finally {
    fixture.dispose();
  }
}, 30_000);

it("refuses an executable runtime located inside the model's Git workspace before importing it", () => {
  // given: an approved plan and a runtime candidate planted in its repository
  const fixture = cliWorkspace();
  try {
    const ref = approve(fixture, "task", fixture.draft());
    const file = join(fixture.repository, "planted.mjs");
    const sentinel = join(fixture.root, "evaluated");
    writeFileSync(
      file,
      `import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(sentinel)},"imported");\n`,
    );
    const setup = join(fixture.root, "setup.mjs");
    writeFileSync(
      setup,
      `process.env.AI_RUNNER_RUNTIME = ${JSON.stringify(file)};\n`,
    );
    // when: the owner requests live execution with that runtime path
    const result = fixture.cli(
      ["execute", "task", "--ref", ref, "--live", "--authorize"],
      undefined,
      true,
      fixture.store,
      pathToFileURL(setup),
    );
    // then: repository code gains neither trusted runtime privileges nor model authority
    expect(result.stderr).toContain("[preflight]");
    expect(existsSync(sentinel)).toBe(false);
    expect(fixture.cli(["status", "task"]).data.sessionsStarted).toBe(0);
  } finally {
    fixture.dispose();
  }
}, 30_000);
