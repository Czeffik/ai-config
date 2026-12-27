import { randomUUID } from "node:crypto";
import {
  decideDelivery,
  type DeliveryIntent,
  type DeliveryPort,
} from "../../domain/coordination/delivery.js";
import { same } from "../../domain/coordination/identity.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { LeaseOwner } from "../../interfaces/workers/drain.js";
import {
  holdsExclusiveCustody,
  type CustodyLock,
} from "../processes/custody.js";
import {
  currentRun,
  digest,
  insertEvent,
  managedRun,
  requireSupervisor,
  uniqueEvidence,
  type Reader,
  type Supervisor,
} from "./ledger.js";
import { requireCurrent, type Storage, type Transaction } from "./storage.js";

type Command = Parameters<typeof decideDelivery>[0];
type Facts = Parameters<typeof decideDelivery>[1];
type Row = DeliveryIntent["next"];
export type Consumer = Row["consumer"];
const consumers: readonly Consumer[] = [
  "candidate",
  "review",
  "worktree",
  "usage",
];
export type UsageInventory = NonNullable<Facts["usageInventory"]>;
export type UsageProjection = Pick<
  NonNullable<DeliveryIntent["usage"]>,
  "result" | "unavailableSegments"
>;
type Reconciliation = NonNullable<Facts["reconciliation"]>;
type LocalChange = Readonly<{
  key: string;
  previous: Readonly<Record<string, unknown>> | null;
  value: Readonly<Record<string, unknown>>;
}>;
type FollowUp = Readonly<{
  id: string;
  payload: Readonly<Record<string, unknown>>;
}>;
type LocalWork = Readonly<{
  changes?: readonly LocalChange[];
  followUps?: readonly FollowUp[];
}>;

export function publishCompletion(
  tx: Transaction,
  completion: RoleCompletionIntent,
) {
  const { event, state } = completion;
  insertEvent(tx, event);
  tx.insert("result-event", [event.id], completion);
  for (const consumer of consumers) {
    const result = decideDelivery(
      {
        kind: "claim",
        consumer,
        eventId: event.id,
        worker: "outbox",
        leaseId: "outbox",
        now: 0,
        until: 1,
      },
      { event, result: state, enabled: true, row: null, usage: null },
    );
    if (result.kind === "eligible") {
      const order = tx.get<{ position: number }>("event-id", [event.id]);
      requireCurrent(order);
      tx.insert("delivery-obligation", [consumer, event.id], {
        event,
        consumer,
        order: order.position,
      });
    }
  }
}

function facts(
  tx: Reader,
  eventId: string,
  consumer: Consumer,
  inspectionId: string | null = null,
): Facts | null {
  const completion = tx.get<RoleCompletionIntent>("result-event", [eventId]);
  if (!completion || !tx.get("delivery-obligation", [consumer, eventId]))
    return null;
  const usageInventory =
    consumer === "usage"
      ? tx.get<UsageInventory>("usage-inventory", [completion.event.attemptId])
      : null;
  return {
    completion,
    event: completion.event,
    result: completion.state,
    enabled:
      tx.get<boolean>(
        "consumer-enabled",
        managedRun(tx, completion.event.runId)
          ? [completion.event.runId, consumer]
          : [consumer],
      ) !== false,
    row: tx.get<Row>("delivery-row", [eventId, consumer]),
    usage: usageInventory
      ? {
          assignment: usageInventory.assignment,
          observations: usageInventory.observations,
          segments: usageInventory.segments,
        }
      : null,
    usageInventory,
    reconciliation: inspectionId
      ? tx.get<Reconciliation>("delivery-inspection", [inspectionId])
      : null,
  };
}

/** Publish independently verified coverage using the original assignment. */
export function projectUsage(
  tx: Transaction,
  assignment: UsageInventory["assignment"],
  { result, unavailableSegments }: UsageProjection,
) {
  const { runId, planRef, attemptId, id } = assignment;
  const prefix = [runId, planRef, attemptId, id];
  function write(segmentId: string, value: unknown) {
    const key = [...prefix, segmentId];
    const previous = tx.get("usage-segment", key);
    if (previous) requireCurrent(same(previous, value));
    else tx.insert("usage-segment", key, value);
  }
  for (const segment of result.segments)
    write(segment.identity.segmentId, segment);
  for (const segmentId of unavailableSegments)
    write(segmentId, { state: "unavailable", segmentId });
}

function recordDelivery(
  tx: Transaction,
  intent: DeliveryIntent,
  work: LocalWork,
) {
  const { event, next, usage, reconciliation } = intent;
  if (work.changes?.length || work.followUps?.length)
    requireCurrent(next.status === "acknowledged");
  if (usage) projectUsage(tx, usage.inventory.assignment, usage);
  if (reconciliation)
    tx.insert("delivery-inspection-used", [reconciliation.id], next);
  for (const item of work.changes ?? []) {
    const key = [next.consumer, event.runId, item.key];
    tx.expect("consumer-local", key, item.previous);
    tx.put("consumer-local", key, item.value);
  }
  for (const item of work.followUps ?? [])
    insertEvent(tx, {
      id: item.id,
      runId: event.runId,
      planRef: event.planRef,
      kind: "consumer-follow-up",
      causes: event.id,
      consumer: next.consumer,
      payload: item.payload,
    });
  tx.put("delivery-row", [event.id, next.consumer], next);
}

type StoppedLease = NonNullable<Facts["stopped"]> &
  Readonly<{
    runId: string;
    planRef: string;
    priorEpoch: string;
    verifiedAt: number;
  }>;

function stoppedLeaseKey(scope: readonly string[], row: Row) {
  return [...scope, row.eventId, row.consumer];
}

/** Capture the old worker's exit while both locks exclude all consumer processes.
 * This proof remains bound to one exact row and one current managed epoch. */
export function captureStoppedInspectLeases(
  store: Storage,
  supervisor: Supervisor,
  locks: Readonly<{ foreground: CustodyLock; workers: CustodyLock }>,
) {
  return store.write((tx) => {
    const { runId } = supervisor;
    requireSupervisor(tx, runId, supervisor);
    requireCurrent(
      managedRun(tx, runId) &&
        holdsExclusiveCustody(
          locks.foreground,
          store.home,
          runId,
          "foreground",
        ) &&
        holdsExclusiveCustody(locks.workers, store.home, runId, "workers"),
    );
    const scope = [runId, digest(supervisor.token)];
    const verifiedAt = Date.now();
    const events = tx.all<Facts["event"]>("event", [runId]);
    for (const event of events) {
      if (event.kind !== "role-result") continue;
      for (const consumer of consumers) {
        const key = [event.id, consumer];
        const row = tx.get<Row>("delivery-row", key);
        if (row?.status !== "leased") continue;
        const prior = tx.get<Supervisor>("delivery-epoch", key);
        const lease = tx.get<LeaseOwner>("local-delivery-lease", [
          runId,
          row.leaseId,
        ]);
        if (
          !prior ||
          prior.runId !== runId ||
          same(prior, supervisor) ||
          lease?.runId !== runId ||
          lease.planRef !== event.planRef ||
          lease.eventId !== event.id ||
          lease.consumer !== row.consumer ||
          lease.leaseId !== row.leaseId ||
          lease.worker !== row.worker ||
          lease.replay !== "inspect" ||
          !same(lease.epoch, prior)
        )
          continue;
        const stopped: StoppedLease = {
          id: randomUUID(),
          inspectionRequired: true,
          row,
          runId,
          planRef: event.planRef,
          priorEpoch: digest(prior.token),
          verifiedAt,
        };
        tx.insert(
          "delivery-pending-adoption",
          stoppedLeaseKey(scope, row),
          stopped,
        );
      }
    }
  });
}

/** Join elapsed time with the original exit proof. The worker's effect remains unknown. */
export function adoptExpiredInspectLeases(
  store: Storage,
  supervisor: Supervisor,
) {
  let nextExpiry: number | null = null;
  const result = store.write((tx) => {
    const { runId } = supervisor;
    requireSupervisor(tx, runId, supervisor);
    requireCurrent(managedRun(tx, runId));
    const scope = [runId, digest(supervisor.token)];
    const now = Date.now();
    for (const stopped of tx.all<StoppedLease>(
      "delivery-pending-adoption",
      scope,
    )) {
      const row = stopped.row;
      const key = stoppedLeaseKey(scope, row);
      const current = facts(tx, row.eventId, row.consumer);
      const prior = tx.get<Supervisor>("delivery-epoch", [
        row.eventId,
        row.consumer,
      ]);
      if (
        !current ||
        current.event.runId !== runId ||
        stopped.runId !== runId ||
        current.event.planRef !== stopped.planRef ||
        !same(current.row, row) ||
        prior?.runId !== runId ||
        same(prior, supervisor) ||
        digest(prior.token) !== stopped.priorEpoch
      ) {
        tx.delete("delivery-pending-adoption", key);
        continue;
      }
      if (row.until > now) {
        nextExpiry = Math.min(nextExpiry ?? row.until, row.until);
        continue;
      }
      const adoption = decideDelivery(
        {
          kind: "adopt-expired",
          eventId: row.eventId,
          consumer: row.consumer,
          worker: row.worker,
          leaseId: row.leaseId,
          generation: row.generation,
          stopId: stopped.id,
          now,
        },
        { ...current, stopped },
      );
      requireCurrent(adoption.kind === "eligible");
      uniqueEvidence(tx, "delivery-worker-stopped", stopped.id, {
        ...stopped,
        adoptedAt: now,
        adoptingEpoch: scope[1],
      });
      recordDelivery(tx, adoption.intent, {});
      tx.delete("delivery-pending-adoption", key);
    }
  });
  return result === "recorded" ? { nextExpiry } : null;
}

type ReplayAuthority = (
  tx: Reader,
  event: Facts["event"],
  previous: Row,
  command: Extract<Command, { kind: "claim" }>,
) => boolean;

export function currentDeliveryPlan(
  tx: Reader,
  runId: string,
  planRef: string,
) {
  const run = currentRun(tx, runId);
  const plan = run?.state.history.at(-1);
  return run &&
    run.phase !== "accepted" &&
    plan?.ref === planRef &&
    plan.status === "approved"
    ? { run, plan }
    : null;
}

export function outbox(
  store: Storage,
  supervisor?: Supervisor,
  verifyReplay?: ReplayAuthority,
) {
  function requireAuthority(tx: Reader, runId: string) {
    if (supervisor) requireSupervisor(tx, runId, supervisor);
    else requireCurrent(!managedRun(tx, runId));
  }
  const getFacts = (tx: Reader, c: Command) =>
    facts(
      tx,
      c.eventId,
      c.consumer,
      c.kind === "reconcile" ? c.inspectionId : null,
    );
  function port(command: Command, work: LocalWork = {}): DeliveryPort {
    return {
      async apply(intent) {
        return store.write((tx) => {
          const current = getFacts(tx, command);
          requireCurrent(current);
          const { runId, planRef } = current.event;
          requireAuthority(tx, runId);
          if (managedRun(tx, runId)) {
            requireCurrent(supervisor);
            const key = [command.eventId, command.consumer];
            if (command.kind === "claim") {
              requireCurrent(currentDeliveryPlan(tx, runId, planRef));
              if (current.row && current.row.status !== "acknowledged")
                requireCurrent(
                  verifyReplay?.(tx, current.event, current.row, command),
                );
              tx.put("delivery-epoch", key, supervisor);
            } else if (command.kind === "finish") {
              tx.expect("delivery-epoch", key, supervisor);
            }
          }
          const decision = decideDelivery(command, current);
          requireCurrent(
            decision.kind === "eligible" && same(decision.intent, intent),
          );
          recordDelivery(tx, intent, work);
        });
      },
    };
  }
  return {
    port,
    facts: (c: Command) => store.read((tx) => getFacts(tx, c)),
    pending(
      consumer: Consumer,
      scope?: Pick<Facts["event"], "runId" | "planRef">,
    ) {
      return store.read((tx) =>
        tx
          .all<{ event: RoleCompletionIntent["event"]; order: number }>(
            "delivery-obligation",
            [consumer],
          )
          .filter(
            ({ event }) =>
              (scope === undefined ||
                (event.runId === scope.runId &&
                  event.planRef === scope.planRef)) &&
              tx.get<Row>("delivery-row", [event.id, consumer])?.status !==
                "acknowledged",
          )
          .sort((a, b) => a.order - b.order)
          .map(({ event }) => event),
      );
    },
    setEnabled(consumer: Consumer, enabled: boolean) {
      return store.write((tx) => {
        if (supervisor) {
          requireSupervisor(tx, supervisor.runId, supervisor);
          requireCurrent(managedRun(tx, supervisor.runId));
          tx.put("consumer-enabled", [supervisor.runId, consumer], enabled);
        } else tx.put("consumer-enabled", [consumer], enabled);
      });
    },
    reconcile(observation: Reconciliation) {
      return store.write((tx) => {
        const { eventId, consumer } = observation.row;
        const current = facts(tx, eventId, consumer);
        requireCurrent(current);
        requireAuthority(tx, current.event.runId);
        tx.expect(
          "delivery-row",
          [observation.row.eventId, observation.row.consumer],
          observation.row,
        );
        requireCurrent(observation.row.status === "uncertain");
        uniqueEvidence(tx, "delivery-inspection", observation.id, observation);
      });
    },
    state: (consumer: Consumer, runId: string, key: string) =>
      store.read((tx) => tx.get("consumer-local", [consumer, runId, key])),
    usage: (runId: string) =>
      store.read((tx) => tx.all("usage-segment", [runId])),
  };
}
