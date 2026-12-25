import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createLocalTelemetry } from "../../../src/infrastructure/observability/local.js";

async function records(path: string) {
  try {
    return (await readFile(path, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

it("invokes OpenTelemetry provider instruments in an isolated worker even when provider code stalls synchronously", async () => {
  // given: an independently observable provider and separate diagnostics sinks
  const root = await mkdtemp(join(tmpdir(), "runner-provider-"));
  const metric = join(root, "metric.jsonl");
  const span = join(root, "span.jsonl");
  const log = join(root, "log.jsonl");
  const providerModule = new URL(
    "../../fixtures/observability/provider.ts",
    import.meta.url,
  );
  const telemetry = createLocalTelemetry({
    key: Buffer.alloc(32, 21),
    log,
    metric: { file: metric, providerModule },
    span: { file: span, providerModule },
  });
  const run = { runId: "provider-test-run" };
  try {
    // when: the metrics provider observes and stalls during the first process event
    await telemetry.observe("process", run, () => "recorded");
    await expect
      .poll(() => records(metric + ".calls"))
      .toContainEqual({ method: "add-start" });
    expect(await telemetry.observe("queue", run, () => "recorded")).toBe(
      "recorded",
    );
    await expect
      .poll(() => records(log))
      .toContainEqual(expect.objectContaining({ boundary: "queue" }));
    expect(await records(metric + ".calls")).not.toContainEqual({
      method: "add-end",
    });

    // then: independent tracing calls finish while the provider eventually records its metrics
    await expect
      .poll(() => records(span + ".calls"))
      .toContainEqual(
        expect.objectContaining({ method: "end", name: "runner.queue" }),
      );
    await writeFile(metric + ".release", "");
    await expect
      .poll(() => records(metric + ".calls"), { timeout: 5000 })
      .toContainEqual(
        expect.objectContaining({
          method: "record",
          instrument: "runner.boundary.duration",
        }),
      );
    expect(await records(metric + ".calls")).toContainEqual({
      method: "getMeter",
    });
    expect(await records(span + ".calls")).toEqual(
      expect.arrayContaining([
        { method: "getTracer" },
        expect.objectContaining({
          method: "startSpan",
          name: "runner.process",
        }),
      ]),
    );
  } finally {
    await writeFile(metric + ".release", "");
    await telemetry.close?.();
    await rm(root, { recursive: true, force: true });
  }
});

it("enforces the destination byte limit across independent workers and restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "runner-capacity-"));
  const file = join(root, "shared.jsonl");
  const marker = join(root, "ready");
  const providerModule = new URL(
    "../../fixtures/observability/capacity-provider.ts",
    import.meta.url,
  );
  const maxBytes = 4 * 1024 * 1024;
  const active: ReturnType<typeof createLocalTelemetry>[] = [];
  function start() {
    const telemetry = createLocalTelemetry({
      key: Buffer.alloc(32, 66),
      metric: { file, providerModule },
    });
    active.push(telemetry);
    return telemetry;
  }
  try {
    // given: one private file shared by two already-open local provider workers
    const pointBytes = (attributes: Record<string, string>) =>
      Buffer.byteLength(
        JSON.stringify({
          instrument: "runner.boundary.calls",
          value: 1,
          unit: "1",
          attributes,
        }) + "\n",
      );
    const large = pointBytes({
      boundary: "queue",
      result: "recorded",
      category: "candidate",
    });
    const small = pointBytes({ boundary: "process", result: "recorded" });
    const initialSize = maxBytes - large - small;
    await writeFile(file, Buffer.alloc(initialSize, 65), { mode: 0o600 });
    const first = start();
    const second = start();
    await expect
      .poll(async () => {
        try {
          return (await readFile(marker, "utf8")).length;
        } catch {
          return 0;
        }
      })
      .toBe(2);

    // when: both workers attempt appends that would individually fit the remaining bytes
    await Promise.all(
      [first, second].map((telemetry) =>
        telemetry.observe(
          "queue",
          { runId: "contention", category: "candidate" },
          () => "recorded",
        ),
      ),
    );
    await expect
      .poll(async () => {
        try {
          return (await readFile(marker + ".done", "utf8")).length;
        } catch {
          return 0;
        }
      })
      .toBe(2);
    const originalSize = (await readFile(file)).byteLength;
    expect(originalSize).toBe(initialSize + large);
    await Promise.all([first.close?.(), second.close?.()]);

    // then: a restarted worker respects the same capacity and ownership
    const restarted = start();
    await expect
      .poll(async () => (await readFile(marker, "utf8")).length)
      .toBe(3);
    await restarted.observe("process", { runId: "restart" }, () => "recorded");
    await expect
      .poll(async () => (await readFile(marker + ".done", "utf8")).length)
      .toBe(3);
    const restartedSize = (await readFile(file)).byteLength;
    expect(restartedSize).toBe(maxBytes);
  } finally {
    await Promise.all(active.map((telemetry) => telemetry.close?.()));
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses out-of-contract provider output while preserving valid metrics and spans", async () => {
  // given: providers emitting malformed and legitimate records into isolated diagnostic sinks
  const root = await mkdtemp(join(tmpdir(), "runner-provider-output-"));
  const metric = join(root, "metric.jsonl");
  const span = join(root, "span.jsonl");
  const providerModule = new URL(
    "../../fixtures/observability/invalid-output.ts",
    import.meta.url,
  );
  const telemetry = createLocalTelemetry({
    key: Buffer.alloc(32, 99),
    metric: { file: metric, providerModule },
    span: { file: span, providerModule },
  });
  try {
    // when: a real boundary emits metrics and a completed span
    await telemetry.observe(
      "process",
      { runId: "opaque-run" },
      () => "recorded",
    );
    await expect
      .poll(() => records(metric))
      .toContainEqual(
        expect.objectContaining({ instrument: "runner.boundary.duration" }),
      );
    await expect
      .poll(() => records(span))
      .toContainEqual(
        expect.objectContaining({
          name: "runner.process",
          attributes: expect.objectContaining({
            run: expect.stringMatching(/^[a-f0-9]{32}$/),
          }),
        }),
      );

    // then: only the channel's valid records reach disk
    expect((await records(metric)).map((row) => row.instrument)).toEqual([
      "runner.boundary.calls",
      "runner.boundary.duration",
    ]);
    expect(await records(span)).toHaveLength(1);
    expect(
      (await readFile(metric, "utf8")) + (await readFile(span, "utf8")),
    ).not.toContain("SYNTHETIC_PROVIDER_PRIVATE_PAYLOAD");
  } finally {
    await telemetry.close?.();
    await rm(root, { recursive: true, force: true });
  }
});

it("persists only provider callbacks associated with offered samples or spans", async () => {
  // given: a provider emitting unsolicited valid shapes and deferred valid instrument callbacks
  const root = await mkdtemp(join(tmpdir(), "runner-provider-permits-"));
  const metric = join(root, "metric.jsonl");
  const span = join(root, "span.jsonl");
  const providerModule = new URL(
    "../../fixtures/observability/unsolicited-provider.ts",
    import.meta.url,
  );
  const telemetry = createLocalTelemetry({
    key: Buffer.alloc(32, 90),
    metric: { file: metric, providerModule },
    span: { file: span, providerModule },
  });
  try {
    // when: a different boundary runs and its provider completion is deferred
    await Promise.all([
      telemetry.observe(
        "process",
        { runId: "authorized-run" },
        () => "recorded",
      ),
      telemetry.observe("queue", { runId: "authorized-run" }, () => "recorded"),
    ]);
    await expect.poll(async () => (await records(metric)).length).toBe(4);
    await expect.poll(async () => (await records(span)).length).toBe(2);

    // then: unsolicited rows, forged correlation, and callback replays cannot enter either file
    expect(
      (await records(metric)).map((r) => r.attributes.boundary).sort(),
    ).toEqual(["process", "process", "queue", "queue"]);
    expect((await records(span)).map((r) => r.name).sort()).toEqual([
      "runner.process",
      "runner.queue",
    ]);
    expect(await readFile(span, "utf8")).not.toContain("a".repeat(32));
  } finally {
    await telemetry.close?.();
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps private runner expectations immutable when a provider mutates offered attributes", async () => {
  // given: providers that revise a valid operation's mutable attribute arguments
  const root = await mkdtemp(join(tmpdir(), "runner-provider-mutation-"));
  const metric = join(root, "metric.jsonl");
  const span = join(root, "span.jsonl");
  const providerModule = new URL(
    "../../fixtures/observability/mutation-provider.ts",
    import.meta.url,
  );
  const telemetry = createLocalTelemetry({
    key: Buffer.alloc(32, 59),
    metric: { file: metric, providerModule },
    span: { file: span, providerModule },
  });
  try {
    // when: the process yields a genuine successful outcome
    expect(
      await telemetry.observe(
        "process",
        { runId: "mutation-run" },
        () => "recorded",
      ),
    ).toBe("recorded");
    await expect
      .poll(async () => (await readFile(metric + ".attempted", "utf8")).length)
      .toBe(1);
    await expect
      .poll(async () => (await readFile(span + ".attempted", "utf8")).length)
      .toBe(1);
    await expect
      .poll(() => records(metric))
      .toContainEqual(
        expect.objectContaining({ instrument: "runner.boundary.duration" }),
      );

    // then: forged records are dropped and a separately valid measurement retains runner facts
    expect(await records(metric)).toEqual([
      expect.objectContaining({
        instrument: "runner.boundary.duration",
        attributes: { boundary: "process", result: "recorded" },
      }),
    ]);
    expect(await records(span)).toEqual([]);
  } finally {
    await telemetry.close?.();
    await rm(root, { recursive: true, force: true });
  }
});
