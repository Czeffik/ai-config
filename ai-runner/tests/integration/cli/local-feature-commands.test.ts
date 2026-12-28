import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";

test("built help lists the local branch commands and resume grants", ({
  onTestFinished,
}) => {
  // given: a built CLI with a fresh private home
  const f = cliWorkspace();
  onTestFinished(f.dispose);

  // when: requesting human-readable help
  const help = f.cli(["--help"], undefined, false);

  // then: the advertised syntax includes the branch option and separate commands
  expect(help.code).toBe(0);
  expect(help.stderr).toBe("");
  expect(help.stdout).toContain("[--branch TYPE/DESCRIPTION]");
  expect(help.stdout).toContain("\n  local-status [ID]\n");
  expect(help.stdout).toContain("\n  local-recover ID\n");
  expect(help.stdout).toContain("\n  local-integrate ID\n");
  expect(help.stdout).toContain(
    "\n  local-resume ID --authorize --accept-credit-risk\n",
  );
  expect(existsSync(f.store)).toBe(false);
  expect(existsSync(f.store + "-local")).toBe(false);
});

test("local resume requires both current grants and an interactive terminal", ({
  onTestFinished,
}) => {
  // given: a disposable checkout and no current terminal session
  const f = cliWorkspace();
  onTestFinished(f.dispose);
  const resume = ["local-resume", "task-unavailable"];

  // when: offering either grant alone or both grants without a terminal
  const withoutOwner = f.cli([...resume, "--accept-credit-risk"]);
  const withoutCredit = f.cli([...resume, "--authorize"]);
  const unattended = f.cli([...resume, "--authorize", "--accept-credit-risk"]);

  // then: authorization fails before reading or creating any task state
  for (const result of [withoutOwner, withoutCredit, unattended]) {
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("[unauthorized]");
  }
  expect(withoutOwner.stderr).toContain("--authorize");
  expect(withoutCredit.stderr).toContain("--accept-credit-risk");
  expect(unattended.stderr).toContain("interactive terminal");
  expect(existsSync(f.store)).toBe(false);
  expect(existsSync(f.store + "-local")).toBe(false);
  expect(f.git("branch", "--list")).toBe("* main");
  expect(f.git("rev-parse", "refs/heads/main")).toBe(f.head);
});

test("local branch commands reject flags from other operations without effects", ({
  onTestFinished,
}) => {
  // given: a disposable checkout and an unused task identity
  const f = cliWorkspace();
  onTestFinished(f.dispose);
  const id = "task-unavailable";
  const checkout = () => ({
    refs: f.git("show-ref"),
    registrations: f.git("worktree", "list", "--porcelain"),
    head: f.git("symbolic-ref", "HEAD"),
    index: readFileSync(join(f.repository, ".git/index")),
    readme: readFileSync(join(f.repository, "README.md")),
    extras: f.git("ls-files", "--others"),
  });
  const before = checkout();

  // when: trying to reuse live consent or replace launch inputs on later commands
  for (const args of [
    ["local-status", id, "--authorize"],
    ["local-recover", id, "--accept-credit-risk"],
    ["local-integrate", id, "--authorize"],
    ["local-integrate", id, "--accept-credit-risk"],
    ["local-resume", id, "--repo", f.repository],
  ]) {
    const result = f.cli(args);

    // then: the built decoder refuses each request before it reaches any operation
    expect(result.code, args.join(" ")).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("[usage] Invalid arguments.");
  }
  expect(checkout()).toEqual(before);
  expect(existsSync(f.store)).toBe(false);
  expect(existsSync(f.store + "-local")).toBe(false);
  expect(existsSync(join(f.repository, ".git/ai-runner-local"))).toBe(false);
});
