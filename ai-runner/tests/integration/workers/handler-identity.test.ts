import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { startLocalSupervisor } from "../../../src/infrastructure/processes/local-supervisor.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { seedRun } from "../../fixtures/workers/run.js";
import { temporaryHome } from "../sqlite/fixtures.js";

const execArgv = [
  "--import",
  fileURLToPath(new URL("../sqlite/resolve-typescript.mjs", import.meta.url)),
];

function scenario(home: string, root: string, runId: string) {
  const owner = seedRun(home, runId, ["event"]);
  const handler = join(root, "handler.mjs");
  const entered = join(root, "entered");
  const replacement = join(root, "replacement");
  const options = {
    home,
    runId: owner.runId,
    planRef: owner.planRef,
    groups: {
      candidate: {
        count: 1,
        handler: pathToFileURL(handler),
        replay: "transactional" as const,
      },
    },
    execArgv,
    pollMs: 15,
    effectTimeoutMs: 5000,
    stopGraceMs: 100,
    maxAttempts: 2,
  };
  const lookup = {
    kind: "claim" as const,
    consumer: "candidate" as const,
    worker: "inspect",
    leaseId: "observe",
    eventId: "event",
    now: 1,
    until: 2,
  };
  const complete = `export function handle() {
    return { kind: "complete", work: { changes: [
      { key: "event", previous: null, value: { projected: true } }
    ] } };
  }`;
  const changed = `import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(replacement)}, "");
    ${complete}`;
  return { options, lookup, handler, entered, replacement, complete, changed };
}

it.each([
  "changed",
  "missing",
  "unknown",
  "different launch inputs",
  "unchanged",
] as const)(
  "checks the original implementation before retrying stopped work with %s identity",
  async (change) => {
    // given: a transactional worker enters its first delivery and is stopped
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    const run = scenario(temp.home, temp.root, "changed-handler");
    await writeFile(
      run.handler,
      `import { writeFileSync } from "node:fs";
       export async function handle({ generation }) {
         if (generation === 2) return {
           kind: "complete", work: { changes: [
             { key: "event", previous: null, value: { projected: true } }
           ] }
         };
         writeFileSync(${JSON.stringify(run.entered)}, "");
         await new Promise(() => setInterval(() => {}, 10));
       }`,
    );
    const started = startLocalSupervisor(run.options);
    if (started.kind !== "started") throw Error(started.reason);
    try {
      await vi.waitFor(() => expect(existsSync(run.entered)).toBe(true));
    } finally {
      expect(await started.stop(started.epoch)).toMatchObject({
        kind: "checkpointed",
      });
    }
    const original = store.outbox.facts(run.lookup)!.row!;
    expect(original).toMatchObject({ generation: 1, status: "failed" });

    // when: the caller explicitly resumes with the given implementation evidence
    if (change === "changed") await writeFile(run.handler, run.changed);
    if (change === "missing") await unlink(run.handler);
    if (change === "unknown") {
      using ledger = openStorage(temp.home);
      const key = [run.options.runId, original.leaseId];
      expect(
        ledger.write((tx) => {
          const lease = tx.get<Record<string, unknown>>(
            "local-delivery-lease",
            key,
          )!;
          const legacy = Object.fromEntries(
            Object.entries(lease).filter(
              ([field]) => field !== "implementation",
            ),
          );
          tx.put("local-delivery-lease", key, legacy);
        }),
      ).toBe("recorded");
    }
    const resumed = startLocalSupervisor({
      ...run.options,
      ...(change === "different launch inputs"
        ? { handlerEnvironment: { PROJECTION_FORMAT: "replacement" } }
        : {}),
    });
    if (resumed.kind !== "started") throw Error(resumed.reason);

    // then: only matching evidence can retry and acknowledge the inherited work
    const checkpoint = await resumed.finished;
    const row = store.outbox.facts(run.lookup)?.row;
    const projection = store.outbox.state(
      "candidate",
      run.options.runId,
      "event",
    );
    if (change === "unchanged") {
      expect(checkpoint).toMatchObject({ kind: "checkpointed" });
      expect(row).toMatchObject({ generation: 2, status: "acknowledged" });
      expect(projection).toEqual({ projected: true });
    } else {
      expect(checkpoint).toMatchObject({
        kind: "checkpointed",
        issues: expect.arrayContaining([
          {
            consumer: "candidate",
            eventId: "event",
            status: "uncertain",
            generation: 1,
          },
        ]),
      });
      expect(row).toEqual(original);
      expect(projection).toBeNull();
    }
    expect(existsSync(run.replacement)).toBe(false);
  },
);

it("verifies the reserved handler implementation before evaluating the module", async () => {
  // given: the trusted worker launcher replaces the file after the reservation
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const run = scenario(temp.home, temp.root, "changed-before-dispatch");
  const replacement = join(temp.root, "replace-before-admission.mjs");
  await writeFile(run.handler, run.complete);
  await writeFile(
    replacement,
    `import { writeFileSync } from "node:fs";
     writeFileSync(${JSON.stringify(run.handler)}, ${JSON.stringify(run.changed)});`,
  );

  // when: the first delivery reaches the consumer using the changed file
  const started = startLocalSupervisor({
    ...run.options,
    execArgv: [...execArgv, "--import", replacement],
  });
  if (started.kind !== "started") throw Error(started.reason);

  // then: the replacement never evaluates and the claimed delivery stays inspectable
  expect(await started.finished).toMatchObject({
    kind: "checkpointed",
    issues: expect.arrayContaining([
      {
        consumer: "candidate",
        eventId: "event",
        status: "uncertain",
        generation: 1,
      },
    ]),
  });
  expect(store.outbox.facts(run.lookup)?.row).toMatchObject({
    generation: 1,
    status: "uncertain",
  });
  expect(existsSync(run.replacement)).toBe(false);
  expect(
    store.outbox.state("candidate", run.options.runId, "event"),
  ).toBeNull();
});

it.each(["transactional", "inspect"] as const)(
  "handles a worker with a file dependency under the %s policy",
  async (replay) => {
    // given: a handler has a file dependency outside its own implementation
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    const run = scenario(temp.home, temp.root, "unpinned-dependency");
    await writeFile(join(temp.root, "projection.mjs"), run.changed);
    await writeFile(run.handler, 'export { handle } from "./projection.mjs";');

    // when: the supervisor tries to deliver to this handler
    const started = startLocalSupervisor({
      ...run.options,
      groups: { candidate: { ...run.options.groups.candidate, replay } },
    });
    if (started.kind !== "started") throw Error(started.reason);

    // then: only the inspection policy supports loading separate dependencies
    const checkpoint = await started.finished;
    const row = store.outbox.facts(run.lookup)?.row;
    const projection = store.outbox.state(
      "candidate",
      run.options.runId,
      "event",
    );
    if (replay === "inspect") {
      expect(checkpoint).toMatchObject({ kind: "checkpointed" });
      expect(row).toMatchObject({ generation: 1, status: "acknowledged" });
      expect(projection).toEqual({ projected: true });
    } else {
      expect(checkpoint).toMatchObject({
        kind: "checkpointed",
        issues: expect.arrayContaining([
          {
            consumer: "candidate",
            eventId: "event",
            status: "uncertain",
            generation: 1,
          },
        ]),
      });
      expect(row).toMatchObject({ generation: 1, status: "uncertain" });
      expect(projection).toBeNull();
    }
    expect(existsSync(run.replacement)).toBe(replay === "inspect");
  },
);
