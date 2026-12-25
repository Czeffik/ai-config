import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { reserveStart } from "../../../src/domain/delivery/reservation.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { approvedRun, temporaryHome } from "./fixtures.js";

it("one of two processes reserves a role and leaves unrelated writes available during the wait", async () => {
  // given: two real processes with independent connections and one eligible step
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const { f, initial, fence, scope } = await approvedRun(store);
  const children = ["attempt-first", "attempt-second"].map((id) =>
    fork(
      fileURLToPath(new URL("./reserve-process.ts", import.meta.url)),
      [temp.home, JSON.stringify(fence), id],
      {
        execArgv: [
          "--import",
          fileURLToPath(new URL("./resolve-typescript.mjs", import.meta.url)),
        ],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    ),
  );
  try {
    expect(
      await Promise.all(
        children.map(async (child) => (await once(child, "message"))[0]),
      ),
    ).toEqual(["open", "open"]);
    // when: both workers race and the winner stays alive with its connection open
    const waiting = Promise.all(
      children.map(async (child) => (await once(child, "message"))[0]),
    );
    for (const child of children) child.send("prepare");
    expect(await waiting).toEqual(["ready", "ready"]);
    const results = Promise.all(
      children.map(async (child) => (await once(child, "message"))[0]),
    );
    for (const child of children) child.send("reserve");
    const outcomes = (await results).flat() as {
      kind: string;
      attemptId?: string;
    }[];
    // then: exactly one reserves, a different run can write and a repeated start keeps the budget
    expect(outcomes).toContainEqual({
      kind: "rejected",
      reason: "state-conflict",
    });
    expect(outcomes.filter(({ kind }) => kind === "reserved")).toHaveLength(1);
    expect(store.registerRun({ ...initial, runId: "unrelated" })).toBe(
      "recorded",
    );
    expect(store.readRun(initial.runId)).toMatchObject({
      sessionsStarted: 1,
      version: 4,
    });
    expect(
      await reserveStart(
        { ...f, expectedVersion: 4, attemptId: "replacement" },
        scope.reservations,
      ),
    ).toMatchObject({ kind: "paused" });
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
      }),
    );
  }
  // and: reopening after crash preserves the original reservation and counters
  using reopened = openSqliteRunner(temp.home);
  expect(reopened.readRun(initial.runId)).toMatchObject({
    sessionsStarted: 1,
    version: 4,
  });
  const previous = reopened.currentSupervisor(initial.runId);
  expect(previous).toEqual(fence);
  const resumed = reopened.claimSupervisor(initial.runId, previous)!;
  expect(resumed).not.toEqual(fence);
  expect(
    reopened
      .run(resumed)
      .reservations.step?.(
        initial.runId,
        f.planRef,
        "implementer",
        "card",
        f.cardId,
      ),
  ).toMatchObject({
    status: "reserved",
  });
});
