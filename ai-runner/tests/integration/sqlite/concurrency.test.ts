import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { reserveStart } from "../../../src/domain/delivery/reservation.js";
import {
  openSqliteRunner,
  type Supervisor,
} from "../../../src/infrastructure/sqlite/index.js";
import { forkFixture } from "../../fixtures/workers/child.js";
import { approvedRun, temporaryHome } from "./fixtures.js";

function reservationProcess(home: string, fence: Supervisor, id: string) {
  return forkFixture<
    "open" | "ready" | Awaited<ReturnType<typeof reserveStart>>,
    "prepare" | "reserve"
  >(
    new URL("./reserve-process.ts", import.meta.url),
    [home, JSON.stringify(fence), id],
    {
      execArgv: [
        "--import",
        fileURLToPath(new URL("./resolve-typescript.mjs", import.meta.url)),
      ],
      env: {},
      timeout: 4000,
    },
  );
}

it("one of two processes reserves a role and leaves unrelated writes available during the wait", async () => {
  // given: two real processes with independent connections and one eligible step
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const { f, initial, fence, scope } = await approvedRun(store);
  {
    await using first = reservationProcess(temp.home, fence, "attempt-first");
    await using second = reservationProcess(temp.home, fence, "attempt-second");
    const both = (command?: "prepare" | "reserve") =>
      Promise.all([first.receive(command), second.receive(command)]);
    expect(await both()).toEqual(["open", "open"]);
    // when: both workers race and the winner stays alive with its connection open
    expect(await both("prepare")).toEqual(["ready", "ready"]);
    const outcomes = await both("reserve");
    // then: exactly one reserves, a different run can write and a repeated start keeps the budget
    expect(outcomes).toContainEqual({
      kind: "rejected",
      reason: "state-conflict",
    });
    expect(
      outcomes.filter(
        (result) => typeof result === "object" && result.kind === "reserved",
      ),
    ).toHaveLength(1);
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
