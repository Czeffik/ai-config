import { expect, it } from "vitest";
import { answerAndReplan } from "../../../src/domain/delivery/answers.js";
import { sqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { writeRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { questions } from "../../../src/infrastructure/sqlite/questions.js";
import {
  openStorage,
  type Transaction,
} from "../../../src/infrastructure/sqlite/storage.js";
import { approvedRun, temporaryHome } from "./fixtures.js";

it.each(["direct", "supervised"])(
  "rolls back a %s async write and refuses its continuation",
  async (path) => {
    // given: a writer with current supervisor authority and an independent observer
    using temp = temporaryHome();
    using store = openStorage(temp.home);
    using observer = openStorage(temp.home);
    const { fence } = await approvedRun(sqliteRunner(store));
    const write = (change: (tx: Transaction) => void) =>
      path === "direct"
        ? store.write(change)
        : writeRun(store, fence, fence.runId, change);
    let continuation: Promise<void> | undefined;

    // when: a write returns work scheduled for after callback exit
    expect
      .soft(() =>
        write((tx) => {
          tx.insert("receipt", ["before"], 1);
          continuation = Promise.resolve().then(() =>
            tx.insert("receipt", ["after"], 2),
          );
          return continuation;
        }),
      )
      .toThrow("A SQLite transaction must complete synchronously");

    // then: neither part commits and the connection still accepts fresh work
    await expect
      .soft(continuation)
      .rejects.toThrow("The SQLite write has ended");
    expect(observer.read((tx) => tx.all("receipt"))).toEqual([]);
    expect(write((tx) => tx.insert("receipt", ["fresh"], 3))).toBe("recorded");
    expect(observer.read((tx) => tx.all("receipt"))).toEqual([3]);
  },
);

it.each(["commit", "conflict", "failure"])(
  "expires captured transaction methods after %s even during a new write",
  (exit) => {
    // given: a reader whose point lookup remains usable across writes
    using temp = temporaryHome();
    using store = openStorage(temp.home);
    const lookup = store.read(
      (reader) => () => reader.get("state", ["current"]),
    );
    let prior!: Transaction;
    const failure = new Error("interrupted");

    // when: a callback captures methods before completing or rolling back
    const action = () =>
      store.write((tx) => {
        prior = { ...tx };
        tx.insert("event", ["one"], 1);
        if (exit === "conflict") tx.insert("event", ["one"], 2);
        if (exit === "failure") throw failure;
      });
    if (exit === "failure") expect(action).toThrow(failure);
    else expect(action()).toBe(exit === "commit" ? "recorded" : "conflict");

    // then: the previous transaction cannot read or change the next transaction
    expect(
      store.write((tx) => {
        tx.put("state", ["current"], "fresh");
        const ended = "The SQLite write has ended";
        expect(() => prior.get("state", ["current"])).toThrow(ended);
        expect(() => prior.all("state")).toThrow(ended);
        expect(() => prior.expect("state", ["current"], "fresh")).toThrow(
          ended,
        );
        expect(() => prior.insert("state", ["late"], 2)).toThrow(ended);
        expect(() => prior.put("state", ["current"], "stale")).toThrow(ended);
        expect(() => prior.delete("state", ["current"])).toThrow(ended);
      }),
    ).toBe("recorded");
    expect(lookup()).toBe("fresh");
    expect(store.read((tx) => tx.all("event"))).toEqual(
      exit === "commit" ? [1] : [],
    );
  },
);

it("rolls back the answer and event when its receipt callback returns a promise", async () => {
  // given: an approved run with an open question and a delayed receipt
  using temp = temporaryHome();
  using store = openStorage(temp.home);
  const runner = sqliteRunner(store);
  const { f, owner, fence } = await approvedRun(runner);
  const question = {
    id: "policy",
    generation: 1,
    text: "Which behavior?",
    affectedCards: [f.cardId],
    askedAt: "2026-01-01T00:02:00Z",
    answer: null,
  };
  const key = [owner.runId, owner.planRef, question.id];
  store.write((tx) => {
    tx.insert("question-generation", key, question.generation);
    tx.insert("execution-question", [...key, question.generation], question);
  });
  const before = runner.readRun(owner.runId)!;
  const events = runner.events(owner.runId);
  const port = questions(store, fence, async (tx) => {
    await Promise.resolve();
    tx.insert("receipt", key, "late");
  });

  // when: a valid clarification reaches the asynchronous receipt callback
  const result = answerAndReplan(
    {
      state: before.state,
      digest: f.digest,
      planRef: owner.planRef,
      operator: f.operator,
      authority: f.authority,
      expectedVersion: before.version,
      observedHead: f.observedHead,
      links: [],
      workerEffects: [],
      question,
      generation: 1,
      answer: "Keep it",
      answerKind: "clarification",
      eventId: "answered",
      at: "2026-01-01T00:03:00Z",
    },
    port.answer,
  );

  // then: no answer, event or late receipt survives
  await expect(result).rejects.toThrow(
    "A SQLite transaction must complete synchronously",
  );
  expect(port.pending(owner)).toEqual([question]);
  expect(runner.readRun(owner.runId)).toEqual(before);
  expect(runner.events(owner.runId)).toEqual(events);
  expect(store.read((tx) => tx.get("receipt", key))).toBeNull();
});

it("exposes only lookup methods to a long-lived reader", () => {
  // given: an ordinary lookup retained across two writes
  using temp = temporaryHome();
  using store = openStorage(temp.home);
  const reader = store.read((tx) => tx);

  // when: the same connection changes the value
  store.write((tx) => tx.put("state", ["current"], 1));
  const first = reader.get("state", ["current"]);
  store.write((tx) => tx.put("state", ["current"], 2));

  // then: fresh values remain visible without leaking unguarded write methods
  expect(first).toBe(1);
  expect(reader.get("state", ["current"])).toBe(2);
  expect(reader).not.toHaveProperty("insert");
  expect(reader).not.toHaveProperty("put");
  expect(reader).not.toHaveProperty("delete");
});
