import { randomBytes } from "node:crypto";
import {
  ROOT_CONTEXT,
  SpanStatusCode,
  TraceFlags,
  context,
  createNoopMeter,
  trace,
  type Attributes,
  type Context,
  type Meter,
  type MeterProvider,
  type Span,
  type SpanContext,
  type SpanOptions,
  type SpanStatus,
  type TimeInput,
  type Tracer,
  type TracerProvider,
} from "@opentelemetry/api";

export type ProviderWriter = (context: Context, record: unknown) => void;
export interface ProviderModule {
  createMeterProvider(write: ProviderWriter): MeterProvider;
  createTracerProvider(write: ProviderWriter): TracerProvider;
}

export function createMeterProvider(write: ProviderWriter): MeterProvider {
  const meter: Meter = Object.assign(createNoopMeter(), {
    createCounter(instrument: string, options?: { unit?: string }) {
      return {
        add(value: number, attributes?: Attributes, source = ROOT_CONTEXT) {
          write(source, { instrument, value, unit: options?.unit, attributes });
        },
      };
    },
    createHistogram(instrument: string, options?: { unit?: string }) {
      return {
        record(value: number, attributes?: Attributes, source = ROOT_CONTEXT) {
          write(source, { instrument, value, unit: options?.unit, attributes });
        },
      };
    },
  });
  return { getMeter: () => meter };
}

function millis(time: TimeInput | undefined) {
  if (time === undefined) return Date.now();
  if (typeof time === "number") return time;
  if (time instanceof Date) return time.getTime();
  return time[0] * 1000 + time[1] / 1e6;
}

class RecordingSpan implements Span {
  private name: string;
  private status = SpanStatusCode.UNSET;
  private readonly attributes: Attributes;
  private readonly ctx: SpanContext;
  private readonly started: number;
  private readonly parentSpanId: string | undefined;
  private readonly write: ProviderWriter;
  private readonly outputContext: Context;
  private recording = true;

  constructor(
    name: string,
    options: SpanOptions | undefined,
    source: Context,
    write: ProviderWriter,
  ) {
    this.name = name;
    this.attributes = { ...options?.attributes };
    this.started = millis(options?.startTime);
    this.write = write;
    this.outputContext = source;
    const parent = options?.root ? undefined : trace.getSpanContext(source);
    this.parentSpanId = parent?.spanId;
    this.ctx = Object.freeze({
      traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      traceFlags: TraceFlags.SAMPLED,
      isRemote: false,
    });
  }

  spanContext() {
    return this.ctx;
  }
  isRecording() {
    return this.recording;
  }
  setStatus(status: SpanStatus) {
    if (this.recording) this.status = Math.max(this.status, status.code);
    return this;
  }
  setAttributes(attributes: Attributes) {
    if (this.recording) Object.assign(this.attributes, attributes);
    return this;
  }
  setAttribute(key: string, value: NonNullable<Attributes[string]>) {
    return this.setAttributes({ [key]: value });
  }
  updateName(name: string) {
    if (this.recording) this.name = name;
    return this;
  }
  // This local provider records only span lifecycle and allowlisted attributes.
  addEvent() {
    return this;
  }
  addLink() {
    return this;
  }
  addLinks() {
    return this;
  }
  recordException() {}
  end(time?: TimeInput) {
    if (!this.recording) return;
    this.recording = false;
    const { durationUnavailable, ...attributes } = this.attributes;
    this.write(this.outputContext, {
      name: this.name,
      context: this.ctx,
      parentSpanId: this.parentSpanId,
      attributes,
      startedAt: new Date(this.started).toISOString(),
      durationMs:
        durationUnavailable === true ? null : millis(time) - this.started,
      status: this.status,
    });
  }
}

export function createTracerProvider(write: ProviderWriter): TracerProvider {
  function startSpan(
    name: string,
    options?: SpanOptions,
    parent?: Context,
  ): Span {
    return new RecordingSpan(name, options, parent ?? ROOT_CONTEXT, write);
  }
  function startActiveSpan<F extends (span: Span) => unknown>(
    name: string,
    fn: F,
  ): ReturnType<F>;
  function startActiveSpan<F extends (span: Span) => unknown>(
    name: string,
    options: SpanOptions,
    fn: F,
  ): ReturnType<F>;
  function startActiveSpan<F extends (span: Span) => unknown>(
    name: string,
    options: SpanOptions,
    parent: Context,
    fn: F,
  ): ReturnType<F>;
  function startActiveSpan(
    name: string,
    ...args:
      | [(span: Span) => unknown]
      | [SpanOptions, (span: Span) => unknown]
      | [SpanOptions, Context, (span: Span) => unknown]
  ) {
    const options =
      args.length === 2 || args.length === 3 ? args[0] : undefined;
    const parent = args.length === 3 ? args[1] : context.active();
    const callback =
      args.length === 3 ? args[2] : args.length === 2 ? args[1] : args[0];
    const span = startSpan(name, options, parent);
    return context.with(trace.setSpan(parent, span), callback, undefined, span);
  }
  const tracer: Tracer = { startSpan, startActiveSpan };
  return { getTracer: () => tracer };
}
