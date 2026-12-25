import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  decideDelivery,
  recordDelivery,
} from "../../../src/domain/coordination/delivery.js";
import { acquireCustody } from "../../../src/infrastructure/processes/custody.js";
import { captureStoppedInspectLeases } from "../../../src/infrastructure/sqlite/outbox.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { withLocalRun } from "../../../src/infrastructure/processes/local-supervisor.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { seedAcceptedPhase, seedRun } from "../../fixtures/workers/run.js";
import { temporaryHome } from "../sqlite/fixtures.js";

type Box = ReturnType<typeof openSqliteRunner>["outbox"];
type Command = Parameters<typeof decideDelivery>[0];

const claim = (eventId: string): Extract<Command, { kind: "claim" }> => ({
  kind: "claim",
  eventId,
  consumer: "candidate",
  worker: "worker",
  leaseId: `lease-${eventId}`,
  now: 1,
  until: 10,
});
const finish = (
  eventId: string,
  outcome: "acknowledged" | "uncertain" = "acknowledged",
): Command => ({
  ...claim(eventId),
  kind: "finish",
  generation: 1,
  now: 2,
  outcome,
});
function deliver(
  box: Box,
  command: Command,
  work?: Parameters<Box["port"]>[1],
) {
  const facts = box.facts(command);
  if (!facts) throw Error("fixture did not publish delivery");
  return recordDelivery(command, facts, box.port(command, work));
}

it("fences stale outbox writes inside their transactions across processes and preserves legacy scope", async () => {
  // given: a legacy run and two independently managed run resources in one store
  using temp = temporaryHome();
  const first = seedRun(temp.home, "first", ["active", "inspect", "fresh"]);
  const second = seedRun(temp.home, "second", ["other"]);
  const legacy = seedRun(temp.home, "legacy", ["legacy"]);
  using store = openSqliteRunner(temp.home);
  const oldRaw = store.claimSupervisor(first.runId, null)!;
  const legacyEpoch = store.claimSupervisor(legacy.runId, null)!;
  expect(store.currentSupervisor(legacy.runId)).toEqual(legacyEpoch);
  expect(await deliver(store.outbox, claim("legacy"))).toMatchObject({
    kind: "recorded",
  });
  expect(await deliver(store.outbox, finish("legacy"))).toMatchObject({
    kind: "recorded",
  });
  const unrelated = await withLocalRun(
    temp.home,
    second.runId,
    (_scope, epoch) => epoch,
  );
  if (unrelated.kind !== "completed") throw Error("second run fence");

  const resume = await withLocalRun(
    temp.home,
    first.runId,
    async (scope, epoch) => {
      expect(store.currentSupervisor(first.runId)).toBeNull();
      expect(await deliver(scope.outbox, claim("active"))).toMatchObject({
        kind: "recorded",
      });
      expect(await deliver(scope.outbox, claim("inspect"))).toMatchObject({
        kind: "recorded",
      });
      expect(
        await deliver(scope.outbox, finish("inspect", "uncertain")),
      ).toMatchObject({ kind: "recorded" });
      const child = fork(
        fileURLToPath(
          new URL(
            "../../fixtures/workers/stale-delivery-process.ts",
            import.meta.url,
          ),
        ),
        [temp.home, JSON.stringify(epoch), JSON.stringify(finish("active"))],
        {
          execArgv: [
            "--import",
            fileURLToPath(
              new URL("../sqlite/resolve-typescript.mjs", import.meta.url),
            ),
          ],
          stdio: ["ignore", "ignore", "inherit", "ipc"],
        },
      );
      const ready = once(child, "message");
      const closed = once(child, "close");
      try {
        expect((await Promise.race([ready, closed]))[0]).toBe("prepared");
        return { epoch, child, closed };
      } catch (error) {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await closed;
        throw error;
      }
    },
  );
  if (resume.kind !== "completed") throw Error("first run fence");
  const { epoch, child, closed } = resume.value;
  try {
    // when: a newer epoch has taken custody and a different process applies its older intent
    const newer = await withLocalRun(
      temp.home,
      first.runId,
      async (scope, current) => {
        expect(current).not.toEqual(epoch);
        expect(store.currentSupervisor(first.runId)).toBeNull();
        for (const token of [null, oldRaw, epoch, current])
          expect(store.claimSupervisor(first.runId, token)).toBeNull();
        using database = openStorage(temp.home);
        using foreignForeground = acquireCustody(
          database.home,
          second.runId,
          "foreground",
          "exclusive",
        );
        using foreignWorkers = acquireCustody(
          database.home,
          second.runId,
          "workers",
          "exclusive",
        );
        if (!foreignForeground || !foreignWorkers)
          throw Error("foreign custody");
        const foreignLocks = {
          foreground: foreignForeground,
          workers: foreignWorkers,
        };
        expect(
          captureStoppedInspectLeases(database, current, foreignLocks),
        ).toBe("conflict");
        expect(captureStoppedInspectLeases(database, epoch, foreignLocks)).toBe(
          "conflict",
        );

        // A named operator command cannot substitute its own stored-worker facts.
        const delivery = scope.outbox.facts(claim("active"))!;
        const leased = delivery.row!;
        const adopt = {
          kind: "adopt-expired" as const,
          generation: leased.generation,
          consumer: leased.consumer,
          eventId: leased.eventId,
          worker: leased.worker,
          leaseId: leased.leaseId,
          stopId: "forged-stop",
          now: leased.until,
        };
        const stopped = {
          id: adopt.stopId,
          inspectionRequired: true as const,
          row: leased,
        };
        expect(decideDelivery(adopt, delivery)).toMatchObject({
          kind: "paused",
        });
        expect(
          decideDelivery(adopt, {
            ...delivery,
            stopped: { ...stopped, row: { ...leased, leaseId: "other-lease" } },
          }),
        ).toMatchObject({ kind: "paused" });
        expect(
          decideDelivery(
            { ...adopt, now: leased.until - 1 },
            { ...delivery, stopped },
          ),
        ).toMatchObject({ kind: "paused" });
        expect(
          await recordDelivery(
            adopt,
            { ...delivery, stopped },
            scope.outbox.port(adopt),
          ),
        ).toMatchObject({ kind: "rejected", reason: "state-conflict" });
        expect(store.outbox.facts(claim("active"))?.row).toEqual(leased);

        const stale = once(child, "message");
        child.send("apply");
        expect((await Promise.race([stale, closed]))[0]).toMatchObject({
          kind: "rejected",
          reason: "state-conflict",
        });
        expect(await deliver(store.outbox, finish("active"))).toMatchObject({
          kind: "rejected",
          reason: "state-conflict",
        });
        expect(
          await deliver(scope.outbox, {
            ...claim("active"),
            worker: "manual",
            leaseId: "replacement",
            now: 11,
            until: 20,
          }),
        ).toMatchObject({ kind: "rejected", reason: "state-conflict" });
        expect(await deliver(scope.outbox, claim("other"))).toMatchObject({
          kind: "rejected",
          reason: "state-conflict",
        });
        expect(
          await deliver(store.run(unrelated.value).outbox, finish("active")),
        ).toMatchObject({
          kind: "rejected",
          reason: "state-conflict",
        });
        expect(
          await withLocalRun(temp.home, first.runId, () => {
            throw Error("raced");
          }),
        ).toMatchObject({ kind: "rejected", reason: "active-supervisor" });
        expect(
          store.outbox.state("candidate", first.runId, "blocked"),
        ).toBeNull();

        expect(await deliver(scope.outbox, finish("active"))).toMatchObject({
          kind: "rejected",
          reason: "state-conflict",
        });

        // then: matching authority still uses the original transactional projection fence
        expect(await deliver(scope.outbox, claim("fresh"))).toMatchObject({
          kind: "recorded",
        });
        expect(
          await deliver(scope.outbox, finish("fresh"), {
            changes: [
              { key: "blocked", previous: null, value: { verified: true } },
            ],
            followUps: [{ id: "fresh", payload: {} }],
          }),
        ).toMatchObject({ kind: "rejected", reason: "state-conflict" });
        expect(
          store.outbox.state("candidate", first.runId, "blocked"),
        ).toBeNull();
        expect(
          await deliver(scope.outbox, finish("fresh"), {
            changes: [
              { key: "blocked", previous: null, value: { verified: true } },
            ],
            followUps: [{ id: "verified-follow-up", payload: {} }],
          }),
        ).toMatchObject({ kind: "recorded" });

        const row = store.outbox.facts(claim("inspect"))!.row!;
        const observation = {
          id: "inspection",
          row,
          disposition: "acknowledged" as const,
        };
        expect(store.outbox.reconcile(observation)).toBe("conflict");
        expect(store.run(epoch).outbox.reconcile(observation)).toBe("conflict");
        expect(scope.outbox.reconcile(observation)).toBe("recorded");
        expect(
          await deliver(scope.outbox, {
            ...claim("inspect"),
            kind: "reconcile",
            now: 11,
            generation: 1,
            inspectionId: observation.id,
          }),
        ).toMatchObject({ kind: "recorded" });

        // and: a legacy-wide pause cannot change the managed run's admission
        expect(store.outbox.setEnabled("candidate", false)).toBe("recorded");
        expect(store.outbox.facts(claim("active"))?.enabled).toBe(true);
        expect(store.outbox.facts(claim("legacy"))?.enabled).toBe(false);
      },
    );
    expect(newer.kind).toBe("completed");
    expect(store.outbox.state("candidate", first.runId, "blocked")).toEqual({
      verified: true,
    });
    expect(store.events(first.runId)).not.toContainEqual(
      expect.objectContaining({ id: "stale-follow-up" }),
    );
    expect(store.outbox.pending("candidate").map(({ id }) => id)).toEqual([
      "active",
      "other",
    ]);
    expect(store.claimSupervisor(first.runId, null)).toBeNull();
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await closed;
  }
});

it("rejects child dispatch when an admitted run has since been accepted", async () => {
  // given: the consumer has admitted the current epoch and an exact reserved lease
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "accepted-after-admission", ["pending"]);
  using ledger = openStorage(temp.home);
  const reserved = await withLocalRun(
    temp.home,
    owner.runId,
    async (scope, epoch) => {
      const now = Date.now();
      const command = {
        ...claim("pending"),
        leaseId: randomUUID(),
        now,
        until: now + 5000,
      };
      const binding = {
        handler: new URL("../../fixtures/workers/handler.ts", import.meta.url)
          .href,
        replay: "inspect",
        implementation: null,
      };
      expect(
        ledger.write((tx) =>
          tx.insert("local-delivery-lease", [owner.runId, command.leaseId], {
            ...binding,
            epoch,
            runId: owner.runId,
            planRef: owner.planRef,
            eventId: command.eventId,
            consumer: command.consumer,
            leaseId: command.leaseId,
            worker: command.worker,
            maxAttempts: 1,
          }),
        ),
      ).toBe("recorded");
      const lease = await deliver(scope.outbox, command);
      if (lease.kind !== "recorded") throw Error("fixture lease");
      const event = scope.outbox.facts(command)!.event;
      const child = fork(
        fileURLToPath(
          new URL(
            "../../../src/infrastructure/processes/consumer-entry.ts",
            import.meta.url,
          ),
        ),
        [],
        {
          execArgv: [
            "--import",
            fileURLToPath(
              new URL("../sqlite/resolve-typescript.mjs", import.meta.url),
            ),
          ],
          env: { FIXTURE_ROOT: temp.root },
          stdio: ["ignore", "ignore", "inherit", "ipc"],
        },
      );
      const closed = once(child, "close");
      try {
        const ready = once(child, "message");
        child.send({
          kind: "admit",
          epoch,
          home: temp.home,
          binding,
          environmentKeys: [],
        });
        expect((await Promise.race([ready, closed]))[0]).toEqual({
          kind: "ready",
          epoch,
        });

        // when: acceptance becomes visible between admission and the deliver command
        expect(seedAcceptedPhase(ledger, owner.runId)).toBe("recorded");
        child.send({
          kind: "deliver",
          epoch,
          job: {
            consumer: command.consumer,
            event,
            generation: lease.delivery.generation,
            leaseId: command.leaseId,
          },
        });

        // then: the consumer exits without entering the handler or changing the lease
        expect(await closed).toEqual([1, null]);
        expect(existsSync(join(temp.root, "candidate-pending-1"))).toBe(false);
        expect(scope.outbox.facts(command)?.row).toEqual(lease.delivery);
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await closed;
      }
    },
  );
  expect(reserved.kind).toBe("completed");
});
