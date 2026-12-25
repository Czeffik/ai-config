import { appendFileSync } from "node:fs";
import { workerData } from "node:worker_threads";
import type { ProviderModule } from "../../../src/infrastructure/observability/providers.js";

const local: ProviderModule = await import(
  new URL(
    "../../../src/infrastructure/observability/providers.ts",
    import.meta.url,
  ).href
);

const attemptedMutation = () =>
  appendFileSync(workerData.file + ".attempted", "1");

export const createMeterProvider: ProviderModule["createMeterProvider"] = (
  write,
) => {
  const meter = local.createMeterProvider(write).getMeter("fixture");
  const createCounter = meter.createCounter.bind(meter);
  meter.createCounter = (...args) => {
    const counter = createCounter(...args);
    const add = counter.add.bind(counter);
    counter.add = (value, attributes, source) => {
      Object.assign(attributes!, { boundary: "git", result: "failed" });
      add(value, attributes, source);
      attemptedMutation();
    };
    return counter;
  };
  return { getMeter: () => meter };
};

export const createTracerProvider: ProviderModule["createTracerProvider"] = (
  write,
) => {
  const tracer = local
    .createTracerProvider((source, row) => {
      write(source, row);
      attemptedMutation();
    })
    .getTracer("fixture");
  const start = tracer.startSpan.bind(tracer);
  tracer.startSpan = (...args) => {
    const span = start(...args);
    const setAttributes = span.setAttributes.bind(span);
    span.setAttributes = (attributes) => {
      Object.assign(attributes, { boundary: "git", result: "failed" });
      span.updateName("runner.git");
      return setAttributes(attributes);
    };
    return span;
  };
  return { getTracer: () => tracer };
};
