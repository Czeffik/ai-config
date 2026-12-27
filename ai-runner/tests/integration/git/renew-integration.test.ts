import childProcess, { type SpawnSyncOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { beforeAll, expect, it } from "vitest";
import {
  git,
  integration,
} from "../../../src/infrastructure/config/composition-git.js";
import {
  facts,
  type Context,
} from "../../../src/infrastructure/config/execution.js";
import { withLocalRun } from "../../../src/infrastructure/processes/local-supervisor.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";

beforeAll(buildCli, 25_000);

it.each([false, true])(
  "observes renewal outside the writer and rechecks the run even when it changes during Git (%s)",
  { timeout: 20_000 },
  async (changeRun) => {
    // given: two independently approved revisions share a registered task checkout
    const fixture = cliWorkspace();
    try {
      const first = approve(fixture, "task", fixture.draft());
      using store = openStorage(fixture.store);
      const run = () => store.read((tx) => currentRun(tx, "task")!);
      const own = async <T>(
        ref: string,
        operation: (c: Context) => Promise<T>,
      ) => {
        const result = await withLocalRun(
          fixture.store,
          "task",
          (ports, epoch) =>
            operation({
              store,
              run,
              ports,
              epoch,
              operator: fixture.operator,
              ref,
            } as Context),
        );
        expect(result.kind).toBe("completed");
        if (result.kind === "completed") return result.value;
        throw Error(result.reason);
      };
      const prior = await own(first, (c) => {
        const f = facts(c);
        return integration(c, f, git(c, f.owner));
      });
      const decision = (args: string[], input?: string) =>
        fixture.cli([...args, "--authorize"], input);
      expect(
        decision([
          "replan",
          "task",
          "--ref",
          first,
          "--reason",
          "Update the requirement",
        ]).code,
      ).toBe(0);
      const successor = JSON.parse(fixture.draft());
      successor.plan.goal = "Confirm the updated requirement";
      const save = decision(
        ["save-plan", "task", "--ref", first],
        JSON.stringify(successor),
      );
      expect(save.code, save.stderr).toBe(0);
      const ref = save.data.planRef as string;
      await own(ref, async (c) => {
        expect(
          c.ports.recordPlanReview({
            id: "successor-review",
            runId: "task",
            planRef: ref,
            author: fixture.operator,
            reviewer: "fixture-successor-reviewer",
            passed: true,
          }),
        ).toBe("recorded");
      });
      expect(
        decision([
          "plan-review",
          "task",
          "--ref",
          ref,
          "--receipt",
          "successor-review",
        ]).code,
      ).toBe(0);
      expect(decision(["approve", "task", "--ref", ref]).code).toBe(0);

      await own(ref, async (c) => {
        const f = facts(c);
        const repository = git(c, f.owner);
        using independent = openStorage(fixture.store);

        // when: a real Git observation allows an unrelated database write
        const spawnSync = childProcess.spawnSync;
        let probes = 0;
        const outcomes: string[] = [];
        childProcess.spawnSync = ((...args: Parameters<typeof spawnSync>) => {
          const options = (args as unknown[])[2] as
            SpawnSyncOptions | undefined;
          if (
            String(options?.cwd).includes("ai-runner-observe-") &&
            ++probes === 1
          ) {
            try {
              outcomes.push(
                independent.write((tx) => {
                  tx.insert("fixture-other-run", ["other"], "unblocked");
                  if (changeRun) {
                    const current = currentRun(tx, "task")!;
                    tx.put("run", ["task"], {
                      ...current,
                      version: current.version + 1,
                    });
                  }
                }),
              );
            } catch (error) {
              outcomes.push(String(error));
            }
          }
          return spawnSync(...args);
        }) as typeof spawnSync;
        syncBuiltinESMExports();
        try {
          const renewal = integration(c, f, repository);
          if (changeRun) await expect(renewal).rejects.toThrow();
          else expect(await renewal).toEqual({ ...prior, planRef: ref });
        } finally {
          childProcess.spawnSync = spawnSync;
          syncBuiltinESMExports();
        }

        // then: unrelated writes finish, and a racing renewal preserves the prior checkout
        expect(outcomes).toEqual(["recorded"]);
        expect(store.read((tx) => tx.get("worktree", [prior.id]))).toEqual({
          ...prior,
          planRef: changeRun ? first : ref,
        });
        expect(
          store.read((tx) =>
            tx.get("task-checkout-renewal", ["task", first, prior.id]),
          ) === null,
        ).toBe(changeRun);
        expect(fixture.git("rev-parse", prior.ref)).toBe(fixture.head);
      });
    } finally {
      fixture.dispose();
    }
  },
);
