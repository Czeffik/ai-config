import { expect, it, vi } from "vitest";
import {
  reserveFakeNotification,
  finishFakeNotification,
  type NotificationPort,
} from "../../../src/domain/delivery/notifications.js";
import { fixture } from "./fixtures.js";
it("bounds fake notifications per generation and drain without answering the question", async () => {
  const plan = fixture();
  const apply = vi.fn<NotificationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  const input = {
    state: plan.state,
    digest: plan.digest,
    planRef: plan.planRef,
    operator: plan.operator,
    authority: plan.authority,
    expectedVersion: 3,
    question: { id: "q", generation: 1, text: "Which behavior?", open: true },
    generation: 1,
    attemptId: "notify-2",
    eventId: "notify-event",
    drainId: "drain-2",
    priorDrains: ["drain-1"],
    attempts: [{ id: "notify-1", result: "failed" }],
  };
  let snapshot = {
    question: input.question,
    attempts: input.attempts,
    priorDrains: input.priorDrains,
  };
  const notification = () => snapshot;
  const fakeDelivery = () => null;
  expect(
    await reserveFakeNotification(input, { apply, notification, fakeDelivery }),
  ).toMatchObject({
    kind: "reserved",
    notice: "fake-only",
  });
  expect(apply.mock.calls[0]![0].question.open).toBe(true);
  for (const change of [
    { generation: 2 },
    { drainId: "drain-1" },
    { attempts: [{ id: "notify-1", result: "uncertain" }] },
    {
      attempts: [
        { id: "n1", result: "failed" },
        { id: "n2", result: "failed" },
      ],
    },
    { question: { ...input.question, open: false } },
  ])
    expect(
      (
        await reserveFakeNotification(
          { ...input, ...change },
          { apply, notification, fakeDelivery },
        )
      ).kind,
    ).not.toBe("reserved");
  expect(apply).toHaveBeenCalledOnce();
  snapshot = {
    question: input.question,
    attempts: [...input.attempts, { id: "notify-2", result: "uncertain" }],
    priorDrains: [...input.priorDrains, "drain-2"],
  };
  expect(
    await finishFakeNotification(
      { ...input, ...snapshot, result: "delivered" },
      {
        apply,
        notification,
        fakeDelivery: () => ({
          kind: "fake-receipt",
          runId: "run",
          planRef: plan.planRef,
          question: input.question,
          attemptId: input.attemptId,
        }),
      },
    ),
  ).toMatchObject({ kind: "recorded", notice: "fake-only" });
  expect(apply.mock.calls[1]![0].question.open).toBe(true);
});
it("retries a known fake delivery failure on a later drain and preserves the question", async () => {
  const plan = fixture();
  let version = 0;
  const attempts: Array<{
    id: string;
    result: "failed" | "delivered" | "uncertain";
  }> = [];
  const drains: string[] = [];
  let questionOpen = true;
  let delivery: unknown = null;
  const port: NotificationPort = {
    fakeDelivery: () => delivery,
    notification: () => ({
      question: { id: "q", generation: 1, text: "Policy?", open: questionOpen },
      attempts: structuredClone(attempts),
      priorDrains: [...drains],
    }),
    apply: async (intent) => {
      if (
        intent.expectedVersion !== version ||
        !questionOpen ||
        JSON.stringify(intent.attempts) !== JSON.stringify(attempts) ||
        JSON.stringify(intent.priorDrains) !== JSON.stringify(drains)
      )
        return { kind: "conflict" };
      if (intent.action === "reserve") {
        if (
          attempts.some((item) => item.id === intent.attemptId) ||
          drains.includes(intent.drainId)
        )
          return { kind: "conflict" };
        attempts.push({ id: intent.attemptId, result: "uncertain" });
        drains.push(intent.drainId);
      } else {
        const pending = attempts.find(
          (item) => item.id === intent.attemptId && item.result === "uncertain",
        );
        if (!pending || !intent.result) return { kind: "conflict" };
        pending.result = intent.result;
      }
      version++;
      return { kind: "recorded" };
    },
  };
  const input = (attemptId: string, drainId: string) => ({
    state: plan.state,
    digest: plan.digest,
    planRef: plan.planRef,
    operator: plan.operator,
    authority: plan.authority,
    expectedVersion: version,
    question: { id: "q", generation: 1, text: "Policy?", open: questionOpen },
    generation: 1,
    attemptId,
    eventId: `event-${version}`,
    drainId,
    priorDrains: [...drains],
    attempts: structuredClone(attempts),
  });
  expect(
    (
      await reserveFakeNotification(
        {
          ...input("fake", "drain-fake"),
          attempts: [{ id: "invented", result: "delivered" }],
        },
        port,
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (await reserveFakeNotification(input("one", "drain-1"), port)).kind,
  ).toBe("reserved");
  expect(
    (
      await reserveFakeNotification(input("two", "drain-2"), {
        ...port,
        fakeDelivery: () => undefined,
      })
    ).kind,
  ).toBe("paused");
  expect(
    (
      await finishFakeNotification(
        { ...input("one", "drain-1"), result: "failed" },
        port,
      )
    ).kind,
  ).toBe("recorded");
  expect(
    (await reserveFakeNotification(input("two", "drain-1"), port)).kind,
  ).toBe("rejected");
  expect(
    (await reserveFakeNotification(input("two", "drain-2"), port)).kind,
  ).toBe("reserved");
  delivery = {
    kind: "fake-receipt",
    runId: "run",
    planRef: plan.planRef,
    question: input("two", "drain-2").question,
    attemptId: "two",
  };
  expect(
    (
      await finishFakeNotification(
        { ...input("two", "drain-2"), result: "delivered" },
        port,
      )
    ).kind,
  ).toBe("recorded");
  expect(
    (await reserveFakeNotification(input("three", "drain-3"), port)).kind,
  ).toBe("delivered");
  expect(questionOpen).toBe(true);
  expect(attempts).toEqual([
    { id: "one", result: "failed" },
    { id: "two", result: "delivered" },
  ]);
});

it("restarts only from a durable same-generation fake receipt without another delivery", async () => {
  // given: a crash between the fake receiver and finalization
  const p = fixture();
  const question = { id: "q", generation: 1, text: "Policy?", open: true };
  const attempts = [{ id: "one", result: "uncertain" }],
    priorDrains = ["d1"];
  const receipt = {
    kind: "fake-receipt",
    runId: "run",
    planRef: p.planRef,
    question,
    attemptId: "one",
  };
  const deliveries = new Map<string, typeof receipt>();
  const receive = (entry: typeof receipt) => {
    const key = [
      entry.runId,
      entry.question.id,
      entry.question.generation,
    ].join("/");
    if (!deliveries.has(key)) deliveries.set(key, entry);
    return deliveries.get(key);
  };
  receive(receipt);
  const snapshot = () => ({ question, attempts, priorDrains });
  const input = {
    state: p.state,
    digest: p.digest,
    planRef: p.planRef,
    operator: p.operator,
    authority: p.authority,
    expectedVersion: 4,
    generation: 1,
    eventId: "e",
    drainId: "d2",
    attemptId: "two",
    ...snapshot(),
  };
  const apply = vi.fn<NotificationPort["apply"]>(async (intent) => {
    if (intent.action === "reserve") {
      expect(intent.priorDelivery).toEqual(receipt);
      expect(
        receive({
          ...receipt,
          question: intent.question,
          attemptId: intent.attemptId,
        }),
      ).toBe(receipt);
      attempts.push({ id: intent.attemptId, result: "uncertain" });
      priorDrains.push(intent.drainId);
    } else attempts[1]!.result = intent.result!;
    return { kind: "recorded" };
  });
  const port = {
    notification: snapshot,
    apply,
    fakeDelivery: (runId: string, id: string, generation: number) =>
      deliveries.get([runId, id, generation].join("/")),
  };
  // when: a foreign receipt or unproven effect is offered
  for (const prior of [
    undefined,
    { ...receipt, kind: "external" },
    { ...receipt, attemptId: "other" },
    { ...receipt, question: { ...question, generation: 2 } },
  ])
    expect(
      (
        await reserveFakeNotification(input, {
          ...port,
          fakeDelivery: () => prior,
        })
      ).kind,
    ).toBe("paused");
  expect(apply).not.toHaveBeenCalled();
  // then: retry under the same generation key, consuming a second bounded attempt
  expect((await reserveFakeNotification(input, port)).kind).toBe("reserved");
  expect(
    (
      await reserveFakeNotification(
        { ...input, attemptId: "three", drainId: "d3" },
        port,
      )
    ).kind,
  ).toBe("rejected");
  // when: an unverified second outcome or late failure conflicts with an existing delivery
  expect(
    (await finishFakeNotification({ ...input, result: "failed" }, port)).kind,
  ).toBe("rejected");
  expect(
    (
      await finishFakeNotification(
        { ...input, result: "delivered" },
        { ...port, fakeDelivery: () => null },
      )
    ).kind,
  ).toBe("paused");
  expect(
    (
      await finishFakeNotification(
        { ...input, result: "delivered", eventId: "e2", expectedVersion: 5 },
        port,
      )
    ).kind,
  ).toBe("recorded");
  expect(deliveries.size).toBe(1);
  expect(attempts).toEqual([
    { id: "one", result: "uncertain" },
    { id: "two", result: "delivered" },
  ]);
  expect((await reserveFakeNotification(input, port)).kind).toBe("delivered");
  expect(apply).toHaveBeenCalledTimes(2);
});

it("restarts before a proven absent fake effect and requires a matching delivery at finish", async () => {
  // given: a bounded durable reservation crashed before the generation row existed
  const p = fixture();
  const question = { id: "q", generation: 1, text: "Policy?", open: true };
  const attempts = [{ id: "one", result: "uncertain" }],
    priorDrains = ["d1"];
  const receipt = {
    kind: "fake-receipt",
    runId: "run",
    planRef: p.planRef,
    question,
    attemptId: "two",
  };
  const snapshot = () => ({ question, attempts, priorDrains });
  const input = {
    state: p.state,
    digest: p.digest,
    planRef: p.planRef,
    operator: p.operator,
    authority: p.authority,
    expectedVersion: 4,
    generation: 1,
    eventId: "e",
    drainId: "d2",
    attemptId: "two",
    ...snapshot(),
  };
  const apply = vi.fn<NotificationPort["apply"]>(async (intent) => {
    if (intent.action === "reserve") {
      expect(intent.priorDelivery).toBeNull();
      attempts.push({ id: intent.attemptId, result: "uncertain" });
      priorDrains.push(intent.drainId);
    } else {
      expect(intent.priorDelivery).toEqual(receipt);
      attempts[1]!.result = intent.result!;
    }
    return { kind: "recorded" };
  });
  const port = { notification: snapshot, apply, fakeDelivery: () => null };
  // when: absent, unavailable or mismatched generation evidence is supplied for one attempt
  const single = {
    ...input,
    drainId: "d1",
    attemptId: "one",
    result: "delivered",
  };
  for (const observed of [
    null,
    undefined,
    receipt,
    { ...receipt, attemptId: "one", planRef: "other" },
    { ...receipt, attemptId: "one", question: { ...question, text: "other" } },
  ])
    expect(
      (
        await finishFakeNotification(single, {
          ...port,
          fakeDelivery: () => observed,
        })
      ).kind,
    ).not.toBe("recorded");
  expect(
    (
      await reserveFakeNotification(input, {
        ...port,
        fakeDelivery: () => undefined,
      })
    ).kind,
  ).toBe("paused");
  const short = { ...snapshot(), priorDrains: [] };
  expect(
    (
      await reserveFakeNotification(
        { ...input, ...short },
        { ...port, notification: () => short },
      )
    ).kind,
  ).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
  // A concurrent fake delivery invalidates the previously observed absence.
  const raced = vi.fn<NotificationPort["apply"]>(async (intent) => {
    const newlyDelivered = { ...receipt, attemptId: "one" };
    return {
      kind:
        intent.priorDelivery?.attemptId === newlyDelivered.attemptId
          ? "recorded"
          : "conflict",
    };
  });
  expect(
    (await reserveFakeNotification(input, { ...port, apply: raced })).kind,
  ).toBe("rejected");
  expect(raced).toHaveBeenCalledOnce();
  expect(attempts).toHaveLength(1);
  // then: only trusted absence allows the second reservation, followed by one delivery
  expect((await reserveFakeNotification(input, port)).kind).toBe("reserved");
  const finish = {
    ...input,
    result: "delivered",
    eventId: "e2",
    expectedVersion: 5,
  };
  expect((await finishFakeNotification(finish, port)).kind).toBe("paused");
  expect(
    (
      await finishFakeNotification(
        { ...finish, drainId: "d1" },
        { ...port, fakeDelivery: () => receipt },
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await finishFakeNotification(finish, {
        ...port,
        fakeDelivery: () => receipt,
      })
    ).kind,
  ).toBe("recorded");
  expect(apply).toHaveBeenCalledTimes(2);
  expect(attempts.map((row) => row.result)).toEqual(["uncertain", "delivered"]);
});
