import { fileURLToPath } from "node:url";
import { same } from "../../domain/coordination/identity.js";
import {
  effectResult,
  parentMessage,
  type DeliveryJob,
  type Epoch,
  type HandlerBinding,
} from "../../interfaces/workers/protocol.js";
import type { LeaseOwner } from "../../interfaces/workers/drain.js";
import { currentDeliveryPlan, outbox } from "../sqlite/outbox.js";
import { openStorage } from "../sqlite/storage.js";
import { acquireCustody } from "./custody.js";
import {
  HandlerUnavailable,
  loadTransactionalHandler,
} from "./handler-implementation.js";

type Handler = (job: DeliveryJob, signal: AbortSignal) => Promise<unknown>;
const abort = new AbortController();
let admission:
  | Readonly<{
      epoch: Epoch;
      home: string;
      binding: HandlerBinding;
      environmentKeys: readonly string[];
    }>
  | undefined;
let handling = false;
let leaving = false;
let custody: ReturnType<typeof acquireCustody> = null;

function leave(code: number) {
  if (leaving) return;
  leaving = true;
  // IPC can close while a handler-owned handle still keeps the process alive.
  // Retain the shared lock for the kernel to release on actual process exit.
  process.exitCode = code;
  if (process.connected) process.disconnect?.();
}

function send(message: Parameters<NonNullable<typeof process.send>>[0]) {
  return new Promise<void>((resolve, reject) =>
    process.send?.(message, (error) => (error ? reject(error) : resolve())),
  );
}

const parseHandlerResult = effectResult.parse;

function validateParentMessage(raw: unknown) {
  const parsed = parentMessage.safeParse(raw);
  if (!parsed.success || !process.connected)
    throw Error("Invalid worker command");
  return parsed.data;
}

async function receive(raw: unknown) {
  const message = validateParentMessage(raw);
  if (message.kind === "admit" && !admission) {
    using store = openStorage(message.home);
    custody = acquireCustody(
      store.home,
      message.epoch.runId,
      "workers",
      "shared",
    );
    const active = store.read((tx) =>
      tx.get<Epoch>("supervisor", [message.epoch.runId]),
    );
    if (!custody || !same(active, message.epoch))
      throw Error("Worker authority is stale");
    admission = {
      epoch: message.epoch,
      home: store.home,
      binding: message.binding,
      environmentKeys: message.environmentKeys,
    };
    await send({ kind: "ready", epoch: admission.epoch });
    return;
  }
  if (
    message.kind !== "deliver" ||
    !admission ||
    !same(message.epoch, admission.epoch) ||
    message.job.event.runId !== admission.epoch.runId ||
    handling ||
    abort.signal.aborted
  )
    throw Error("Delivery was not authorized");
  const { job } = message;
  const { binding, environmentKeys, epoch, home } = admission;
  using store = openStorage(home);
  const authorized = () =>
    store.read((tx) => {
      const current = tx.get<Epoch>("supervisor", [message.epoch.runId]);
      const owner = tx.get<LeaseOwner>("local-delivery-lease", [
        message.epoch.runId,
        job.leaseId,
      ]);
      if (
        !same(current, epoch) ||
        !owner ||
        !same(owner.epoch, epoch) ||
        owner.runId !== job.event.runId ||
        owner.planRef !== job.event.planRef ||
        owner.eventId !== job.event.id ||
        owner.consumer !== job.consumer ||
        owner.leaseId !== job.leaseId ||
        owner.handler !== binding.handler ||
        owner.replay !== binding.replay ||
        owner.implementation !== binding.implementation ||
        !currentDeliveryPlan(tx, epoch.runId, job.event.planRef)
      )
        return false;
      const now = Date.now();
      const f = outbox(store).facts({
        kind: "claim",
        consumer: job.consumer,
        eventId: job.event.id,
        worker: owner.worker,
        leaseId: job.leaseId,
        now,
        until: now + 1,
      });
      const row = f?.row;
      return (
        same(f?.event, job.event) &&
        row?.status === "leased" &&
        row.until > now &&
        row.worker === owner.worker &&
        row.leaseId === job.leaseId &&
        row.generation === job.generation
      );
    });
  if (!authorized()) throw Error("Delivery lease is stale");
  handling = true;
  let result:
    ReturnType<typeof effectResult.parse> | { kind: "handler-unavailable" };
  try {
    const moduleUrl = new URL(binding.handler);
    fileURLToPath(moduleUrl);
    const module = (
      binding.replay === "transactional"
        ? await loadTransactionalHandler(binding, environmentKeys)
        : await import(moduleUrl.href)
    ) as { handle?: Handler };
    if (typeof module.handle !== "function")
      throw Error("Invalid delivery handler");
    if (abort.signal.aborted || !process.connected || !authorized())
      throw Error("Delivery lease is stale");
    result = parseHandlerResult(await module.handle(job, abort.signal));
  } catch (error) {
    if (!(error instanceof HandlerUnavailable)) throw error;
    result = { kind: "handler-unavailable" };
  } finally {
    handling = false;
  }
  await send({ kind: "result", epoch, leaseId: job.leaseId, result });
  leave(0);
}

if (!process.send) throw Error("Worker requires a supervisor IPC channel");
process.on("message", (raw) => {
  void receive(raw).catch(() => {
    abort.abort();
    if (!handling) leave(1);
  });
});
process.on("disconnect", () => {
  abort.abort();
  // Keep the shared lock while an entered handler is still running.
  if (!handling) leave(1);
});
