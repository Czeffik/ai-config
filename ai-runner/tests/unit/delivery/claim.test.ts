import { expect, it, vi } from "vitest";
import {
  registerClaim,
  type ClaimPort,
} from "../../../src/domain/delivery/claim.js";
import { digest, h0, workflowFixture, integrationLookup } from "./fixtures.js";
it("registers the owned claim and rejects stale generation, path, head or authority", async () => {
  const { approved, planRef, input, c, hc } = workflowFixture();
  const claim = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    observedHead: hc,
    links: [c],
    cardId: "A",
    attemptId: "A-attempt",
    claimId: "claim",
    generation: 2,
    observedGeneration: 2,
    path: "/worker",
    observedPath: "/worker",
    phase: "pending",
    uncertain: false,
  };
  const reservation = {
    runId: "run",
    planRef,
    cardId: "A",
    role: "implementer",
    step: "implementer",
    scope: "card",
    attemptId: claim.attemptId,
    claimId: claim.claimId,
    generation: 2,
    path: claim.path,
    head: hc,
    status: "pending",
  };
  const workerReservation = () => reservation;
  const apply = vi.fn<ClaimPort["apply"]>(async () => ({ kind: "recorded" }));
  expect(
    (
      await registerClaim(claim, {
        apply,
        workerReservation,
        ...integrationLookup(c),
      })
    ).kind,
  ).toBe("registered");
  for (const change of [
    { observedGeneration: 1 },
    { observedPath: "/other" },
    { observedHead: h0 },
    { authority: { ...claim.authority, actor: "other" } },
    { phase: "registered" },
  ])
    expect(
      (
        await registerClaim(
          { ...claim, ...change },
          { apply, workerReservation, ...integrationLookup(c) },
        )
      ).kind,
    ).toBe("rejected");
  // when: caller observations agree but the durable reservation differs
  for (const change of [
    { scope: "stage" },
    { role: "reviewer" },
    { generation: 1 },
    { head: h0 },
    { cardId: "C" },
    { attemptId: "other" },
    { claimId: "other" },
    { path: "/other" },
    { status: "registered" },
  ]) {
    expect(
      (
        await registerClaim(claim, {
          apply,
          ...integrationLookup(c),
          workerReservation: () => ({ ...reservation, ...change }),
        })
      ).kind,
    ).toBe("rejected");
  }
  expect(apply).toHaveBeenCalledOnce();
  expect(
    (
      await registerClaim(claim, {
        workerReservation,
        apply: async () => ({ kind: "conflict" }),
        ...integrationLookup(c),
      })
    ).kind,
  ).toBe("rejected");
});
