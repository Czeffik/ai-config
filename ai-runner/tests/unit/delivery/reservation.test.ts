import { readyStep, scheduling } from "./fixtures.js";
import { expect, it, vi } from "vitest";
import {
  reserveStart,
  type ReservationPort,
} from "../../../src/domain/delivery/reservation.js";
import { fixture, h1 } from "./fixtures.js";
it("reserves the final allowed start and rejects each stale or unsafe observation", async () => {
  // given: an approved plan and a trusted atomic port
  const input = { ...fixture(), started: 6 };
  const apply = vi.fn<ReservationPort["apply"]>(async () => ({
    kind: "recorded",
  }));
  // when: the final allowed start is requested
  expect(
    (
      await reserveStart(input, {
        apply,
        activeEffects: () => [],
        schedule: () => scheduling(),
        step: readyStep(),
      })
    ).kind,
  ).toBe("reserved");
  // then: a changed observation cannot reserve another start
  for (const change of [
    { started: 7 },
    { uncertain: true },
    { observedHead: h1 },
    { phase: "ready" },
    { authority: { ...input.authority, actor: "other" } },
  ])
    expect(
      (
        await reserveStart(
          { ...input, ...change },
          {
            apply,
            activeEffects: () => [],
            schedule: () => scheduling(),
            step: readyStep(),
          },
        )
      ).kind,
    ).not.toBe("reserved");
  expect(apply).toHaveBeenCalledOnce();
  expect(
    (
      await reserveStart(input, {
        apply: async () => ({ kind: "conflict" }),
        activeEffects: () => [],
        schedule: () => scheduling(),
        step: readyStep(),
      })
    ).kind,
  ).toBe("rejected");
});
