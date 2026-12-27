import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import type { SyncCheckAttempt } from "../../../src/domain/conflicts/checks.js";
import type { EffectSlot } from "../../../src/domain/coordination/effects.js";
import { checkContainerName } from "../../../src/infrastructure/checks/index.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";

export const verificationMs = 4_000;

// Creation can reach the daemon before the CLI has a full ID or a receipt.
// Only the starts in this fixture's private store determine possible names.
function checkerNames(store: string) {
  using ledger = openStorage(store, "read-only");
  return ledger.read((tx) => {
    const names: string[] = [];
    for (const { reservation, generation } of tx.all<EffectSlot>("effect")) {
      const { target } = reservation;
      if (target.kind !== "ordinary-check" || generation === undefined)
        continue;
      for (const phase of ["submitted", "probe"] as const)
        names.push(checkContainerName(target.attempt, generation, phase));
    }
    for (const attempt of tx.all<SyncCheckAttempt>("sync-check-attempt")) {
      const generation = tx.get<number>("sync-check-start", [attempt.id]);
      if (generation === null) continue;
      for (const phase of ["submitted", "probe"] as const)
        names.push(checkContainerName(attempt, generation, phase));
    }
    return names;
  });
}

export function verifyCheckerShutdown(
  workspace: { root: string; store: string },
  environment: { docker: string; socket: string },
) {
  const names = checkerNames(workspace.store);
  if (!names.length) return;
  const config = mkdtempSync(join(workspace.root, "verify-checker-"));
  const result = spawnSync(
    environment.docker,
    [
      "--host",
      "unix://" + environment.socket,
      "--config",
      config,
      "container",
      "ls",
      "--all",
      "--quiet",
      "--no-trunc",
      ...names.flatMap((name) => ["--filter", "name=^/?" + name + "$"]),
    ],
    {
      cwd: config,
      env: { HOME: config, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: verificationMs,
      killSignal: "SIGKILL",
    },
  );
  // A name alone is not authority to delete a container.
  if (result.error || result.status !== 0 || result.stdout.trim())
    throw Error(
      `Checker cleanup unconfirmed on ${environment.socket} for ${names.join(", ")}. Returned IDs: ${result.stdout?.trim() || "unavailable"}`,
      { cause: result.error },
    );
}
