import { closeSync, constants, fstatSync, openSync, writeSync } from "node:fs";
import * as sqlite from "node:sqlite";
import { isAbsolute } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import {
  ROOT_CONTEXT,
  createContextKey,
  SpanStatusCode,
  trace,
  type Context,
  type HrTime,
  type Span,
  type SpanContext,
} from "@opentelemetry/api";
import pino from "pino";
import type { LocalMetric, LocalSpan, Signal, WorkerMessage } from "./local.js";
import type { ProviderModule } from "./providers.js";

const {
  signal,
  file,
  providerModule,
}: { signal: Signal; file: string; providerModule?: string } = workerData;
const port = parentPort!;
if (!isAbsolute(file))
  throw Error("Telemetry destination must be a local absolute path");
function openPrivateFile(path: string) {
  const descriptor = openSync(
    path,
    constants.O_WRONLY |
      constants.O_APPEND |
      constants.O_CREAT |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  const stat = fstatSync(descriptor);
  if (
    !stat.isFile() ||
    (stat.mode & 0o077) !== 0 ||
    stat.nlink !== 1 ||
    stat.uid !== process.getuid?.()
  ) {
    closeSync(descriptor);
    throw Error("Telemetry destination must be a private regular file");
  }
  return descriptor;
}

const fd = openPrivateFile(file);
const lockPath = file + ".lock";
closeSync(openPrivateFile(lockPath));
const Database = (
  "Database" in sqlite ? sqlite.Database : sqlite.DatabaseSync
) as typeof sqlite.DatabaseSync;
const lock = new Database(lockPath, { timeout: 100 });
const maxBytes = 4 * 1024 * 1024;

function write(line: string) {
  const size = Buffer.byteLength(line);
  if (size > maxBytes) return;
  // SQLite supplies a host-local writer lock across workers and processes.
  // Read the current file size and append while holding the same destination lock.
  lock.exec("BEGIN IMMEDIATE");
  try {
    if (fstatSync(fd).size + size <= maxBytes) writeSync(fd, line);
  } finally {
    lock.exec("ROLLBACK");
  }
}
const validator: typeof import("./signals.js") | undefined =
  signal !== "log"
    ? await import(
        import.meta.url.endsWith(".ts") ? "./signals.ts" : "./signals.js"
      )
    : undefined;
const outputKey = createContextKey("ai-runner.local-diagnostic-output");
const permits = new Map<Context, Readonly<{ match: string; line: string }>>();

function authorize(source: Context, expected: LocalMetric | LocalSpan) {
  if (signal === "log") return;
  const normalized = validator!.providerRecord(signal, expected);
  if (!normalized) return;
  if (permits.size >= 1024) permits.delete(permits.keys().next().value!);
  permits.set(
    source,
    Object.freeze({
      match: JSON.stringify(comparable(normalized)),
      line: JSON.stringify(normalized) + "\n",
    }),
  );
}

function comparable(
  value: NonNullable<ReturnType<typeof import("./signals.js").providerRecord>>,
) {
  if ("instrument" in value) return value;
  // The runner supplies its monotonic interval. Span providers may round the end instant.
  const { durationMs: _elapsed, ...identity } = value;
  return identity;
}

function writeRecord(source: Context, record: unknown) {
  if (signal === "log") return;
  const expected = permits.get(source);
  if (!expected) return;
  const safe = validator!.providerRecord(signal, record);
  if (!safe || JSON.stringify(comparable(safe)) !== expected.match) return;
  permits.delete(source);
  write(expected.line);
}
const providers: ProviderModule | undefined =
  signal !== "log"
    ? await import(
        providerModule ??
          (import.meta.url.endsWith(".ts")
            ? "./providers.ts"
            : "./providers.js")
      )
    : undefined;
function handler() {
  if (signal === "metric") {
    const meter = providers!
      .createMeterProvider(writeRecord)
      .getMeter("ai-runner");
    const calls = meter.createCounter("runner.boundary.calls", { unit: "1" });
    const duration = meter.createHistogram("runner.boundary.duration", {
      unit: "ms",
    });
    return (message: WorkerMessage) => {
      if (message.kind !== "sample") return;
      const { durationMs } = message.sample;
      const attributes = Object.freeze({ ...message.sample.attributes });
      const call = ROOT_CONTEXT.setValue(outputKey, true);
      authorize(call, {
        instrument: "runner.boundary.calls",
        value: 1,
        unit: "1",
        attributes,
      });
      calls.add(1, { ...attributes }, call);
      if (durationMs !== null) {
        const measurement = ROOT_CONTEXT.setValue(outputKey, true);
        authorize(measurement, {
          instrument: "runner.boundary.duration",
          value: durationMs,
          unit: "ms",
          attributes,
        });
        duration.record(durationMs, { ...attributes }, measurement);
      }
    };
  }
  if (signal === "span") {
    const tracer = providers!
      .createTracerProvider(writeRecord)
      .getTracer("ai-runner");
    const active = new Map<
      number,
      {
        span: Span;
        source: Context;
        context: SpanContext;
        parentSpanId?: string;
      }
    >();
    return (message: WorkerMessage) => {
      if (message.kind === "start") {
        const parent =
          message.parent === undefined ? undefined : active.get(message.parent);
        const context = parent
          ? trace.setSpanContext(ROOT_CONTEXT, parent.context)
          : ROOT_CONTEXT;
        const source = context.setValue(outputKey, true);
        const span = tracer.startSpan(
          `runner.${message.boundary}`,
          {
            attributes: { ...message.correlation, boundary: message.boundary },
            startTime: new Date(message.startedAt),
          },
          source,
        );
        const { traceId, spanId, traceFlags, isRemote } = span.spanContext();
        const spanContext = Object.freeze({
          traceId,
          spanId,
          traceFlags,
          ...(isRemote === undefined ? {} : { isRemote }),
        });
        const parentSpanId = parent?.context.spanId;
        active.set(message.id, {
          span,
          source,
          context: spanContext,
          ...(parentSpanId ? { parentSpanId } : {}),
        });
      } else if (message.kind === "end") {
        const operation = active.get(message.id);
        active.delete(message.id);
        if (!operation) return;
        const { span, source, parentSpanId, context } = operation;
        const { attributes, correlation, durationMs, startedAt } =
          message.sample;
        const status =
          attributes.result === "error"
            ? SpanStatusCode.ERROR
            : SpanStatusCode.UNSET;
        const expected: LocalSpan = Object.freeze({
          name: `runner.${attributes.boundary}`,
          context,
          ...(parentSpanId ? { parentSpanId } : {}),
          attributes: Object.freeze({ ...attributes, ...correlation }),
          startedAt,
          durationMs,
          status,
        });
        span.setAttributes({ ...attributes });
        if (status === SpanStatusCode.ERROR) span.setStatus({ code: status });
        if (durationMs === null) span.setAttribute("durationUnavailable", true);
        authorize(source, expected);
        if (durationMs === null) {
          span.end(new Date(startedAt));
        } else {
          const elapsedNs = Math.round(durationMs * 1e6);
          const startMs = Date.parse(startedAt);
          const nanos = (startMs % 1000) * 1e6 + elapsedNs;
          const end: HrTime = [
            Math.floor(startMs / 1000) + Math.floor(nanos / 1e9),
            nanos % 1e9,
          ];
          span.end(end);
        }
      }
    };
  }
  const logger = pino({ base: null, timestamp: false }, { write });
  return (message: WorkerMessage) => {
    if (message.kind !== "sample") return;
    const { attributes, correlation, startedAt, durationMs } = message.sample;
    logger.info({ ...attributes, ...correlation, startedAt, durationMs });
  };
}
const handle = handler();
port.on("message", (message: WorkerMessage) => {
  try {
    handle(message);
  } catch {
    // Drop the diagnostic and acknowledge its slot without exposing provider failure details.
  } finally {
    if (message.kind !== "start") port.postMessage(null);
  }
});
