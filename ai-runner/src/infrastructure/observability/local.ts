import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { SpanStatusCode, SpanContext } from "@opentelemetry/api";

import { boundaries, categories, modelResults, results } from "./signals.js";

type Boundary = (typeof boundaries)[number];
type Category = (typeof categories)[number];
type Result =
  (typeof results)[number] | (typeof modelResults)[number] | "ok" | "error";
export type Attributes = Readonly<{
  boundary: Boundary;
  result: Result;
  category?: Category;
}>;
const correlationFields = [
  "run",
  "card",
  "event",
  "assignment",
  "attempt",
] as const;
export type Correlation = Partial<
  Record<(typeof correlationFields)[number], string>
>;
type Identity = Readonly<{
  runId: string;
  cardId?: string;
  eventId?: string;
  assignmentId?: string;
  attemptId?: string;
  category?: Category;
}>;
type Clock = Readonly<{ utc(): Date; monotonic(): bigint }>;
const systemClock: Clock = {
  utc: () => new Date(),
  monotonic: () => process.hrtime.bigint(),
};
export type Sample = Readonly<{
  attributes: Attributes;
  correlation: Readonly<Correlation>;
  startedAt: string;
  durationMs: number | null;
}>;
export type LocalMetric = Readonly<{
  instrument: "runner.boundary.calls" | "runner.boundary.duration";
  value: number;
  unit: "1" | "ms";
  attributes: Attributes;
}>;
export type LocalSpan = Readonly<{
  name: `runner.${Boundary}`;
  context: SpanContext;
  parentSpanId?: string;
  attributes: Attributes & Correlation;
  startedAt: string;
  durationMs: number | null;
  status: SpanStatusCode;
}>;

export interface BoundaryTelemetry {
  close?(): Promise<void>;
  observe<T>(
    boundary: Boundary,
    identity: Identity,
    operation: () => T | Promise<T>,
  ): Promise<T>;
}

function known<const T extends readonly string[]>(
  labels: T,
  value: unknown,
): value is T[number] {
  return typeof value === "string" && labels.includes(value);
}

function resultOf(boundary: Boundary, value: unknown): Result {
  try {
    const observation = value !== null && typeof value === "object";
    const name = observation
      ? Object.getOwnPropertyDescriptor(value, "kind")?.value
      : value;
    if (boundary === "model" && observation && known(modelResults, name))
      return name;
    return known(results, name) ? name : "ok";
  } catch {
    return "ok";
  }
}

function duration(clock: Clock, start: bigint): number | null {
  try {
    const elapsed = Number(clock.monotonic() - start) / 1e6;
    return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
  } catch {
    return null;
  }
}

function correlate(key: Uint8Array, identity: Identity): Readonly<Correlation> {
  const ids = {
    run: identity.runId,
    card: identity.cardId,
    event: identity.eventId,
    assignment: identity.assignmentId,
    attempt: identity.attemptId,
  };
  const safe: Correlation = {};
  for (const field of correlationFields) {
    const id = ids[field];
    if (typeof id === "string" && id.length > 0 && id.length <= 2048) {
      safe[field] = createHmac("sha256", key)
        .update(field)
        .update("\0")
        .update(id)
        .digest("hex")
        .slice(0, 32);
    }
  }
  return Object.freeze(safe);
}

export type Destination = Readonly<{ file: string; providerModule?: URL }>;
export type Signal = "log" | "metric" | "span";
export type WorkerMessage =
  | { kind: "sample"; sample: Sample }
  | {
      kind: "start";
      id: number;
      parent?: number;
      startedAt: string;
      boundary: Boundary;
      correlation: Correlation;
    }
  | { kind: "end"; id: number; sample: Sample };

function workerDestination(destination: Destination | undefined) {
  if (!destination) return undefined;
  const { file, providerModule } = destination;
  if (providerModule && providerModule.protocol !== "file:")
    throw Error("Telemetry provider must be a local module");
  return { file, providerModule: providerModule?.href };
}

function isolatedSink(
  signal: Signal,
  destination: ReturnType<typeof workerDestination>,
  capacity: number,
) {
  if (!destination) return undefined;
  let worker: Worker;
  try {
    const entry = import.meta.url.endsWith(".ts")
      ? "./worker.ts"
      : "./worker.js";
    worker = new Worker(new URL(entry, import.meta.url), {
      env: {},
      workerData: { signal, ...destination },
    });
  } catch {
    return undefined;
  }
  let available = true;
  let pending = 0;
  const disable = () => {
    available = false;
  };
  worker.on("error", disable);
  worker.on("exit", disable);
  worker.on("message", () => {
    pending--;
  });
  worker.unref();

  function send(message: WorkerMessage) {
    if (!available) return false;
    try {
      worker.postMessage(message);
      return true;
    } catch {
      disable();
      return false;
    }
  }

  return {
    offer(message: WorkerMessage) {
      if (pending >= capacity || !send(message)) return false;
      pending++;
      return true;
    },
    finish(message: WorkerMessage) {
      send(message);
    },
    async close() {
      disable();
      await worker.terminate();
    },
  };
}

export function createLocalTelemetry(
  options: Readonly<{
    key: Uint8Array;
    log?: string;
    metric?: Destination;
    span?: Destination;
    tracing?: boolean;
    capacity?: number;
    clock?: Clock;
  }>,
): BoundaryTelemetry {
  if (options.key.byteLength < 32)
    throw Error("A private correlation key is required");
  const key = Buffer.from(options.key);
  const clock = options.clock ?? systemClock;
  const requestedCapacity = options.capacity ?? 128;
  const capacity = Number.isSafeInteger(requestedCapacity)
    ? Math.min(1024, Math.max(1, requestedCapacity))
    : 128;
  // Validate all enabled providers before starting workers that need a close handle.
  const logFile = options.log;
  const logDestination = workerDestination(
    logFile ? { file: logFile } : undefined,
  );
  const metricDestination = workerDestination(options.metric);
  const spanDestination =
    options.tracing === false ? undefined : workerDestination(options.span);
  const log = isolatedSink("log", logDestination, capacity);
  const points = isolatedSink("metric", metricDestination, capacity);
  const spans = isolatedSink("span", spanDestination, capacity);
  const localContext = new AsyncLocalStorage<number>();
  let nextSpan = 0;
  return {
    async close() {
      await Promise.all([log?.close(), points?.close(), spans?.close()]);
    },
    async observe(boundary, identity, operation) {
      let report: ((result: Result) => void) | undefined;
      let activeSpan: number | undefined;
      try {
        if ((log || points || spans) && known(boundaries, boundary)) {
          const correlation = correlate(key, identity);
          const startedAt = clock.utc().toISOString();
          const start = clock.monotonic();
          const category = identity.category;
          const parent = localContext.getStore();
          const id = ++nextSpan;
          if (
            spans?.offer({
              kind: "start",
              id,
              boundary,
              startedAt,
              correlation,
              ...(parent ? { parent } : {}),
            })
          )
            activeSpan = id;
          report = (result) => {
            const durationMs = duration(clock, start);
            const attributes: Attributes = Object.freeze({
              boundary,
              result,
              ...(known(categories, category) ? { category } : {}),
            });
            const sample = { attributes, correlation, startedAt, durationMs };
            log?.offer({ kind: "sample", sample });
            points?.offer({ kind: "sample", sample });
            if (activeSpan !== undefined)
              spans?.finish({ kind: "end", id: activeSpan, sample });
          };
        }
      } catch {
        // Diagnostic setup cannot replace the operation.
      }
      const publish = (value: unknown, failed: boolean) => {
        try {
          report?.(failed ? "error" : resultOf(boundary, value));
        } catch {
          // A diagnostic failure cannot replace the original result or exception.
        }
      };
      try {
        const value = await (activeSpan !== undefined
          ? localContext.run(activeSpan, operation)
          : operation());
        publish(value, false);
        return value;
      } catch (error) {
        publish(error, true);
        throw error;
      }
    },
  };
}
