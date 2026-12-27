import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Owner } from "../../domain/coordination/identity.js";
import type { OrdinaryVerificationPosition } from "../../domain/coordination/ordinary-delivery.js";
import { requireRun, runOwner, writeRun } from "../sqlite/ledger.js";
import type { Reader, Run } from "../sqlite/ledger.js";
import type { Context } from "./execution.js";

type ReportInstant = Readonly<{
  at: string;
  monotonic?: Readonly<{ bootId: string; nanoseconds: string }> | null;
}>;

function bootIdentity() {
  try {
    const bootId = (
      process.platform === "darwin"
        ? execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
            encoding: "utf8",
            timeout: 1_000,
            stdio: ["ignore", "pipe", "ignore"],
          })
        : process.platform === "linux"
          ? readFileSync("/proc/sys/kernel/random/boot_id", "utf8")
          : ""
    )
      .trim()
      .toLowerCase();
    return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(bootId)
      ? bootId
      : null;
  } catch {
    return null;
  }
}

export function reportingTime(): ReportInstant {
  const bootId = bootIdentity();
  return {
    at: new Date().toISOString(),
    monotonic: bootId
      ? { bootId, nanoseconds: process.hrtime.bigint().toString() }
      : null,
  };
}

export function recordReadyTime(
  c: Context,
  owner: Owner,
  verificationId: string,
) {
  const time = reportingTime();
  try {
    writeRun(c.store, c.epoch, owner.runId, (tx) => {
      const current = requireRun(tx, owner);
      const scope = [owner.runId, owner.planRef];
      const position = tx.get<OrdinaryVerificationPosition>(
        "verification-position",
        scope,
      );
      if (
        current.phase !== "ready" ||
        position?.currentId !== verificationId ||
        position.readyId !== verificationId
      )
        return;
      const key = [...scope, verificationId];
      if (!tx.get("ready-time", key)) tx.insert("ready-time", key, time);
    });
  } catch {
    // Missing timing data does not alter a verified handoff.
  }
}

export function reportedRunDuration(tx: Reader, run: Run) {
  if (run.phase !== "ready" && run.phase !== "accepted") return null;
  const { runId, planRef } = runOwner(run);
  const scope = [runId, planRef];
  const position = tx.get<OrdinaryVerificationPosition>(
    "verification-position",
    scope,
  );
  if (!position?.readyId || position.currentId !== position.readyId)
    return null;
  const ready = tx.get<ReportInstant>("ready-time", [
    ...scope,
    position.readyId,
  ]);
  let start: ReportInstant | null = null;
  for (const plan of run.state.history) {
    if (!plan.review || !plan.approval) continue;
    start = tx.get<ReportInstant>("foreground-start", [runId, plan.ref]);
    if (start) break;
  }
  if (
    !start?.monotonic ||
    !ready?.monotonic ||
    start.monotonic.bootId !== ready.monotonic.bootId ||
    !/^\d{1,24}$/.test(start.monotonic.nanoseconds) ||
    !/^\d{1,24}$/.test(ready.monotonic.nanoseconds)
  )
    return null;
  const elapsed =
    BigInt(ready.monotonic.nanoseconds) - BigInt(start.monotonic.nanoseconds);
  const milliseconds = Number(elapsed / 1_000_000n);
  return elapsed >= 0n && Number.isSafeInteger(milliseconds)
    ? milliseconds
    : null;
}
