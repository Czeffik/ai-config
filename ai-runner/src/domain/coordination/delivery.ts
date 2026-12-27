import { outboxEvent, type OutboxEvent } from "../operations.js";
import { reconcileSegments, type Observation } from "../usage/accounting.js";
import {
  id,
  same,
  snapshot,
  validVersion,
  type ModelAssignment,
} from "./identity.js";
import type { RoleCompletionIntent, RoleDisposition } from "./roles.js";

type Consumer = "candidate" | "usage" | "review" | "worktree";
type DeliveryRow = Readonly<{
  eventId: string;
  consumer: Consumer;
  generation: number;
  worker: string;
  leaseId: string;
  until: number;
  status: "leased" | "acknowledged" | "failed" | "uncertain";
}>;
type DeliveryKey = Readonly<{
  eventId: string;
  consumer: Consumer;
  worker: string;
  leaseId: string;
  now: number;
}>;
type DeliveryCommand = DeliveryKey &
  (
    | Readonly<{ kind: "claim"; until: number }>
    | Readonly<{
        kind: "finish";
        generation: number;
        outcome: "acknowledged" | "failed" | "uncertain";
      }>
    | Readonly<{
        kind: "adopt-expired";
        generation: number;
        stopId: string;
      }>
    | Readonly<{ kind: "reconcile"; generation: number; inspectionId: string }>
  );
type UsageSegment = Readonly<{
  id: string;
  sessionId: string;
  evidenceId: string;
  state: "observed" | "unavailable" | "pending";
}>;
type UsageInput = Readonly<{
  assignment: ModelAssignment;
  segments: readonly UsageSegment[];
  observations: readonly Observation[];
}>;
type UsageInventory = Readonly<{
  id: string;
  assignment: ModelAssignment;
  phase: "open" | "closed";
  segments: readonly UsageSegment[];
  observations: readonly Observation[];
}>;
type Reconciliation = Readonly<{
  id: string;
  row: DeliveryRow;
  disposition: "acknowledged" | "failed" | "unknown";
}>;
type StoppedDelivery = Readonly<{
  id: string;
  inspectionRequired: true;
  row: DeliveryRow;
}>;
type DeliveryFacts = Readonly<{
  event: OutboxEvent;
  result: RoleDisposition;
  enabled: boolean;
  row: DeliveryRow | null;
  usage: UsageInput | null;
  completion?: RoleCompletionIntent;
  usageInventory?: UsageInventory | null;
  reconciliation?: Reconciliation | null;
  stopped?: StoppedDelivery;
}>;
type UsageResult = Extract<
  ReturnType<typeof reconcileSegments>,
  { kind: "reconciled" }
>;
export type DeliveryIntent = Readonly<{
  event: OutboxEvent;
  result: RoleDisposition;
  expected: DeliveryRow | null;
  next: DeliveryRow;
  usage: Readonly<{
    inputs: UsageInput;
    inventory: UsageInventory;
    result: UsageResult;
    unavailableSegments: readonly string[];
  }> | null;
  reconciliation: Reconciliation | null;
}>;

function subscribed(consumer: Consumer, state: RoleDisposition) {
  switch (consumer) {
    case "candidate":
      return state === "candidate-pending" || state === "resolution-pending";
    case "review":
      return (
        state === "review-evidence" ||
        state === "correction-required" ||
        state === "paused"
      );
    case "usage":
      return state !== "uncertain";
    case "worktree":
      return state !== "uncertain";
  }
}
function receiptsById(observations: readonly Observation[]) {
  const receipts = new Map<string, Observation>();
  for (const entry of observations) {
    const earlier = receipts.get(entry.receiptId);
    if (earlier && !same(earlier, entry)) return null;
    receipts.set(entry.receiptId, entry);
  }
  return receipts;
}

function validateUsageInput(f: DeliveryFacts) {
  const { event, completion, usage, usageInventory: inventory } = f;
  if (
    !completion ||
    !same(completion.event, event) ||
    completion.state !== f.result ||
    completion.transition.attemptId !== event.attemptId ||
    completion.state === "uncertain"
  )
    return { kind: "rejected" as const };
  if (!inventory || !usage) return { kind: "awaiting" as const };
  if (
    !id.safeParse(inventory.id).success ||
    !same(inventory.assignment, completion.evidence.observation.assignment)
  )
    return { kind: "rejected" as const };
  if (
    inventory.phase !== "closed" ||
    !inventory.segments.length ||
    inventory.segments.some((segment) => segment.state === "pending")
  )
    return { kind: "awaiting" as const };
  const { assignment: a, observations, segments } = usage;
  if (
    !same(a, completion.evidence.observation.assignment) ||
    !same(a, completion.expected.reservation.target.assignment)
  )
    return { kind: "rejected" as const };
  const scope = a.scope.kind === "card" ? "card" : "stage";
  const scopeId =
    a.scope.kind === "card"
      ? a.scope.cardId
      : a.scope.kind === "sync"
        ? a.scope.previewId
        : "stage";
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  const ids = new Set(byId.keys());
  if (
    segments.length !== inventory.segments.length ||
    new Set(inventory.segments.map((segment) => segment.id)).size !==
      inventory.segments.length ||
    inventory.segments.some((segment) => !same(segment, byId.get(segment.id)))
  )
    return { kind: "rejected" as const };
  if (
    ids.size !== segments.length ||
    segments.some(
      (segment) =>
        segment.sessionId !== a.sessionId ||
        !id.safeParse(segment.id).success ||
        !id.safeParse(segment.evidenceId).success,
    ) ||
    observations.some(
      ({ identity: i }) =>
        i.runId !== a.runId ||
        i.approvedRef !== a.planRef ||
        i.attemptId !== a.attemptId ||
        i.assignmentId !== a.id ||
        i.role !== a.role ||
        i.scope !== scope ||
        i.scopeId !== scopeId ||
        !ids.has(i.segmentId),
    )
  )
    return { kind: "rejected" as const };
  const observed = new Set(
    observations.map((observation) => observation.identity.segmentId),
  );
  if (
    segments.some(({ id: segment, state }) =>
      state === "observed"
        ? !observed.has(segment)
        : state === "unavailable" && observed.has(segment),
    )
  )
    return { kind: "rejected" as const };
  if (
    !segments.length ||
    segments.some((segment) => segment.state === "pending")
  )
    return { kind: "awaiting" as const };
  const claimed = receiptsById(observations);
  const authoritative = receiptsById(inventory.observations);
  if (
    !claimed ||
    !authoritative ||
    claimed.size !== authoritative.size ||
    [...authoritative].some(
      ([receiptId, receipt]) => !same(claimed.get(receiptId), receipt),
    )
  )
    return { kind: "rejected" as const };
  return { kind: "validated" as const, inventory, usage };
}

function reconcileUsage(f: DeliveryFacts) {
  const input = validateUsageInput(f);
  if (input.kind !== "validated") return input;
  const { inventory, usage } = input;
  const result = reconcileSegments({ observations: inventory.observations });
  return result.kind === "reconciled"
    ? {
        kind: "ready" as const,
        inputs: usage,
        inventory,
        result,
        unavailableSegments: usage.segments
          .filter(({ state }) => state === "unavailable")
          .map(({ id }) => id),
      }
    : { kind: "rejected" as const };
}

function validateDeliveryInput(c: DeliveryCommand, f: DeliveryFacts) {
  const event = outboxEvent.safeParse(f.event);
  const row = f.row;
  if (
    !event.success ||
    c.eventId !== event.data.id ||
    !validVersion(c.now) ||
    ![c.leaseId, c.worker].every((value) => id.safeParse(value).success) ||
    !subscribed(c.consumer, f.result) ||
    (row && (row.eventId !== c.eventId || row.consumer !== c.consumer))
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "event-unverified" as const,
    });
  return { kind: "validated" as const, event: event.data, row };
}

function validateStoppedLease(
  c: Extract<DeliveryCommand, { kind: "adopt-expired" }>,
  row: DeliveryRow,
  stop: StoppedDelivery | undefined,
) {
  if (
    row.status !== "leased" ||
    c.now < row.until ||
    !stop ||
    !stop.inspectionRequired ||
    stop.id !== c.stopId ||
    !id.safeParse(stop.id).success ||
    !same(stop.row, row)
  )
    return null;
  return stop;
}

function decideLeaseChange(
  c: DeliveryCommand,
  f: DeliveryFacts,
  row: DeliveryRow | null,
) {
  const stale = { kind: "rejected" as const, reason: "stale-lease" as const };
  const uncertain = {
    kind: "paused" as const,
    reason: "effect-uncertain" as const,
  };

  let next: DeliveryRow;
  let reconciliation: Reconciliation | null = null;
  if (c.kind === "claim") {
    if (!f.enabled)
      return snapshot({
        kind: "paused" as const,
        reason: "consumer-paused" as const,
      });
    if (row?.status === "uncertain") return snapshot(uncertain);
    if (row?.status === "leased" && row.until > c.now)
      return snapshot({
        kind: "paused" as const,
        reason: "lease-active" as const,
      });
    const generation = (row?.generation ?? 0) + 1;
    if (
      !validVersion(c.until) ||
      c.until <= c.now ||
      !validVersion(generation) ||
      row?.leaseId === c.leaseId
    )
      return snapshot(stale);
    next = {
      eventId: c.eventId,
      consumer: c.consumer,
      worker: c.worker,
      leaseId: c.leaseId,
      until: c.until,
      generation,
      status: "leased",
    };
  } else {
    if (
      !row ||
      row.worker !== c.worker ||
      row.leaseId !== c.leaseId ||
      row.generation !== c.generation
    )
      return snapshot(stale);
    if (c.kind === "reconcile") {
      const o = f.reconciliation;
      if (
        row.status !== "uncertain" ||
        !o ||
        o.id !== c.inspectionId ||
        !same(o.row, row) ||
        o.disposition === "unknown"
      )
        return snapshot(uncertain);
      reconciliation = o;
      next = { ...row, status: o.disposition };
    } else if (c.kind === "adopt-expired") {
      if (!validateStoppedLease(c, row, f.stopped)) return snapshot(uncertain);
      // Custody establishes that the lease can no longer be used. The effect's
      // outcome remains unknown until the independent inspection is recorded.
      next = { ...row, status: "uncertain" };
    } else {
      if (row.status !== "leased" || c.now >= row.until) return snapshot(stale);
      next = { ...row, status: c.outcome };
    }
  }
  return { kind: "eligible" as const, next, reconciliation };
}

/** Leasing only schedules event reads. Any external write must independently win its effect
 * reservation and start transition, even when requested by a subscriber. */
export function decideDelivery(c: DeliveryCommand, f: DeliveryFacts) {
  const input = validateDeliveryInput(c, f);
  if (input.kind === "rejected") return input;
  const { event, row } = input;
  if (row?.status === "acknowledged")
    return snapshot({ kind: "duplicate" as const });
  const lease = decideLeaseChange(c, f, row);
  if (lease.kind !== "eligible") return lease;
  const { next, reconciliation } = lease;
  let usage: DeliveryIntent["usage"] = null;
  if (next.status === "acknowledged" && c.consumer === "usage") {
    const resolution = reconcileUsage(f);
    if (resolution.kind === "awaiting")
      return snapshot({
        kind: "paused" as const,
        reason: "usage-pending" as const,
      });
    if (resolution.kind === "rejected")
      return snapshot({
        kind: "rejected" as const,
        reason: "usage-unverified" as const,
      });
    usage = {
      inputs: resolution.inputs,
      inventory: resolution.inventory,
      result: resolution.result,
      unavailableSegments: resolution.unavailableSegments,
    };
  }
  const intent: DeliveryIntent = {
    event,
    result: f.result,
    expected: row,
    next,
    usage,
    reconciliation,
  };
  return snapshot({ kind: "eligible" as const, intent });
}

/** CAS the committed event and its independent (event, consumer) row. Commit a subscriber's
 * local evidence and acknowledgements together. Usage writes also compare the independently
 * observed inputs and closed session inventory, then upsert reconciled segments by their F2a identities. */
export interface DeliveryPort {
  apply(intent: DeliveryIntent): Promise<"recorded" | "conflict">;
}
export async function recordDelivery(
  c: DeliveryCommand,
  f: DeliveryFacts,
  p: DeliveryPort,
) {
  const result = decideDelivery(c, f);
  if (result.kind !== "eligible") return result;
  return (await p.apply(result.intent)) === "recorded"
    ? snapshot({ kind: "recorded" as const, delivery: result.intent.next })
    : snapshot({
        kind: "rejected" as const,
        reason: "state-conflict" as const,
      });
}
