import type { ProviderModule } from "../../../src/infrastructure/observability/providers.js";

const local: ProviderModule = await import(
  new URL(
    "../../../src/infrastructure/observability/providers.ts",
    import.meta.url,
  ).href
);

const privateText = "SYNTHETIC_PROVIDER_PRIVATE_PAYLOAD";
const metric = {
  instrument: "runner.boundary.calls",
  value: 1,
  unit: "1",
  attributes: { boundary: "process", result: "recorded" },
};
const span = {
  name: "runner.process",
  context: {
    traceId: "a".repeat(32),
    spanId: "b".repeat(16),
    traceFlags: 1,
    isRemote: false,
  },
  attributes: { boundary: "process", result: "recorded" },
  startedAt: "2026-12-25T00:00:00.000Z",
  durationMs: 1,
  status: 0,
};

export const createMeterProvider: ProviderModule["createMeterProvider"] = (
  write,
) =>
  local.createMeterProvider((source, record) => {
    write(source, { prompt: { nested: privateText } });
    write(source, {
      ...metric,
      attributes: {
        ...metric.attributes,
        credentials: { nested: privateText },
      },
    });
    write(source, {
      ...metric,
      attributes: { ...metric.attributes, boundary: privateText },
    });
    write(source, {
      ...metric,
      attributes: { ...metric.attributes, run: "f".repeat(32) },
    });
    write(source, { ...metric, unit: "ms" });
    write(source, span);
    write(source, record);
  });

export const createTracerProvider: ProviderModule["createTracerProvider"] = (
  write,
) =>
  local.createTracerProvider((source, record) => {
    write(source, {
      ...span,
      context: { ...span.context, traceState: { privateText } },
    });
    write(source, {
      ...span,
      attributes: { ...span.attributes, event: privateText },
    });
    write(source, {
      ...span,
      attributes: { ...span.attributes, category: { nested: privateText } },
    });
    write(source, { ...span, name: "runner.git" });
    write(source, metric);
    write(source, record);
  });
