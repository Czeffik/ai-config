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

test("numbered reservations remain distinct across homes and lost custody prevents use", async ({
  onTestFinished,
}) => {
  // given: an existing owner branch
  const f = cliWorkspace();
  onTestFinished(f.dispose);
  const { localStatus } =
    await import("../../../src/infrastructure/config/local-feature-inspection.js");
  const { allocate } =
    await import("../../../src/infrastructure/config/local-feature-state.js");
  const { renameSync } = await import("node:fs");
  const { join } = await import("node:path");
  const input = {
    home: f.store,
    repository: f.repository,
    gitAuthorized: true,
    type: "feature",
    description: "add-lookup",
    task: "Find orders",
    image: "sha256:" + "a".repeat(64),
  };
  f.git("branch", "ai-runner/feature/add-lookup");
  // when: overlapping tasks reserve separate names and private paths
  using first = allocate(input, () => {});
  using next = allocate({ ...input, home: f.store + "-other" }, () => {});
  // then: both remain distinct from the user branch
  const one = first.state.reservation;
  expect(one.branch.name).toBe("ai-runner/feature/add-lookup-2");
  expect(next.state.reservation.branch.name).toBe(
    "ai-runner/feature/add-lookup-3",
  );
  expect(f.git("rev-parse", "ai-runner/feature/add-lookup")).toBe(f.head);
  const saved = join(
    f.repository,
    ".git",
    "ai-runner-local",
    one.taskId + ".json",
  );
  // when: the reservation disappears
  renameSync(saved, saved + ".lost");
  // then: inspection marks the task unverified and the next writer refuses
  expect(() => first.open()).toThrow();
  expect(localStatus(f.store, one.taskId).data.tasks[0]).toMatchObject({
    verified: false,
    pending: expect.arrayContaining(["recovery"]),
  });
  next.verify();
});

test.for([63, 64])(
  "counts unselected tracked files before adding a new Java test at %i files",
  async (count, ctx) => {
    // given: two Java files, a README and enough ordinary tracked files to reach the boundary
    const { counterFeature } =
      await import("../../fixtures/cli/local-feature.js");
    const { writeFileSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { allocate } =
      await import("../../../src/infrastructure/config/local-feature-state.js");
    const { linkedWorkspace } =
      await import("../../../src/infrastructure/config/local-feature.js");
    const f = counterFeature(ctx);
    for (let i = 3; i < count; i++)
      writeFileSync(join(f.repository, "ordinary" + i), "x");
    f.git("add", ".");
    f.git("commit", "-m", "Exercise the complete inventory limit");
    using task = allocate(f.input, () => {});
    const workspace = linkedWorkspace(task, task.state.reservation.start);
    const test = "test/ExtraTest.java";
    // when: adding a file within approved scope
    const apply = () =>
      workspace.apply([{ path: test, content: "class ExtraTest {}" }]);
    // then: the full linked inventory stays within the limit
    if (count === 64) expect(apply).toThrow();
    else apply();
    expect(existsSync(join(task.state.reservation.worktreePath, test))).toBe(
      count === 63,
    );
  },
);
