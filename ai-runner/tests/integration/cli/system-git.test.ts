import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  systemGit,
  isSystemTool,
} from "../../../src/infrastructure/config/system-git.js";

it("runs the system Git in isolation without depending on the project PATH", () => {
  // Given the same system environment as a local execution
  const options = {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf8" as const,
    timeout: 2_000,
  };
  const expected = execFileSync("/usr/bin/git", ["--version"], options);
  // When resolving Git for repeated observations
  const selected = systemGit();
  // Then the selection stays canonical and preserves the installed implementation
  expect(systemGit()).toBe(selected);
  expect(realpathSync(selected)).toBe(selected);
  expect(execFileSync(selected, ["--version"], options)).toBe(expected);
});

it.runIf(process.platform === "darwin")(
  "bypasses the launcher only for a trusted developer tool",
  () => {
    // Given the active system toolchain, independent of the calling repository
    const path = execFileSync("/usr/bin/xcrun", ["--find", "git"], {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 2_000,
    }).trim();
    expect(isSystemTool(realpathSync("/usr/bin/git"))).toBe(true);
    // When the runner resolves its Git executable
    const selected = systemGit();
    // Then only a trusted tool can replace the system launcher
    expect(selected).toBe(
      isSystemTool(path) ? path : realpathSync("/usr/bin/git"),
    );
  },
);

it("rejects a project-owned executable even when it is named git", () => {
  // Given a project-controlled executable named git
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "git-selection-"));
  try {
    const file = join(directory, "git");
    writeFileSync(file, "", { mode: 0o755 });
    // When checking its absolute path and an unqualified name
    const projectPath = isSystemTool(file);
    const relativePath = isSystemTool("git");
    // Then neither can be selected as a trusted system tool
    expect(projectPath).toBe(false);
    expect(relativePath).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
