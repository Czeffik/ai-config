import { existsSync, writeFileSync } from "node:fs";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { DeliveryJob } from "../../../src/interfaces/workers/protocol.js";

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
    for (;;) {
      if (
        await access(join(root, `candidate-${event.id}-gate`)).then(
          () => true,
          () => false,
        )
      )
        break;
      await setTimeout(
        10,
        undefined,
        process.env.FIXTURE_IGNORE_ABORT === "yes" ? {} : { signal },
      );
    }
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
    const handle = setInterval(() => {
      if (existsSync(released)) clearInterval(handle);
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
