import {
  decideDelivery,
  type DeliveryIntent,
  type DeliveryPort,
} from "../../domain/coordination/delivery.js";
import { same } from "../../domain/coordination/identity.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import { insertEvent, uniqueEvidence, type Reader } from "./ledger.js";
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
    enabled: tx.get<boolean>("consumer-enabled", [consumer]) !== false,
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

export function outbox(store: Storage) {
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
    pending(consumer: Consumer) {
      return store.read((tx) =>
        tx
          .all<{ event: RoleCompletionIntent["event"]; order: number }>(
            "delivery-obligation",
            [consumer],
          )
          .filter(
            ({ event }) =>
              tx.get<Row>("delivery-row", [event.id, consumer])?.status !==
              "acknowledged",
          )
          .sort((a, b) => a.order - b.order)
          .map(({ event }) => event),
      );
    },
    setEnabled(consumer: Consumer, enabled: boolean) {
      return store.write((tx) =>
        tx.put("consumer-enabled", [consumer], enabled),
      );
    },
    reconcile(observation: Reconciliation) {
      return store.write((tx) => {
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
