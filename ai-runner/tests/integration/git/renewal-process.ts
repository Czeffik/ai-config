import childProcess, { type SpawnSyncOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import {
  git,
  integration,
} from "../../../src/infrastructure/config/composition-git.js";
import { facts } from "../../../src/infrastructure/config/execution.js";
import { withTask } from "./renewal.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";

const [home, operator, ref, mode] = process.argv.slice(2);
if (!home || !operator || !ref || !["race", "unchanged"].includes(mode ?? ""))
  throw Error("Invalid renewal fixture");
const changeRun = mode === "race";
using store = openStorage(home);
const response = await withTask(store, operator, ref, async (c) => {
  const f = facts(c);
  const repository = git(c, f.owner);
  using independent = openStorage(home);

  // The override is local to this one child. Actual Git commands still run.
  const spawnSync = childProcess.spawnSync;
  let probes = 0;
  const outcomes: string[] = [];
  childProcess.spawnSync = ((...args: Parameters<typeof spawnSync>) => {
    const options = (args as unknown[])[2] as SpawnSyncOptions | undefined;
    if (String(options?.cwd).includes("ai-runner-observe-") && ++probes === 1) {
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
    const renewed = await integration(c, f, repository);
    return { outcomes, renewed };
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.message !== "Git intent could not be durably reserved"
    )
      throw error;
    return { outcomes, renewed: null };
  } finally {
    childProcess.spawnSync = spawnSync;
    syncBuiltinESMExports();
  }
});
process.send?.(response);
process.disconnect?.();
export type RenewalResponse = typeof response;
