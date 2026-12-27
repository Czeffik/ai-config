import { expect, it, vi } from "vitest";
import {
  authorizeRelayDispatch,
  type RelayDispatchIntent,
  type RelayDispatchPort,
} from "../../../src/domain/delivery/relay-admission.js";
import {
  runtimeDigest,
  validRelayAuthorization,
} from "../../fixtures/runtime-contracts.js";

const issuedAt = Date.parse("2026-12-27T15:00:00.000Z");
const now = issuedAt + 1_000;

function fixture(purpose: "draft-review" | "execution" = "draft-review") {
  const valid = validRelayAuthorization();
  const binding =
    purpose === "draft-review"
      ? valid.attempt.binding
      : { ...valid.attempt.binding, purpose, role: "implementer" as const };
  const authorization = {
    ...valid,
    attempt: { ...valid.attempt, binding },
    spending: { ...valid.spending, binding },
  };
  return {
    command: {
      action: "dispatch",
      authorization,
      requestId: authorization.spending.requestId,
      requestDigest: authorization.spending.requestDigest,
    },
    snapshot: {
      observedAtMs: now,
      expectedVersion: 4,
      revision: 1,
      ownerId: "owner-1",
      runId: "run-1",
      verifiedAttempt: authorization.attempt,
      authenticatedCapabilityId: authorization.attempt.capability.id,
      hold: {
        ownerId: "owner-1",
        revision: 1,
        authorization,
        leaseExpiresAtMs: issuedAt + 50_000,
        consumedAtMs: null as number | null,
      },
      deadlineMs: issuedAt + 40_000,
      unresolvedEffects: false,
      consumer: { otherActive: 0, limit: 1 },
      sessions: { otherUsed: 2, limit: 3 },
      billing: {
        kind: "qualified",
        source: authorization.attempt.approval.billingPolicy.pricingSource,
      },
      accounting: {
        draft: { settledUsd: "0", otherOpenHoldsUsd: "0" },
        execution: { settledUsd: "0", otherOpenHoldsUsd: "0" },
      },
    },
  };
}

function atomicPort(expectedVersion = 4) {
  const receipts: RelayDispatchIntent["receipt"][] = [];
  let version = expectedVersion;
  const consume = vi.fn<RelayDispatchPort["consume"]>(async (intent) => {
    if (
      version !== intent.expected.expectedVersion ||
      receipts.some(
        (prior) =>
          prior.runId === intent.receipt.runId &&
          (prior.authorizationId === intent.receipt.authorizationId ||
            (prior.attemptId === intent.receipt.attemptId &&
              prior.requestId === intent.receipt.requestId)),
      )
    )
      return { kind: "conflict" };
    version++;
    receipts.push(intent.receipt);
    return { kind: "recorded" };
  });
  return { consume, receipts };
}

it("consumes the exact current hold and returns an immutable one-shot authorization", async () => {
  // given: the last consumer and session slot are reserved for this attempt
  const { command, snapshot } = fixture();
  const original = structuredClone({ command, snapshot });
  const port = atomicPort();

  // when: the verified request reaches dispatch
  const result = await authorizeRelayDispatch(command, snapshot, port);

  // then: only the returned authorization can be used to send
  const receipt = {
    runId: "run-1",
    planRef: runtimeDigest("4"),
    attemptId: "attempt-1",
    authorizationId: "spending-reservation-1",
    requestId: "request-1",
    revision: 1,
    consumedAtMs: now,
  };
  expect(result).toEqual({ kind: "authorized", receipt });
  expect(port.consume).toHaveBeenCalledExactlyOnceWith({
    expected: original.snapshot,
    receipt,
  });
  expect(port.receipts).toEqual([receipt]);
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(port.receipts[0])).toBe(true);
  const intent = port.consume.mock.calls[0]?.[0];
  expect(Object.isFrozen(intent?.expected.hold.authorization.attempt)).toBe(
    true,
  );
  expect({ command, snapshot }).toEqual(original);
  expect(Object.isFrozen(snapshot.hold)).toBe(false);
});

it("returns the original receipt for an exact replay and rejects conflicting reuse", async () => {
  // given: the request was consumed before lease expiry and no outcome is known
  const { command, snapshot } = fixture();
  const port = atomicPort();
  const first = await authorizeRelayDispatch(command, snapshot, port);
  const resumed = {
    ...snapshot,
    observedAtMs: issuedAt + 60_000,
    expectedVersion: 5,
    revision: 2,
    unresolvedEffects: true,
    hold: { ...snapshot.hold, consumedAtMs: now },
  };

  // when: the same request and then an altered request are replayed
  const replay = await authorizeRelayDispatch(command, resumed, port);
  const requestDigest = runtimeDigest("8");
  const conflict = await authorizeRelayDispatch(
    {
      ...command,
      requestDigest,
      authorization: {
        ...command.authorization,
        spending: { ...command.authorization.spending, requestDigest },
      },
    },
    resumed,
    port,
  );

  // then: the replay conveys evidence but grants no new right to send
  expect(first.kind).toBe("authorized");
  expect(replay).toEqual({ ...first, kind: "replayed" });
  expect(conflict).toEqual({ kind: "rejected", reason: "hold-mismatch" });
  expect(port.consume).toHaveBeenCalledTimes(1);
  expect(port.receipts).toHaveLength(1);
});

it("allows only one simultaneous consumer of the same hold", async () => {
  // given: two dispatchers hold the same observed state
  const { command, snapshot } = fixture();
  const port = atomicPort();

  // when: both attempt the compare-and-consume
  const outcomes = await Promise.all([
    authorizeRelayDispatch(command, snapshot, port),
    authorizeRelayDispatch(command, snapshot, port),
  ]);

  // then: one obtains authority and one must inspect current state
  expect(outcomes.map(({ kind }) => kind)).toEqual(["authorized", "rejected"]);
  expect(outcomes[1]).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(port.consume).toHaveBeenCalledTimes(2);
  expect(port.receipts).toHaveLength(1);
});

it("surfaces an uncertain atomic consume without retrying", async () => {
  // given: the atomic boundary cannot confirm whether the hold was consumed
  const { command, snapshot } = fixture();
  const fault = new Error("Missing atomic consume outcome");
  const consume = vi
    .fn<RelayDispatchPort["consume"]>()
    .mockRejectedValue(fault);

  // when: the eligible request attempts to consume the hold
  const outcome = authorizeRelayDispatch(command, snapshot, { consume });

  // then: reconciliation can inspect the same attempt before any new send
  await expect(outcome).rejects.toBe(fault);
  expect(consume).toHaveBeenCalledTimes(1);
});

it("rejects a second authorization ID for the same request identity", async () => {
  // given: a prior consume and another hold with the same request ID
  const { command, snapshot } = fixture();
  const port = atomicPort();
  await authorizeRelayDispatch(command, snapshot, port);
  const authorization = {
    ...command.authorization,
    spending: {
      ...command.authorization.spending,
      authorizationId: "second-hold",
    },
  };

  // when: the second hold is presented at the new state version
  const result = await authorizeRelayDispatch(
    { ...command, authorization },
    {
      ...snapshot,
      expectedVersion: 5,
      hold: { ...snapshot.hold, authorization },
    },
    port,
  );

  // then: the atomic boundary refuses the duplicate send
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(port.consume).toHaveBeenCalledTimes(2);
  expect(port.receipts).toHaveLength(1);
});

it.each([
  ["unknown action", { action: "retry-unconditionally" }, "invalid-command"],
  [
    "different upstream bytes",
    { requestDigest: runtimeDigest("8") },
    "request-mismatch",
  ],
  ["different request ID", { requestId: "other-request" }, "request-mismatch"],
] as const)(
  "rejects %s before the atomic port",
  async (_case, patch, reason) => {
    // given: a valid reserved hold and an invalid dispatch command
    const { command, snapshot } = fixture();
    const port = atomicPort();

    // when: dispatch is requested
    const result = await authorizeRelayDispatch(
      { ...command, ...patch },
      snapshot,
      port,
    );

    // then: no consumption is attempted
    expect(result).toEqual({ kind: "rejected", reason });
    expect(port.consume).not.toHaveBeenCalled();
  },
);

it.each([
  ["missing hold", { hold: null }, "hold-mismatch"],
  ["other owner", { ownerId: "owner-2" }, "hold-mismatch"],
  ["other run", { runId: "run-2" }, "hold-mismatch"],
  ["successor revision", { revision: 2 }, "stale-attempt"],
  ["missing verified prior gate", { verifiedAttempt: null }, "stale-attempt"],
  [
    "missing capability authentication",
    { authenticatedCapabilityId: null },
    "capability-unverified",
  ],
  ["capability before issuance", { observedAtMs: issuedAt - 1 }, "expired"],
  ["unknown effect", { unresolvedEffects: true }, "unresolved-effect"],
  [
    "paused consumer",
    { consumer: { otherActive: 0, limit: 0 } },
    "consumer-limit",
  ],
  [
    "no free consumer",
    { consumer: { otherActive: 1, limit: 1 } },
    "consumer-limit",
  ],
  [
    "excess consumers",
    { consumer: { otherActive: 2, limit: 1 } },
    "consumer-limit",
  ],
  [
    "exhausted session grant",
    { sessions: { otherUsed: 3, limit: 3 } },
    "session-limit",
  ],
  ["missing session limit", { sessions: { otherUsed: 2 } }, "invalid-facts"],
  ["missing consumer limit", { consumer: { otherActive: 0 } }, "invalid-facts"],
  [
    "unqualified API billing",
    { billing: { kind: "unqualified" } },
    "billing-unqualified",
  ],
  [
    "subscription billing",
    { billing: { kind: "subscription" } },
    "billing-unqualified",
  ],
] as const)(
  "rejects %s before consuming a hold",
  async (_case, patch, reason) => {
    // given: a dispatch with one changed trusted fact
    const { command, snapshot } = fixture();
    const port = atomicPort();

    // when: the hold is presented
    const result = await authorizeRelayDispatch(
      command,
      { ...snapshot, ...patch },
      port,
    );

    // then: the admission decision denies the exact condition without a write
    expect(result).toEqual({ kind: "rejected", reason });
    expect(port.consume).not.toHaveBeenCalled();
  },
);

it.each([
  ["capability", issuedAt + 60_000, issuedAt + 65_000, issuedAt + 65_000],
  ["hold lease", issuedAt + 20_000, issuedAt + 20_000, issuedAt + 40_000],
  ["attempt", issuedAt + 40_000, issuedAt + 50_000, issuedAt + 40_000],
] as const)(
  "refuses dispatch at the %s deadline",
  async (_case, observedAtMs, leaseExpiresAtMs, deadlineMs) => {
    // given: the other two deadlines are still in the future
    const { command, snapshot } = fixture();
    const port = atomicPort();

    // when: the request reaches its exact deadline
    const result = await authorizeRelayDispatch(
      command,
      {
        ...snapshot,
        observedAtMs,
        deadlineMs,
        hold: { ...snapshot.hold, leaseExpiresAtMs },
      },
      port,
    );

    // then: elapsed time cannot grant authority
    expect(result).toEqual({ kind: "rejected", reason: "expired" });
    expect(port.consume).not.toHaveBeenCalled();
  },
);

it.each([
  ["plan reference", { planRef: runtimeDigest("9") }],
  ["run", { runId: "run-2" }],
  ["reservation", { reservationId: "reservation-2" }],
  ["assignment", { assignmentId: "assignment-2" }],
  ["attempt", { attemptId: "attempt-2" }],
  ["session", { sessionId: "different-thread" }],
] as const)(
  "rejects a hold bound to a different current %s",
  async (_case, patch) => {
    // given: a separately verified attempt with different custody
    const { command, snapshot } = fixture();
    const port = atomicPort();
    const verifiedAttempt = {
      ...snapshot.verifiedAttempt,
      binding: { ...snapshot.verifiedAttempt.binding, ...patch },
    };

    // when: an otherwise matching hold is presented
    const result = await authorizeRelayDispatch(
      command,
      { ...snapshot, verifiedAttempt },
      port,
    );

    // then: prior gates cannot authorize this request
    expect(result).toEqual({ kind: "rejected", reason: "stale-attempt" });
    expect(port.consume).not.toHaveBeenCalled();
  },
);

it("requires the verified projection and endpoint to match the reserved attempt", async () => {
  // given: each verified binding replaces one fact of the reserved attempt
  const { command, snapshot } = fixture();
  const { verifiedAttempt } = snapshot;
  const port = atomicPort();

  // when: the request is evaluated with changed projection or endpoint custody
  for (const changedAttempt of [
    {
      ...verifiedAttempt,
      projection: { ...verifiedAttempt.projection, digest: runtimeDigest("8") },
    },
    {
      ...verifiedAttempt,
      endpoint: {
        ...verifiedAttempt.endpoint,
        kind: "loopback-fixture",
        url: "http://127.0.0.1:8080/v1/responses",
      },
    },
  ]) {
    const result = await authorizeRelayDispatch(
      command,
      { ...snapshot, verifiedAttempt: changedAttempt },
      port,
    );

    // then: the exact verified binding must match before the atomic consume
    expect(result).toEqual({ kind: "rejected", reason: "stale-attempt" });
  }
  expect(port.consume).not.toHaveBeenCalled();
});

it("rejects separately verified billing for a different tariff", async () => {
  // given: the current account qualification attests other terms
  const { command, snapshot } = fixture();
  const port = atomicPort();
  const billing = {
    ...snapshot.billing,
    source: { ...snapshot.billing.source, termsDigest: runtimeDigest("8") },
  };

  // when: a send relying on the approved tariff is requested
  const result = await authorizeRelayDispatch(
    command,
    { ...snapshot, billing },
    port,
  );

  // then: only matching qualified billing is eligible
  expect(result).toEqual({ kind: "rejected", reason: "billing-unqualified" });
  expect(port.consume).not.toHaveBeenCalled();
});

it.each([
  ["missing upper bound", { ceilingUsd: undefined }],
  ["missing bound evidence", { boundEvidenceDigest: undefined }],
  ["ceiling alone exceeds approval", { ceilingUsd: "0.1001" }],
] as const)("refuses authorization with %s", async (_case, spendingPatch) => {
  // given: the requested authorization cannot demonstrate a bounded send
  const { command, snapshot } = fixture();
  const port = atomicPort();
  const authorization = {
    ...command.authorization,
    spending: { ...command.authorization.spending, ...spendingPatch },
  };

  // when: the dispatcher requests authority
  const result = await authorizeRelayDispatch(
    { ...command, authorization },
    snapshot,
    port,
  );

  // then: an invalid authorization never reaches the consume port
  expect(result).toEqual({ kind: "rejected", reason: "invalid-command" });
  expect(port.consume).not.toHaveBeenCalled();
});

it.each([
  ["below", "0.069999999999999999", "authorized"],
  ["exactly at", "0.07", "authorized"],
  ["above", "0.070000000000000001", "rejected"],
] as const)(
  "uses exact decimals %s the remaining draft allowance",
  async (_case, settledUsd, kind) => {
    // given: a request at the edge after subtracting another open hold
    const { command, snapshot } = fixture();
    const port = atomicPort();
    const accounting = {
      ...snapshot.accounting,
      draft: { settledUsd, otherOpenHoldsUsd: "0.02" },
    };

    // when: the existing 0.01 USD hold is presented
    const outcome = await authorizeRelayDispatch(
      command,
      { ...snapshot, accounting },
      port,
    );

    // then: own ceiling counts once and equality is affordable
    expect(outcome).toMatchObject(
      kind === "authorized" ? { kind } : { kind, reason: "budget-exhausted" },
    );
    expect(port.consume).toHaveBeenCalledTimes(kind === "authorized" ? 1 : 0);
  },
);

it.each([
  ["draft", "draft-review", "0.095", "0"],
  ["execution", "execution", "0", "0.195"],
] as const)(
  "cannot borrow from the other allocation for %s",
  async (_case, purpose, draftUsd, executionUsd) => {
    // given: unused money exists in the other allocation
    const { command, snapshot } = fixture(purpose);
    const port = atomicPort();
    const accounting = {
      draft: { settledUsd: draftUsd, otherOpenHoldsUsd: "0" },
      execution: { settledUsd: executionUsd, otherOpenHoldsUsd: "0" },
    };

    // when: dispatch would cross the purpose-specific cap
    const outcome = await authorizeRelayDispatch(
      command,
      { ...snapshot, accounting },
      port,
    );

    // then: the other allocation supplies no authority
    expect(outcome).toEqual({ kind: "rejected", reason: "budget-exhausted" });
    expect(port.consume).not.toHaveBeenCalled();
  },
);

it("uses the run's earlier charges when evaluating a successor plan", async () => {
  // given: a different plan and hold, with prior draft and execution charges
  const { command, snapshot } = fixture("execution");
  const port = atomicPort();
  const binding = {
    ...command.authorization.attempt.binding,
    planRef: runtimeDigest("8"),
  };
  const authorization = {
    ...command.authorization,
    attempt: { ...command.authorization.attempt, binding },
    spending: { ...command.authorization.spending, binding },
  };
  const successor = {
    ...snapshot,
    revision: 2,
    verifiedAttempt: authorization.attempt,
    hold: { ...snapshot.hold, revision: 2, authorization },
    accounting: {
      draft: { settledUsd: "0.1", otherOpenHoldsUsd: "0" },
      execution: { settledUsd: "0.195", otherOpenHoldsUsd: "0" },
    },
  };

  // when: a fresh assignment would exceed the execution and total caps
  const outcome = await authorizeRelayDispatch(
    { ...command, authorization },
    successor,
    port,
  );

  // then: a changed reference and revision do not clear historical spend
  expect(outcome).toEqual({ kind: "rejected", reason: "budget-exhausted" });
  expect(port.consume).not.toHaveBeenCalled();
});

it("pauses when any run allocation has an unknown charge", async () => {
  // given: the other allocation has an unresolved charge
  const { command, snapshot } = fixture();
  const port = atomicPort();
  const accounting = {
    ...snapshot.accounting,
    execution: { settledUsd: null, otherOpenHoldsUsd: "0" },
  };

  // when: the bounded request is evaluated
  const outcome = await authorizeRelayDispatch(
    command,
    { ...snapshot, accounting },
    port,
  );

  // then: the remaining total cannot be established
  expect(outcome).toEqual({ kind: "rejected", reason: "budget-unknown" });
  expect(port.consume).not.toHaveBeenCalled();
});

it("rejects a zero allocation even with a zero request ceiling", async () => {
  // given: a schema-valid zero budget and bounded zero-ceiling request
  const { command, snapshot } = fixture();
  const port = atomicPort();
  const { attempt, spending } = command.authorization;
  const billingPolicy = { ...attempt.approval.billingPolicy, draftCapUsd: "0" };
  const authorization = {
    ...command.authorization,
    attempt: { ...attempt, approval: { ...attempt.approval, billingPolicy } },
    spending: { ...spending, ceilingUsd: "0" },
  };

  // when: an attempt at the zero allocation asks to send
  const outcome = await authorizeRelayDispatch(
    { ...command, authorization },
    {
      ...snapshot,
      verifiedAttempt: authorization.attempt,
      hold: { ...snapshot.hold, authorization },
    },
    port,
  );

  // then: no write can confer authority
  expect(outcome).toEqual({ kind: "rejected", reason: "budget-exhausted" });
  expect(port.consume).not.toHaveBeenCalled();
});
