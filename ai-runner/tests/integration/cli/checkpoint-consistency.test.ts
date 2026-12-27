import { beforeAll, expect, it } from "vitest";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";

beforeAll(buildCli, 25_000);

it(
  "presents the same committed question and event counts during a concurrent CLI write",
  { timeout: 20_000 },
  () => {
    // given: two locally owned runs without a plan or events
    const fixture = cliWorkspace();
    try {
      const { cli, repository, store } = fixture;
      for (const id of ["task", "other"])
        expect(
          cli(["start", id, "--repo", repository, "--authorize"]).code,
        ).toBe(0);
      const barrier = new URL(
        "../../fixtures/cli/commit-during-checkpoint.mjs",
        import.meta.url,
      );

      const inspections = [
        ["status", "task"],
        ["resume", "task"],
        ["list"],
        ["compare", "task", "other"],
        ["report", "task"],
      ];
      for (const [before, args] of inspections.entries()) {
        // when: a second CLI commits after inspection reads the run
        const result = cli(args, undefined, true, store, barrier);
        expect(result.code, result.stderr).toBe(0);
        const checkpoint =
          result.data.runs?.find(
            ({ runId }: { runId: string }) => runId === "task",
          ) ?? result.data;

        // then: the inspection sees the older pair and a new read sees the commit
        expect(checkpoint.questions, args[0]).toHaveLength(before);
        expect(checkpoint.eventCount, args[0]).toBe(before);
        const current = cli(["status", "task"]);
        expect(current.code, current.stderr).toBe(0);
        expect(current.data.questions).toHaveLength(before + 1);
        expect(current.data.eventCount).toBe(before + 1);
      }
    } finally {
      fixture.dispose();
    }
  },
);
