import {
  decideDelivery,
  recordDelivery,
  type DeliveryPort,
} from "../../domain/coordination/delivery.js";
import type { OutboxEvent } from "../../domain/operations.js";
import {
  sameTransactionalHandler,
  type Consumer,
  type DeliveryJob,
  type Epoch,
  type HandlerBinding,
  type LocalWork,
} from "./protocol.js";

type Command = Parameters<typeof decideDelivery>[0];
type Facts = Parameters<typeof decideDelivery>[1];
type Claim = Extract<Command, { kind: "claim" }>;
type Row = NonNullable<Facts["row"]>;
export type LeaseOwner = HandlerBinding &
  Readonly<{
    epoch: Epoch;
    runId: string;
    planRef: string;
    eventId: string;
    consumer: Consumer;
    leaseId: string;
    worker: string;
    maxAttempts: number;
  }>;
export type Policy = HandlerBinding &
  Readonly<{
    count: number;
  }>;
export type Issue = Readonly<{
  consumer: Consumer;
  eventId: string;
  status: "paused" | "failed" | "uncertain" | "waiting-for-usage" | "stopped";
  generation: number;
}>;
type Execution =
  | { kind: "completed"; work: LocalWork }
  | { kind: "failed" | "uncertain" | "handler-unavailable" };
export type DrainPort = Readonly<{
  current(): boolean;
  cancel(): void;
  recoverExpired(): "idle" | "waiting" | "authority-lost";
  canDispatch(): boolean;
  pending(consumer: Consumer): readonly OutboxEvent[];
  facts(command: Claim): Facts | null;
  port(command: Command, work?: LocalWork): DeliveryPort;
  lease(id: string): LeaseOwner | null;
  prepare(owner: LeaseOwner): boolean;
  execute(job: DeliveryJob, binding: HandlerBinding): Promise<Execution>;
  now(): number;
  id(): string;
  wait(): Promise<void>;
}>;
type Result = Readonly<{
  reason: "quiescent" | "operator-stop" | "authority-lost" | "run-changed";
  issues: readonly Issue[];
  unconfirmedExit: boolean;
}>;

function forLease(
  c: Claim,
  row: Row,
  outcome: "acknowledged" | "failed" | "uncertain",
  now: number,
): Command {
  return {
    kind: "finish",
    eventId: c.eventId,
    consumer: c.consumer,
    worker: row.worker,
    leaseId: row.leaseId,
    generation: row.generation,
    outcome,
    now,
  };
}

function safelyOwned(
  owner: LeaseOwner | null,
  event: OutboxEvent,
  row: Row,
  policy: Policy,
) {
  return (
    owner?.runId === event.runId &&
    owner.planRef === event.planRef &&
    owner.eventId === event.id &&
    owner.consumer === row.consumer &&
    owner.leaseId === row.leaseId &&
    owner.worker === row.worker &&
    sameTransactionalHandler(owner, policy)
  );
}

export async function drainDeliveries(
  config: Readonly<{
    epoch: Epoch;
    groups: Readonly<Record<Consumer, Policy | undefined>>;
    leaseMs: number;
    maxAttempts: number;
    keepOpen: boolean;
    signal: AbortSignal;
  }>,
  port: DrainPort,
): Promise<Result> {
  const { epoch, signal } = config;
  const active = new Map<string, { consumer: Consumer; task: Promise<void> }>();
  const faulted = new Set<string>();
  const issues = new Map<string, Issue>();
  let failure: unknown;
  let unconfirmedExit = false;
  let reason: Result["reason"] = "quiescent";

  async function deliver(
    c: Claim,
    f: Facts,
    policy: Policy,
    maxAttempts: number,
  ) {
    const { handler, replay, implementation } = policy;
    const binding = { handler, replay, implementation };
    const owner: LeaseOwner = {
      ...binding,
      epoch,
      runId: f.event.runId,
      planRef: f.event.planRef,
      eventId: c.eventId,
      consumer: c.consumer,
      leaseId: c.leaseId,
      worker: c.worker,
      maxAttempts,
    };
    if (!port.prepare(owner)) return;
    const leased = await recordDelivery(c, f, port.port(c));
    if (leased.kind !== "recorded") return;
    // The effect only receives a committed event and a durably won lease.
    const job = {
      consumer: c.consumer,
      event: f.event,
      generation: leased.delivery.generation,
      leaseId: c.leaseId,
    };
    const effect =
      signal.aborted || !port.canDispatch()
        ? { kind: "failed" as const }
        : await port.execute(job, binding);
    if (effect.kind === "uncertain") {
      unconfirmedExit = true;
      faulted.add(JSON.stringify([c.consumer, c.eventId]));
    }
    if (!port.current()) return;
    const finish = forLease(
      c,
      leased.delivery,
      effect.kind === "completed"
        ? "acknowledged"
        : effect.kind === "uncertain" ||
            effect.kind === "handler-unavailable" ||
            policy.replay === "inspect"
          ? "uncertain"
          : "failed",
      port.now(),
    );
    const latest = port.facts(c);
    if (!latest) return;
    const outcome = await recordDelivery(
      finish,
      latest,
      port.port(finish, effect.kind === "completed" ? effect.work : undefined),
    );
    if (outcome.kind !== "recorded" && outcome.kind !== "duplicate") {
      // The exact effect may have run even when its local acknowledgement lost a CAS.
      const current = port.facts(c);
      if (current) {
        const fallback = forLease(c, leased.delivery, "uncertain", port.now());
        await recordDelivery(fallback, current, port.port(fallback));
      }
      faulted.add(JSON.stringify([c.consumer, c.eventId]));
    }
  }

  function scan(dispatch: boolean) {
    let waitingForLease = false;
    issues.clear();
    for (const [group, policy] of Object.entries(config.groups)) {
      const consumer = group as Consumer;
      let available =
        (policy?.count ?? 0) -
        [...active.values()].filter((item) => item.consumer === consumer)
          .length;
      for (const event of port.pending(consumer)) {
        const identity = JSON.stringify([consumer, event.id]);
        if (active.has(identity)) continue;
        const now = port.now();
        const c: Claim = {
          kind: "claim",
          consumer,
          eventId: event.id,
          worker: port.id(),
          leaseId: port.id(),
          now,
          until: now + config.leaseMs,
        };
        const f = port.facts(c);
        if (!f || f.row?.status === "acknowledged") continue;
        const row = f.row;
        const previous = row ? port.lease(row.leaseId) : null;
        const maxAttempts = Math.min(
          config.maxAttempts,
          previous?.maxAttempts ?? config.maxAttempts,
        );
        const issue = (status: Issue["status"]) =>
          issues.set(identity, {
            consumer,
            eventId: event.id,
            status,
            generation: row?.generation ?? 0,
          });
        if (row?.status === "uncertain" || faulted.has(identity)) {
          issue("uncertain");
        } else if (
          row &&
          (!policy || !safelyOwned(previous, event, row, policy))
        ) {
          issue("uncertain");
        } else if ((row?.generation ?? 0) >= maxAttempts) {
          issue(row?.status === "failed" ? "failed" : "uncertain");
        } else if (!policy?.count || !f.enabled) {
          issue("paused");
        } else if (
          policy.replay === "transactional" &&
          !policy.implementation
        ) {
          issue("uncertain");
        } else if (!dispatch) {
          issue("stopped");
        } else if (row?.status === "leased" && row.until > now) {
          waitingForLease = true;
        } else {
          const claim = decideDelivery(c, f);
          if (claim.kind !== "eligible") {
            issue("uncertain");
            continue;
          }
          if (consumer === "usage") {
            const next = claim.intent.next;
            const preview = decideDelivery(
              forLease(c, next, "acknowledged", now),
              { ...f, row: next },
            );
            if (preview.kind !== "eligible") {
              issue(
                preview.kind === "paused" ? "waiting-for-usage" : "uncertain",
              );
              continue;
            }
          }
          if (available-- <= 0) continue;
          const task = deliver(c, f, policy, maxAttempts)
            .catch((error: unknown) => {
              failure ??= error;
            })
            .finally(() => {
              active.delete(identity);
            });
          active.set(identity, { consumer, task });
        }
      }
    }
    return waitingForLease;
  }

  try {
    for (;;) {
      if (!port.current()) {
        reason = "authority-lost";
        port.cancel();
        break;
      }
      if (signal.aborted) {
        reason = "operator-stop";
        break;
      }
      if (!port.canDispatch()) {
        reason = "run-changed";
        port.cancel();
        break;
      }
      if (failure) {
        port.cancel();
        throw failure;
      }
      const recovery = port.recoverExpired();
      if (recovery === "authority-lost") {
        reason = "authority-lost";
        port.cancel();
        break;
      }
      const waiting = scan(true);
      if (
        !config.keepOpen &&
        active.size === 0 &&
        !waiting &&
        recovery === "idle"
      )
        break;
      await port.wait();
    }
  } finally {
    await Promise.all([...active.values()].map(({ task }) => task));
  }
  if (failure) throw failure;
  if (reason !== "quiescent" && port.current()) scan(false);
  return { reason, issues: [...issues.values()], unconfirmedExit };
}
