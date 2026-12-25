import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect } from "vitest";
import type {
  BoundaryTelemetry,
  LocalMetric,
  LocalSpan,
} from "../../../src/infrastructure/observability/local.js";

const fixtures: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((dispose) => dispose()));
});

async function read(path: string) {
  try {
    return (await readFile(path, "utf8"))
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

export function captureSinks() {
  const root = mkdtempSync(join(tmpdir(), "runner-telemetry-"));
  const logs: unknown[] = [];
  const metrics: LocalMetric[] = [];
  const spans: LocalSpan[] = [];
  const sinks = {
    log: join(root, "log.jsonl"),
    metric: { file: join(root, "metric.jsonl") },
    span: { file: join(root, "span.jsonl") },
  };
  let instance: BoundaryTelemetry | undefined;
  fixtures.push(async () => {
    await instance?.close?.();
    await rm(root, { force: true, recursive: true });
  });
  return {
    logs,
    metrics,
    spans,
    sinks,
    instance(value: BoundaryTelemetry) {
      instance = value;
      return value;
    },
    async until(observed: () => boolean) {
      await expect
        .poll(async () => {
          const [log, metric, span] = await Promise.all([
            read(sinks.log),
            read(sinks.metric.file),
            read(sinks.span.file),
          ]);
          logs.splice(0, logs.length, ...log);
          metrics.splice(0, metrics.length, ...metric);
          spans.splice(0, spans.length, ...span);
          return observed();
        })
        .toBe(true);
    },
  };
}
