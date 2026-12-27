import { mkdir, writeFile } from "node:fs/promises";
import type { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import {
  recordDelivery,
  type DeliveryIntent,
} from "../../../src/domain/coordination/delivery.js";
import { createLocalTelemetry } from "../../../src/infrastructure/observability/local.js";
import { observeDeliveryPort } from "../../../src/infrastructure/observability/ports.js";
import { readRecords } from "../../fixtures/observability/records.js";
import { captureSinks } from "../../fixtures/observability/sinks.js";

const key = Buffer.alloc(32, 23);
const event = {
  version: 1 as const,
  id: "event",
  runId: "run",
  planRef: "sensitive-plan",
  transitionId: "transition",
  attemptId: "attempt",
  kind: "role-result" as const,
  evidenceIds: ["sk-fixture-secret-must-never-appear"],
};
const facts = {
  event,
  result: "candidate-pending" as const,
  enabled: true,
  row: null,
  usage: null,
};
const claim = {
  kind: "claim" as const,
  eventId: event.id,
  consumer: "candidate" as const,
  worker: "person@private.example",
  now: 10,
  leaseId: "lease-1",
  until: 20,
};

it("records local Pino JSON and OpenTelemetry points and spans with monotonic time and opaque correlation", async (context) => {
  // given: isolated local sinks and a UTC clock that steps backwards after start
  const capture = captureSinks(context);
  let elapsed = 0n;
  let wallReads = 0;
  const telemetry = capture.instance(
    createLocalTelemetry({
      key,
      ...capture.sinks,
      clock: {
        utc: () => new Date(Date.UTC(2026, 11, 25) - 1000 * wallReads++),
        monotonic: () => elapsed,
      },
    }),
  );
  const result = {
    kind: "recorded",
    nested: {
      prompt: "Bearer AUTHENTICATION_SECRET",
      rawDiff: "PRIVATE_PERSON",
    },
  };

  // when: a real domain delivery calls the observed port and model work returns a nested result
  const writes: DeliveryIntent[] = [];
  const port = observeDeliveryPort(telemetry, {
    async apply(intent) {
      writes.push(intent);
      elapsed += 15_000_000n;
      return "recorded";
    },
  });
  expect(await recordDelivery(claim, facts, port)).toMatchObject({
    kind: "recorded",
  });
  expect(
    await telemetry.observe(
      "model",
      { runId: event.runId, attemptId: event.attemptId },
      async () => result,
    ),
  ).toBe(result);
  await capture.until(
    () =>
      capture.logs.length === 2 &&
      capture.metrics.length === 4 &&
      capture.spans.length === 2,
  );

  // then: only typed telemetry crosses the sink boundary, and delivery commits once
  expect(writes).toHaveLength(1);
  expect(capture.logs[0]).toMatchObject({
    level: 30,
    boundary: "delivery",
    result: "recorded",
    durationMs: 15,
    startedAt: "2026-12-25T00:00:00.000Z",
  });
  expect(capture.metrics[0]).toMatchObject({
    instrument: "runner.boundary.calls",
    value: 1,
    attributes: { boundary: "delivery", result: "recorded" },
  });
  expect(capture.metrics[1]).toMatchObject({
    instrument: "runner.boundary.duration",
    value: 15,
    unit: "ms",
  });
  expect(capture.spans[0]).toMatchObject({
    name: "runner.delivery",
    durationMs: 15,
    context: {
      traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
      spanId: expect.stringMatching(/^[a-f0-9]{16}$/),
    },
  });
  expect(capture.spans[0]?.attributes.run).toBe(
    capture.spans[1]?.attributes.run,
  );
  expect(capture.spans[0]?.attributes.event).toMatch(/^[a-f0-9]{32}$/);
  expect(capture.metrics[0]?.attributes).not.toHaveProperty("run");
  expect(
    JSON.stringify([capture.logs, capture.metrics, capture.spans]),
  ).not.toMatch(
    /sensitive-plan|fixture-secret|AUTHENTICATION_SECRET|PRIVATE_PERSON|private\.example/,
  );

  // and: a restart with the same local key preserves correlation without retaining the trace
  const restart = captureSinks(context);
  await restart
    .instance(createLocalTelemetry({ key, ...restart.sinks }))
    .observe("process", { runId: event.runId }, async () => {});
  await restart.until(() => restart.spans.length === 1);
  expect(restart.spans[0]?.attributes.run).toBe(
    capture.spans[0]?.attributes.run,
  );
  expect(restart.spans[0]?.context.spanId).not.toBe(
    capture.spans[0]?.context.spanId,
  );
});

it(
  "rejects a nonlocal provider before starting any telemetry worker",
  // Node reports worker creation process-wide on the next tick.
  { concurrent: false },
  async (context) => {
    // given: valid local destinations before an invalid metric or span provider
    const capture = captureSinks(context);
    const { log, metric, span } = capture.sinks;
    const providerModule = new URL("https://example.invalid/provider");
    const workers: Worker[] = [];
    const record = (worker: Worker) => workers.push(worker);
    process.on("worker", record);
    try {
      // when: setup rejects either enabled provider
      for (const invalid of [
        { metric: { ...metric, providerModule } },
        { span: { ...span, providerModule } },
      ]) {
        expect(() =>
          createLocalTelemetry({ key, log, metric, span, ...invalid }),
        ).toThrow("Telemetry provider must be a local module");
      }
    } finally {
      await new Promise<void>((resolve) => process.nextTick(resolve));
      process.off("worker", record);
      await Promise.all(workers.map((worker) => worker.terminate()));
    }

    // then: neither attempt started a worker that the caller cannot close
    expect(workers.length).toBe(0);
  },
);

it("preserves delivery and original failures when the local sinks cannot open their destinations", async (context) => {
  // given: two independently failing sinks and an operational local span sink
  const capture = captureSinks(context);
  await mkdir(capture.sinks.log);
  await mkdir(capture.sinks.metric.file);
  const telemetry = capture.instance(
    createLocalTelemetry({
      key,
      ...capture.sinks,
      capacity: 2,
    }),
  );
  const writes: DeliveryIntent[] = [];
  const port = observeDeliveryPort(telemetry, {
    async apply(intent) {
      writes.push(intent);
      return "recorded";
    },
  });
  const failure = new Error("PRIVATE_PROCESS_FAILURE");

  // when: boundary activity continues without waiting for sinks
  await expect(recordDelivery(claim, facts, port)).resolves.toMatchObject({
    kind: "recorded",
  });
  await expect(
    telemetry.observe("process", { runId: event.runId }, async () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
  // Only the span destination is readable in this scenario.
  const spans = await vi.waitFor(
    async () => {
      const records = await readRecords(capture.sinks.span.file);
      expect(records).toHaveLength(2);
      return records;
    },
    { timeout: 2_000 },
  );

  // then: span errors are fixed outcomes, and no diagnostic alters the acknowledgement
  expect(writes).toHaveLength(1);
  expect(spans[1]?.attributes.result).toBe("error");
  expect(JSON.stringify(spans)).not.toContain("PRIVATE_PROCESS_FAILURE");

  // and: turning off tracing leaves logging and metrics available
  const disabled = captureSinks(context);
  const silent = disabled.instance(
    createLocalTelemetry({
      key,
      ...disabled.sinks,
      span: {
        ...disabled.sinks.span,
        providerModule: new URL("https://example.invalid/disabled"),
      },
      tracing: false,
    }),
  );
  await silent.observe("queue", { runId: event.runId }, async () => {});
  await disabled.until(
    () => disabled.logs.length === 1 && disabled.metrics.length === 2,
  );
  expect(disabled.spans).toHaveLength(0);
});

it("records nested boundaries under the current local trace and leaves separate work independent", async (context) => {
  // given: one local telemetry instance with isolated sinks
  const capture = captureSinks(context);
  const telemetry = capture.instance(
    createLocalTelemetry({ key, ...capture.sinks }),
  );
  const run = {
    runId: event.runId,
    cardId: "card",
    assignmentId: "assignment",
    attemptId: event.attemptId,
  };

  // when: a command performs nested model and tool work
  await Promise.all([
    telemetry.observe("command", run, () =>
      telemetry.observe("model", run, () =>
        telemetry.observe("tool", { ...run, category: "read" }, () => 1),
      ),
    ),
    telemetry.observe("command", { runId: "other-run" }, () => 2),
  ]);
  await capture.until(() => capture.spans.length === 4);

  // then: relationships follow the active local context, even for concurrent roots
  const tool = capture.spans.find(({ name }) => name === "runner.tool");
  const model = capture.spans.find(({ name }) => name === "runner.model");
  const command = capture.spans.find(
    ({ name, attributes }) => name === "runner.command" && attributes.card,
  );
  const unrelated = capture.spans.find(
    ({ name, attributes }) => name === "runner.command" && !attributes.card,
  );
  expect(tool).toMatchObject({
    name: "runner.tool",
    parentSpanId: model?.context.spanId,
    attributes: { category: "read" },
  });
  expect(model).toMatchObject({
    name: "runner.model",
    parentSpanId: command?.context.spanId,
  });
  expect(tool?.context.traceId).toBe(command?.context.traceId);
  expect(unrelated?.context.traceId).not.toBe(command?.context.traceId);
  expect(command?.attributes.card).toBe(model?.attributes.card);
});

it("distinguishes an absent span file from a final record without a newline", async (context) => {
  // given: an isolated destination with no worker
  const path = captureSinks(context).sinks.span.file;
  expect(await readRecords(path)).toEqual([]);
  await writeFile(path, "");
  expect(await readRecords(path)).toEqual([]);

  // when: a complete span appears without a trailing line break
  await writeFile(path, '{"name":"runner.process"}');

  // then: a negative assertion must still see that span
  expect(await readRecords(path)).toEqual([{ name: "runner.process" }]);
});

it("rejects malformed or unreadable diagnostics instead of reporting an empty sink", async (context) => {
  // given: one good record followed by a malformed row and a directory in place of another file
  const { log, span } = captureSinks(context).sinks;
  await writeFile(log, '{"result":"recorded"}\ninvalid\n');
  await mkdir(span.file);

  // when: a test reads each destination
  // then: both errors remain visible
  await expect(readRecords(log)).rejects.toThrow(SyntaxError);
  await expect(readRecords(span.file)).rejects.toMatchObject({
    code: "EISDIR",
  });
});
