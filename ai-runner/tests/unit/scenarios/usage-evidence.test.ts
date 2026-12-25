import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import {
  reserveAuthorized,
  type DeliveryReservationIntent,
} from "../../../src/domain/delivery/authorization.js";
import { reportExternalInventory } from "../../../src/domain/usage/accounting.js";
import { fixture, readyStep, scheduling } from "../delivery/fixtures.js";

type Report = Parameters<typeof reportExternalInventory>[0];
type Entry = Report["entries"][number];

function identity({
  runnerReceiptId: _receipt,
  chargeUsd: _amount,
  ...row
}: Entry) {
  return row;
}

it("joins independent planning and runner observations without admitting reported usage as authority", async () => {
  // given: a verified planning session and a separate runner execution receipt for one approved plan
  const command = fixture();
  const binding = {
    runId: command.state.runId,
    planningRevision: String(command.state.revision),
    approvedRef: command.planRef,
  };
  const planner: Entry = {
    ...binding,
    category: "planning",
    sessionId: "planner-session",
    segmentId: "planner-segment",
    attemptId: "planner-attempt",
    source: "owner-observation",
    start: 0,
    end: 10,
    chargeUsd: "2",
    runnerReceiptId: null,
  };
  const execution: Entry = {
    ...binding,
    category: "execution",
    sessionId: "execution-session",
    segmentId: "execution-segment",
    attemptId: "execution-attempt",
    source: "runner",
    start: 10,
    end: 20,
    chargeUsd: "3",
    runnerReceiptId: "execution-receipt",
  };
  const ledger = new Map([[execution.runnerReceiptId, execution]]);
  const evidence = {
    execution: (entry: Entry) =>
      isDeepStrictEqual(ledger.get(entry.runnerReceiptId), entry),
  };
  const report: Report = {
    verifiedPlans: [binding],
    inventory: [identity(planner), identity(execution)],
    entries: [planner, execution],
    coordinator: "absent",
    allIn: { start: 0, end: 20 },
    approvalToAcceptance: { start: 10, end: 20 },
  };

  // when: records are replayed or one actor has no trusted observation
  expect(
    reportExternalInventory(
      {
        ...report,
        entries: [
          planner,
          { ...planner, chargeUsd: "2.00" },
          execution,
          execution,
        ],
      },
      evidence,
    ),
  ).toMatchObject({
    kind: "reported",
    allInUsd: "5",
    planningUsd: "2",
    executionUsd: "3",
  });
  expect(
    reportExternalInventory({ ...report, entries: [execution] }, evidence),
  ).toMatchObject({
    kind: "reported",
    allInUsd: null,
    planningUsd: null,
    executionUsd: "3",
  });
  expect(
    reportExternalInventory({ ...report, coordinator: "unknown" }, evidence),
  ).toMatchObject({
    kind: "reported",
    allInUsd: null,
    planningUsd: "2",
    coordinationUsd: null,
  });

  // then: a wrong plan or an execution receipt reused by another run is refused
  const wrongPlan = { ...planner, approvedRef: "other-plan" };
  expect(
    reportExternalInventory(
      {
        ...report,
        inventory: [identity(wrongPlan), identity(execution)],
        entries: [wrongPlan, execution],
      },
      evidence,
    ),
  ).toEqual({ kind: "rejected" });
  const foreignBinding = {
    runId: "replacement",
    planningRevision: "1",
    approvedRef: "replacement-plan",
  };
  const foreign = {
    ...execution,
    ...foreignBinding,
    sessionId: "other-session",
    segmentId: "other-segment",
  };
  expect(
    reportExternalInventory(
      {
        ...report,
        verifiedPlans: [binding, foreignBinding],
        inventory: [identity(planner), identity(execution), identity(foreign)],
        entries: [planner, execution, foreign],
      },
      evidence,
    ),
  ).toEqual({ kind: "rejected" });
  expect(
    reportExternalInventory(
      {
        ...report,
        entries: [planner, { ...execution, chargeUsd: "0" }],
      },
      evidence,
    ),
  ).toEqual({ kind: "rejected" });

  // given: the reservation ledger independently records spending below the approved cap
  const spending = "4";
  const admitted = { ...command, spentUsd: spending };
  const reservations: DeliveryReservationIntent[] = [];
  const port = {
    step: readyStep(),
    schedule: () => scheduling(),
    activeEffects: () => [],
    async apply(intent: DeliveryReservationIntent) {
      if (
        !isDeepStrictEqual(intent.authority, admitted.authority) ||
        intent.spentUsd !== spending
      )
        return { kind: "conflict" as const };
      reservations.push(intent);
      return { kind: "recorded" as const };
    },
  };

  // when: only the authority proof becomes a reported planning session ID
  expect(
    await reserveAuthorized(
      {
        ...admitted,
        authority: { ...admitted.authority, proofId: planner.sessionId },
      },
      port,
    ),
  ).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(reservations).toEqual([]);

  // and: valid authority cannot reserve against an invented spending balance
  expect(await reserveAuthorized({ ...admitted, spentUsd: "0" }, port)).toEqual(
    {
      kind: "rejected",
      reason: "state-conflict",
    },
  );
  expect(reservations).toEqual([]);

  // then: authenticated authority and the recorded balance reserve exactly once
  expect(await reserveAuthorized(admitted, port)).toMatchObject({
    kind: "reserved",
    attemptId: admitted.attemptId,
  });
  expect(reservations).toMatchObject([
    {
      attemptId: admitted.attemptId,
      authority: admitted.authority,
      spentUsd: spending,
    },
  ]);

  // and: the exact cap pauses even when the reservation port would write
  const exhausted = command.state.history[0]!.profile.limits.budgetUsd;
  const applyAtCap = vi.fn(async () => ({ kind: "recorded" as const }));
  expect(
    await reserveAuthorized(
      { ...admitted, spentUsd: exhausted },
      { ...port, apply: applyAtCap },
    ),
  ).toEqual({ kind: "paused", reason: "budget-exhausted" });
  expect(applyAtCap).not.toHaveBeenCalled();
});
