import { expect, it } from "vitest";
import { recordDelivery } from "../../../src/domain/coordination/delivery.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { seedRun } from "../../fixtures/workers/run.js";
import { temporaryHome } from "./fixtures.js";

it("resumes pending deliveries for the exact run, plan and consumer in publication order", async () => {
  // given: two runs share a store and one candidate has been acknowledged
  using temp = temporaryHome();
  const first = seedRun(temp.home, "run", ["z", "done", "a"]);
  const second = seedRun(temp.home, "run-next", ["other"]);
  {
    using store = openSqliteRunner(temp.home);
    const box = store.outbox;
    const claim = {
      kind: "claim" as const,
      consumer: "candidate" as const,
      eventId: "done",
      worker: "worker",
      leaseId: "lease",
      now: 1,
      until: 10,
    };
    const finish = {
      ...claim,
      kind: "finish" as const,
      generation: 1,
      outcome: "acknowledged" as const,
      now: 2,
    };
    for (const command of [claim, finish]) {
      expect(
        await recordDelivery(command, box.facts(command)!, box.port(command)),
      ).toMatchObject({ kind: "recorded" });
    }
  }

  // when: a fresh connection reads the original obligations without republishing
  using reopened = openSqliteRunner(temp.home);
  const box = reopened.outbox;
  const ids = (events: ReturnType<typeof box.pending>) =>
    events.map((event) => event.id);

  // then: acknowledgement affects only that consumer and scope never changes the global view
  expect(ids(box.pending("candidate", first))).toEqual(["z", "a"]);
  expect(ids(box.pending("usage", first))).toEqual(["z", "done", "a"]);
  expect(ids(box.pending("candidate", second))).toEqual(["other"]);
  expect(box.pending("candidate", { ...first, planRef: "previous" })).toEqual(
    [],
  );
  expect(box.pending("candidate", { ...first, runId: "absent" })).toEqual([]);
  expect(ids(box.pending("candidate")).sort()).toEqual(["a", "other", "z"]);
});
