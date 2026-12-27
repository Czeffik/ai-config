import { expect, it } from "vitest";
import {
  reserveStart,
  type ReservationPort,
} from "../../../src/domain/delivery/reservation.js";
import type { DeliveryReservationIntent } from "../../../src/domain/delivery/authorization.js";
import { fixture, h1, readyStep, scheduling } from "./fixtures.js";

it("reserves the final allowed start and rejects each stale or unsafe observation", async () => {
  // given: an approved plan and a trusted atomic port
  const input = { ...fixture(), started: 6 };
  const writes: DeliveryReservationIntent[] = [];
  const port: ReservationPort = {
    activeEffects: () => [],
    schedule: () => scheduling(),
    step: readyStep(),
    async apply(intent) {
      writes.push(intent);
      return { kind: "recorded" };
    },
  };
  // when: the final allowed start is requested
  expect((await reserveStart(input, port)).kind).toBe("reserved");
  // then: only that start requests a write
  for (const change of [
    { started: 7 },
    { uncertain: true },
    { observedHead: h1 },
    { authority: { ...input.authority, actor: "other" } },
  ]) {
    expect(
      await reserveStart({ ...input, ...change }, port),
      JSON.stringify(change),
    ).toEqual({ kind: "rejected", reason: "invalid-state" });
  }
  expect(await reserveStart({ ...input, phase: "ready" }, port)).toEqual({
    kind: "rejected",
    reason: "invalid-command",
  });
  expect(writes).toMatchObject([{ started: 6, attemptId: input.attemptId }]);
  // when: another caller has already won the final slot
  const conflict = await reserveStart(input, {
    ...port,
    async apply(intent) {
      writes.push(intent);
      return { kind: "conflict" };
    },
  });
  // then: the store conflict grants no additional reservation
  expect(conflict).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(writes).toHaveLength(2);
});
