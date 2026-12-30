import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";
import { terminalText } from "../../../src/interfaces/cli/local.js";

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

it("escapes terminal control characters in local reports", () => {
  expect(terminalText("text\x1b[2J\u202e")).toBe("text\\u{1b}[2J\\u{202e}");
});
