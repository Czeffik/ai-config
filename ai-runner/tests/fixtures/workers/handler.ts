import { lstatSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { DeliveryJob } from "../../../src/interfaces/workers/protocol.js";

// Transactional handlers run as a single sealed module with built-in imports.
function releasedByOwner(path: string) {
  const marker = lstatSync(path, { throwIfNoEntry: false });
  if (!marker) return false;
  if (!marker.isFile()) throw Error("Invalid worker release marker");
  return true;
}

export async function handle(job: DeliveryJob, signal: AbortSignal) {
  const { consumer, event, generation } = job;
  const root = process.env.FIXTURE_ROOT!;
  if (process.env.FIXTURE_IGNORE_TERM === "yes")
    process.on("SIGTERM", () => {});
  await writeFile(
    join(root, `${consumer}-${event.id}-${generation}`),
    String(process.pid),
    { flag: "wx" },
  );
  if (
    consumer === "candidate" &&
    (process.env.FIXTURE_CRASH_ALWAYS === event.id ||
      (process.env.FIXTURE_CRASH_FIRST === event.id && generation === 1))
  )
    process.exit(23);
  if (consumer === "candidate" && process.env.FIXTURE_GATED === event.id) {
    const gate = join(root, "candidate-" + event.id + "-gate");
    // A deliberately orphaned worker can ignore supervisor abort, but still
    // needs an exit path if the owning test dies without releasing the gate.
    const expiry = AbortSignal.timeout(10_000);
    const stop =
      process.env.FIXTURE_IGNORE_ABORT === "yes"
        ? expiry
        : AbortSignal.any([signal, expiry]);
    while (!releasedByOwner(gate))
      await setTimeout(10, undefined, { signal: stop });
  }
  if (
    consumer === "candidate" &&
    process.env.FIXTURE_EXTERNAL_RECEIPT === "yes"
  )
    await writeFile(
      join(root, `external-${event.id}.json`),
      JSON.stringify({
        runId: event.runId,
        eventId: event.id,
        generation,
        leaseId: job.leaseId,
      }),
      { flag: "wx" },
    );
  if (process.env.FIXTURE_RETAIN_HANDLE === "yes") {
    const released = join(root, "release-retained-worker");
    const expiry = AbortSignal.timeout(10_000);
    const handle = setInterval(() => {
      if (expiry.aborted || releasedByOwner(released)) clearInterval(handle);
    }, 10);
    process.once("disconnect", () =>
      writeFileSync(join(root, "retained-worker-disconnected"), ""),
    );
  }
  return {
    kind: "complete",
    work: {
      changes: [{ key: event.id, previous: null, value: { projected: true } }],
      ...(consumer === "candidate"
        ? { followUps: [{ id: `candidate:${event.id}`, payload: {} }] }
        : {}),
    },
  };
}
