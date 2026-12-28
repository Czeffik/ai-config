import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";

it("denies local execution without billing consent or interactive approval", () => {
  // given: an isolated CLI and repository
  const fixture = cliWorkspace();
  try {
    const args = [
      "local",
      "--repo",
      fixture.repository,
      "--task",
      "Find orders",
    ];
    // when: consent is missing or supplied without a terminal
    const denied = fixture.cli(args);
    const unattended = fixture.cli(
      [...args, "--accept-credit-risk"],
      "approve\n",
    );
    // then: no changes or production state
    expect(denied.stderr).toContain("--accept-credit-risk");
    expect(unattended.stderr).toContain("terminal");
    expect([denied.code, unattended.code]).toEqual([1, 1]);
    expect(fixture.git("status", "--porcelain")).toBe("");
    expect(existsSync(fixture.store)).toBe(false);
  } finally {
    fixture.dispose();
  }
});

it("shows unknown totals for incomplete observations and escapes terminal control characters", async () => {
  // given: a measured turn followed by a missing observation
  const { localTotals } =
    await import("../../../src/infrastructure/config/local-calls.js");
  const { terminalText } = await import("../../../src/interfaces/cli/local.js");
  const usage = {
    inputTokens: 9,
    cachedInputTokens: 5,
    cacheWriteInputTokens: null,
    outputTokens: 4,
    reasoningOutputTokens: 2,
  };
  const measured = { usage, apiEquivalent: null };
  // when: projecting local reports
  const one = localTotals([measured]);
  const partial = localTotals([measured, { usage: null, apiEquivalent: null }]);
  // then: subsets stay separate and terminal text cannot clear the screen
  expect(one).toMatchObject({
    inputTokens: 9,
    cachedInputTokens: 5,
    outputTokens: 4,
    reasoningOutputTokens: 2,
    totalUsd: null,
  });
  expect(partial.inputTokens).toBeNull();
  expect(terminalText("text\x1b[2J\u202e")).toBe("text\\u{1b}[2J\\u{202e}");
});
