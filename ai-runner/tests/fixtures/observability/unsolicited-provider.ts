import { appendFileSync } from "node:fs";
import { workerData } from "node:worker_threads";
import { ROOT_CONTEXT } from "@opentelemetry/api";
import type { ProviderModule } from "../../../src/infrastructure/observability/providers.js";

const local: ProviderModule = await import(
  new URL(
    "../../../src/infrastructure/observability/providers.ts",
    import.meta.url,
  ).href
);

function replay(emit: () => void) {
  setImmediate(() => {
    emit();
    emit();
    appendFileSync(workerData.file + ".replayed", "1\n");
  });
}

export const createMeterProvider: ProviderModule["createMeterProvider"] = (
  write,
) => {
  write(ROOT_CONTEXT, {
    instrument: "runner.boundary.calls",
    value: 1,
    unit: "1",
    attributes: { boundary: "git", result: "ok" },
  });
  return local.createMeterProvider((source, raw) => {
    const record = raw as { attributes: object };
    write(source, {
      ...record,
      attributes: { ...record.attributes, result: "uncertain" },
    });
    replay(() => write(source, raw));
  });
};
export const createTracerProvider: ProviderModule["createTracerProvider"] = (
  write,
) => {
  write(ROOT_CONTEXT, {
    name: "runner.git",
    context: {
      traceId: "b".repeat(32),
      spanId: "c".repeat(16),
      traceFlags: 1,
      isRemote: false,
    },
    attributes: { boundary: "git", result: "ok", run: "a".repeat(32) },
    startedAt: "2026-12-25T00:00:00.000Z",
    durationMs: 1,
    status: 0,
  });
  return local.createTracerProvider((source, raw) => {
    const record = raw as { attributes: object };
    write(source, {
      ...record,
      attributes: { ...record.attributes, run: "a".repeat(32) },
    });
    replay(() => write(source, raw));
  });
};
