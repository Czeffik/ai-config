import { existsSync } from "node:fs";
import { expect, test } from "vitest";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";

test("branch creation requires separate interactive authorization and local discovery is read-only", ({
  onTestFinished,
}) => {
  // given: an isolated home and checkout
  const f = cliWorkspace();
  onTestFinished(f.dispose);
  const args = [
    "local",
    "--repo",
    f.repository,
    "--task",
    "Check orders",
    "--branch",
    "feature/add-lookup",
  ];
  // when: live execution lacks permission, terminal, or a unique name option
  const denied = f.cli(args);
  const unattended = f.cli([...args, "--accept-credit-risk"]);
  const duplicate = f.cli([...args, "--branch", "feature/other"]);
  const invalid = f.cli([...args.slice(0, -1), "../bad"]);
  const status = f.cli(["local-status"]);
  // then: no checkout, billing or journal effects
  expect(denied.stderr).toContain("--accept-credit-risk");
  expect(unattended.stderr).toContain("terminal");
  expect([duplicate.code, invalid.code]).toEqual([2, 2]);
  expect(status.data).toEqual({ kind: "local-tasks", tasks: [] });
  expect(f.git("branch", "--list")).toBe("* main");
  expect(f.git("rev-parse", "HEAD")).toBe(f.head);
  expect(existsSync(f.store)).toBe(false);
  expect(existsSync(f.store + "-local")).toBe(false);
});
