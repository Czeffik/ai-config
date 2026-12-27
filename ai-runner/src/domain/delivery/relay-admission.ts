import { z } from "zod";
import { freeze, type DeepReadonly } from "../contract-values.js";
import {
  relayAttempt,
  relayAuthorization,
  runtimePricingSource,
  type RelayAuthorization,
} from "../runtime-contracts.js";
import { usdAmount } from "../usage.js";
import { addAmounts } from "../usage/decimal.js";
import { budgetStatus } from "./limits.js";

const instant = z.number().int().safe();
const count = z.number().int().nonnegative().safe();
const revision = count.positive();
const id = z.string().min(1);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);

const dispatchCommand = z.strictObject({
  action: z.literal("dispatch"),
  authorization: relayAuthorization,
  requestId: id,
  requestDigest: digest,
});

const allocation = z.strictObject({
  settledUsd: usdAmount.nullable(),
  otherOpenHoldsUsd: usdAmount,
});

const dispatchSnapshot = z.strictObject({
  observedAtMs: instant,
  expectedVersion: count,
  revision,
  runId: id,
  ownerId: id,
  verifiedAttempt: relayAttempt.nullable(),
  authenticatedCapabilityId: id.nullable(),
  hold: z
    .strictObject({
      ownerId: id,
      revision,
      authorization: relayAuthorization,
      leaseExpiresAtMs: instant,
      consumedAtMs: instant.nullable(),
    })
    .nullable(),
  deadlineMs: instant,
  unresolvedEffects: z.boolean(),
  consumer: z.strictObject({ otherActive: count, limit: count }),
  sessions: z.strictObject({ otherUsed: count, limit: count }),
  billing: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("qualified"),
      source: runtimePricingSource,
    }),
    z.strictObject({ kind: z.literal("unqualified") }),
    z.strictObject({ kind: z.literal("subscription") }),
  ]),
  accounting: z.strictObject({ draft: allocation, execution: allocation }),
});

/** Facts supplied by the trusted dispatcher for the authenticated run and request.
 * The verified attempt includes the current assignment and prior owner, projection,
 * baseline and custody gates. The durable hold attests the independently verified
 * upper bound for these exact upstream bytes. Counts exclude this reserved
 * consumer and session. Accounting covers the whole run across revisions. Other open holds include all
 * outstanding ceilings except this hold, even when their send is uncertain. */
export type RelayDispatchSnapshot = DeepReadonly<
  z.infer<typeof dispatchSnapshot>
>;

type RelayDispatchReceipt = DeepReadonly<{
  runId: string;
  planRef: string;
  attemptId: string;
  authorizationId: string;
  requestId: string;
  revision: number;
  consumedAtMs: number;
}>;

export type RelayDispatchIntent = DeepReadonly<{
  expected: RelayDispatchSnapshot & {
    hold: NonNullable<RelayDispatchSnapshot["hold"]>;
  };
  receipt: RelayDispatchReceipt;
}>;

/** Compare the version and current guarded facts, including hold, accounting and
 * qualification, and recheck time at the atomic write. Uniquely consume the hold
 * by run and authorization ID and the request by run, attempt and request IDs.
 * Record the receipt atomically and retain the ceiling until verified settlement.
 * A conflict must confer no send authority.
 * An uncertain write must surface as a technical fault for reconciliation. */
export interface RelayDispatchPort {
  consume(
    intent: RelayDispatchIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}

type Rejection =
  | "invalid-command"
  | "invalid-facts"
  | "request-mismatch"
  | "capability-unverified"
  | "hold-mismatch"
  | "stale-attempt"
  | "expired"
  | "unresolved-effect"
  | "consumer-limit"
  | "session-limit"
  | "billing-unqualified"
  | "budget-unknown"
  | "budget-exhausted"
  | "state-conflict";

type RelayDispatchOutcome =
  | Readonly<{ kind: "authorized" | "replayed"; receipt: RelayDispatchReceipt }>
  | Readonly<{ kind: "rejected"; reason: Rejection }>;

export async function authorizeRelayDispatch(
  raw: unknown,
  trustedSnapshot: unknown,
  port: RelayDispatchPort,
): Promise<RelayDispatchOutcome> {
  const input = validateRelayDispatchInput(raw, trustedSnapshot);
  if (input.kind === "rejected") return input;
  const { authorization, snapshot } = input;
  const { attempt, spending } = authorization;
  const { hold } = snapshot;
  if (
    !hold ||
    attempt.binding.runId !== snapshot.runId ||
    hold.ownerId !== snapshot.ownerId ||
    !sameRelayFacts(hold.authorization, authorization)
  )
    return reject("hold-mismatch");

  const receipt = {
    runId: attempt.binding.runId,
    planRef: attempt.binding.planRef,
    attemptId: attempt.binding.attemptId,
    authorizationId: spending.authorizationId,
    requestId: spending.requestId,
    revision: hold.revision,
    consumedAtMs: hold.consumedAtMs ?? snapshot.observedAtMs,
  };
  if (hold.consumedAtMs !== null)
    return freeze({ kind: "replayed" as const, receipt });

  const rejection = blockDispatch(authorization, { ...snapshot, hold });
  if (rejection) return reject(rejection);

  const result = await port.consume(
    freeze({ expected: { ...snapshot, hold }, receipt }),
  );
  return result.kind === "recorded"
    ? freeze({ kind: "authorized" as const, receipt })
    : reject("state-conflict");
}

function validateRelayDispatchInput(raw: unknown, trustedSnapshot: unknown) {
  const command = dispatchCommand.safeParse(raw);
  if (!command.success) return reject("invalid-command");
  const parsed = dispatchSnapshot.safeParse(trustedSnapshot);
  if (!parsed.success) return reject("invalid-facts");
  const snapshot = parsed.data;
  const { authorization, requestId, requestDigest } = command.data;
  const { attempt, spending } = authorization;
  if (
    requestId !== spending.requestId ||
    requestDigest !== spending.requestDigest
  )
    return reject("request-mismatch");
  if (attempt.capability.id !== snapshot.authenticatedCapabilityId)
    return reject("capability-unverified");
  return { kind: "valid" as const, authorization, snapshot };
}

function blockDispatch(
  authorization: RelayAuthorization,
  snapshot: RelayDispatchIntent["expected"],
): Rejection | undefined {
  const { attempt } = authorization;
  const {
    verifiedAttempt,
    hold,
    revision,
    observedAtMs,
    deadlineMs,
    consumer,
    sessions,
    billing,
  } = snapshot;
  if (hold.revision !== revision || !sameRelayFacts(verifiedAttempt, attempt))
    return "stale-attempt";
  const { issuedAt, expiresAt } = attempt.capability;
  if (
    observedAtMs < Date.parse(issuedAt) ||
    observedAtMs >=
      Math.min(Date.parse(expiresAt), hold.leaseExpiresAtMs, deadlineMs)
  )
    return "expired";
  if (snapshot.unresolvedEffects) return "unresolved-effect";
  if (consumer.otherActive >= consumer.limit) return "consumer-limit";
  if (sessions.otherUsed >= sessions.limit) return "session-limit";
  if (
    billing.kind !== "qualified" ||
    !sameRelayFacts(
      billing.source,
      attempt.approval.billingPolicy.pricingSource,
    )
  )
    return "billing-unqualified";
  return blockBudget(authorization, snapshot.accounting);
}

function blockBudget(
  { attempt, spending }: RelayAuthorization,
  { draft, execution }: RelayDispatchSnapshot["accounting"],
): Rejection | undefined {
  if (draft.settledUsd === null || execution.settledUsd === null)
    return "budget-unknown";
  const { draftCapUsd, executionCapUsd, totalCapUsd } =
    attempt.approval.billingPolicy;
  const draftCommitted = addAmounts([
    draft.settledUsd,
    draft.otherOpenHoldsUsd,
  ]);
  const executionCommitted = addAmounts([
    execution.settledUsd,
    execution.otherOpenHoldsUsd,
  ]);
  const isDraft = attempt.binding.purpose === "draft-review";
  const committed = isDraft ? draftCommitted : executionCommitted;
  const allocationCap = isDraft ? draftCapUsd : executionCapUsd;
  const totalCommitted = addAmounts([draftCommitted, executionCommitted]);
  if (
    budgetStatus(committed, allocationCap) !== "available" ||
    budgetStatus(totalCommitted, totalCapUsd) !== "available"
  )
    return "budget-exhausted";

  const withRequest = addAmounts([committed, spending.ceilingUsd]);
  const totalWithRequest = addAmounts([totalCommitted, spending.ceilingUsd]);
  const otherCap = isDraft ? executionCapUsd : draftCapUsd;
  const otherCommitted = isDraft ? executionCommitted : draftCommitted;
  // Strict comparison with reversed arguments allows a funded hold at the cap.
  if (
    budgetStatus(allocationCap, withRequest) === "available" ||
    budgetStatus(totalCapUsd, totalWithRequest) === "available" ||
    budgetStatus(otherCap, otherCommitted) === "available"
  )
    return "budget-exhausted";
}

function sameRelayFacts(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function reject(reason: Rejection) {
  return freeze({ kind: "rejected" as const, reason });
}
