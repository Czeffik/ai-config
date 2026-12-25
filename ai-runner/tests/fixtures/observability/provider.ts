import { appendFileSync, existsSync } from "node:fs";
import { workerData } from "node:worker_threads";
import type { ProviderModule } from "../../../src/infrastructure/observability/providers.js";

const local: ProviderModule = await import(
  new URL(
    "../../../src/infrastructure/observability/providers.ts",
    import.meta.url,
  ).href
);

const observeMethod = (record: object) =>
  appendFileSync(workerData.file + ".calls", JSON.stringify(record) + "\n");

export const createMeterProvider: ProviderModule["createMeterProvider"] = (
  write,
) => {
  const provider = local.createMeterProvider(write);
  let first = true;
  return {
    getMeter(...args) {
      observeMethod({ method: "getMeter" });
      const meter = provider.getMeter(...args);
      const createCounter = meter.createCounter.bind(meter);
      const createHistogram = meter.createHistogram.bind(meter);
      meter.createCounter = (instrument, options) => {
        const counter = createCounter(instrument, options);
        const add = counter.add.bind(counter);
        counter.add = (...args) => {
          if (first) {
            first = false;
            observeMethod({ method: "add-start" });
            const signal = new Int32Array(new SharedArrayBuffer(4));
            const deadline = Date.now() + 4000;
            while (
              !existsSync(workerData.file + ".release") &&
              Date.now() < deadline
            )
              Atomics.wait(signal, 0, 0, 10);
            observeMethod({ method: "add-end" });
          }
          add(...args);
        };
        return counter;
      };
      meter.createHistogram = (instrument, options) => {
        const histogram = createHistogram(instrument, options);
        const record = histogram.record.bind(histogram);
        histogram.record = (...args) => {
          record(...args);
          observeMethod({ method: "record", instrument });
        };
        return histogram;
      };
      return meter;
    },
  };
};

export const createTracerProvider: ProviderModule["createTracerProvider"] = (
  write,
) => {
  const provider = local.createTracerProvider(write);
  return {
    getTracer(...args) {
      observeMethod({ method: "getTracer" });
      const tracer = provider.getTracer(...args);
      const start = tracer.startSpan.bind(tracer);
      tracer.startSpan = (name, options, context) => {
        observeMethod({ method: "startSpan", name });
        const span = start(name, options, context);
        const end = span.end.bind(span);
        span.end = (...args) => {
          end(...args);
          observeMethod({ method: "end", name });
        };
        return span;
      };
      return tracer;
    },
  };
};
