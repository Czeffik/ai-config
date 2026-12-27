import { once } from "node:events";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi, type TestContext } from "vitest";
import { selectPublicJvmSourceIpv4 } from "../../../src/infrastructure/checks/jvm-source-address.js";
import { createJvmSourceLoopbackFixtureStage } from "../../../src/infrastructure/checks/jvm-source.js";
import {
  createJvmSourceFixture,
  createJvmSourceMemorySink,
  createJvmSourceWinner,
  responseForJvmSource,
  startJvmSourceServer,
} from "../../fixtures/checks/jvm-source.js";

const privateDirectory = "/private-owner/fixture-staging";
const unknownStage = {
  kind: "held",
  reason: "unknown-staging",
  attemptId: "fixture-attempt",
};

async function runFixture(
  context: TestContext,
  options: {
    source?: Parameters<typeof createJvmSourceFixture>[0];
    sink?: Parameters<typeof createJvmSourceMemorySink>[0];
    respond?: (
      ...args: [
        ...Parameters<Parameters<typeof startJvmSourceServer>[1]>,
        Buffer,
      ]
    ) => void;
  } = {},
) {
  const fixture = createJvmSourceFixture(options.source);
  const sink = createJvmSourceMemorySink(options.sink);
  const abort = new AbortController();
  const server = await startJvmSourceServer(context, (request, res) => {
    const bytes = responseForJvmSource(fixture, request);
    if (options.respond) options.respond(request, res, bytes);
    else res.writeHead(200, { "content-length": bytes.length }).end(bytes);
  });
  const winner = createJvmSourceWinner(fixture, privateDirectory);
  const assemble = vi.fn(async () => null);
  const stage = () =>
    createJvmSourceLoopbackFixtureStage(
      server.endpoint,
      {
        observe: fixture.observe,
        nowMs: fixture.nowMs,
        openSink: sink.openSink,
        signal: abort.signal,
      },
      assemble,
    );
  return {
    fixture,
    sink,
    abort,
    server,
    assemble,
    winner,
    publish: () => winner.publish(stage()),
  };
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("JVM source stage over an owned loopback connection", () => {
  it("sends only exact missing objects and independently measures the private bytes", async (context) => {
    // Given: four distinct objects, two verified present, and reviewed duplicate coordinates.
    const test = await runFixture(context);
    expect(test.fixture.preview.collection).toHaveLength(4);
    expect(test.fixture.preview.missingBlobs).toHaveLength(2);
    expect(
      test.fixture.preview.missingBlobs.some(
        ({ inventoryIds }) => inventoryIds.length === 2,
      ),
    ).toBe(true);

    // When: the real publication decision grants its winning stage.
    expect(await test.publish()).toEqual(unknownStage);

    // Then: each missing object is read once with only the fixed protocol headers.
    const expected = test.fixture.preview.missingBlobs.map(({ url }) => {
      const address = new URL(url);
      return {
        method: "GET",
        url: address.pathname,
        headers: {
          "accept-encoding": "identity",
          host: address.host,
          connection: "close",
        },
      };
    });
    expect(test.server.requests).toEqual(expected);
    expect(test.sink.bindings).toEqual([
      { claim: test.winner.claims[0], directory: privateDirectory },
    ]);
    for (const { digest, bytes } of test.fixture.preview.missingBlobs) {
      const measured = test.sink.measurements.get(digest);
      expect(measured).toMatchObject({ digest, bytes });
      expect(Buffer.concat(measured!.content)).toEqual(
        test.fixture.bytesByDigest.get(digest),
      );
    }
    expect(test.assemble).toHaveBeenCalledWith(
      test.winner.claims[0],
      expect.any(Function),
      expect.any(Function),
      { directory: privateDirectory, retainSeal: expect.any(Function) },
    );
    expect(test.sink.quarantined).toBe(true);
    await vi.waitFor(() => expect(test.server.closed).toBe(2));

    // When: a different wrapper tries the same attempt and destination again.
    expect(await test.publish()).toMatchObject({
      kind: "held",
      reason: "claim-already-held",
    });

    // Then: no additional connection or assembly can occur.
    expect(test.server.requests).toEqual(expected);
    expect(test.assemble).toHaveBeenCalledTimes(1);
  });

  it("rejects a denied principal before opening a sink or making a connection", async (context) => {
    // Given
    const test = await runFixture(context);
    test.fixture.state.principalId = "other-owner";
    // When
    expect(await test.publish()).toMatchObject({
      kind: "rejected",
      reason: "unauthorized",
    });
    // Then
    expect(test.server.connections).toBe(0);
    expect(test.sink.bindings).toEqual([]);
    expect(test.assemble).not.toHaveBeenCalled();
  });

  it.for([
    "https://unreviewed.vendor.com/distributions/",
    "https://downloads.gradle.org:444/distributions/",
    "https://downloads.gradle.org/distributions-preview/",
    "https://downloads.gradle.org.evil.vendor.com/distributions/",
  ])(
    "rejects an independently cataloged endpoint outside the fixed policy (%s)",
    async (releaseRoot, context) => {
      // Given
      const test = await runFixture(context, { source: { releaseRoot } });
      // When
      expect(await test.publish()).toEqual(unknownStage);
      // Then
      expect(test.server.connections).toBe(0);
      expect(test.sink.bindings).toEqual([]);
      expect(test.assemble).not.toHaveBeenCalled();
    },
  );

  it("does not open a transfer for a completely verified source store", async (context) => {
    // Given
    const test = await runFixture(context, {
      source: { presentIds: ["app-core", "temurin", "gradle", "database"] },
    });
    expect(test.fixture.preview.missingBlobs).toEqual([]);
    // When
    expect(await test.publish()).toEqual(unknownStage);
    // Then
    expect(test.server.connections).toBe(0);
    expect(test.sink.bindings).toEqual([]);
    expect(test.assemble).toHaveBeenCalledTimes(1);
  });

  it.for(["authority", "destination", "missing set"] as const)(
    "holds the original attempt if its %s drifts after a request",
    async (drift, context) => {
      // Given: recheck the original custody after the first private write.
      const test = await runFixture(context, {
        sink: {
          beforeConfirm: async () => {
            if (drift === "authority") test.fixture.state.approval = null;
            if (drift === "destination")
              test.fixture.state.custody = { kind: "unsafe" };
            if (drift === "missing set") {
              const { digest, bytes } = test.fixture.preview.missingBlobs[0]!;
              test.fixture.sourceFacts.blobs =
                test.fixture.sourceFacts.blobs.map((blob) =>
                  blob.digest === digest
                    ? { kind: "present", digest, observedDigest: digest, bytes }
                    : blob,
                );
            }
          },
        },
      });
      // When
      expect(await test.publish()).toEqual(unknownStage);
      // Then
      expect(test.server.requests).toHaveLength(1);
      expect(test.sink.quarantined).toBe(true);
      expect(test.sink.measurements.size).toBe(1);
      expect(test.assemble).not.toHaveBeenCalled();
    },
  );

  const corruptedResponses = {
    redirect: (_req, res) =>
      res.writeHead(302, { location: "/unexpected" }).end(),
    "other status": (_req, res) => res.writeHead(206).end(),
    encoding: (_req, res, bytes) =>
      res.writeHead(200, { "content-encoding": "gzip" }).end(bytes),
    "partial range": (_req, res, bytes) =>
      res.writeHead(200, { "content-range": "bytes 0-5/99" }).end(bytes),
    "multipart ranges": (_req, res, bytes) =>
      res
        .writeHead(200, {
          "content-type": "multipart/byteranges; boundary=example",
        })
        .end(bytes),
    "incorrect declared length": (_req, res, bytes) =>
      res.writeHead(200, { "content-length": bytes.length - 1 }).end(bytes),
    "short body": (_req, res, bytes) =>
      res
        .writeHead(200, { "transfer-encoding": "chunked" })
        .end(bytes.subarray(1)),
    "oversized body": (_req, res, bytes) =>
      res
        .writeHead(200, { "transfer-encoding": "chunked" })
        .end(Buffer.concat([bytes, Buffer.of(0)])),
    "incorrect digest": (_req, res, bytes) =>
      res.writeHead(200).end(Buffer.alloc(bytes.length, 255)),
    "interrupted stream": (_req, res, bytes) => {
      res.writeHead(200, { "content-length": bytes.length });
      res.write(bytes.subarray(0, 4), () => res.destroy());
    },
  } satisfies Record<
    string,
    NonNullable<NonNullable<Parameters<typeof runFixture>[1]>["respond"]>
  >;

  it.for(Object.entries(corruptedResponses))(
    "quarantines uncertain work after %s",
    async ([_case, respond], context) => {
      // Given
      const test = await runFixture(context, { respond });
      // When
      expect(await test.publish()).toEqual(unknownStage);
      // Then
      expect(test.server.requests).toHaveLength(1);
      expect(test.sink.measurements.size).toBe(0);
      expect(test.sink.quarantined).toBe(true);
      expect(test.assemble).not.toHaveBeenCalled();
      expect(await test.publish()).toMatchObject({
        kind: "held",
        reason: "claim-already-held",
      });
      expect(test.server.requests).toHaveLength(1);
      await vi.waitFor(() => expect(test.server.closed).toBe(1));
    },
  );

  it.for(["headers", "body", "sink"] as const)(
    "bounds an unresponsive %s by the original deadline",
    async (phase, context) => {
      // Given
      const started = latch();
      const never = latch();
      const test = await runFixture(context, {
        source: { maxDurationMs: 200 },
        respond: (_req, res, bytes) => {
          if (phase === "body") res.writeHead(200).write(bytes.subarray(0, 4));
          if (phase === "sink") res.end(bytes);
          if (phase !== "sink") started.resolve();
        },
        sink: {
          beforeWrite: async () => {
            if (phase !== "sink") return;
            started.resolve();
            await never.promise;
          },
        },
      });
      // When
      const outcome = test.publish();
      try {
        expect(
          await Promise.race([
            started.promise.then(() => "started"),
            outcome.then(() => "ended"),
          ]),
        ).toBe("started");
        expect(await outcome).toEqual(unknownStage);
        // Then: the sink is fenced before late asynchronous work is released.
        expect(test.sink.quarantined).toBe(true);
        expect(test.sink.measurements.size).toBe(0);
        expect(test.server.requests).toHaveLength(1);
        expect(test.assemble).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(test.server.closed).toBe(1));
      } finally {
        never.resolve();
        await setImmediate();
      }
      if (phase === "sink") expect(test.sink.writes).toBe(0);
    },
  );

  it("cancels a live sink and fences a late confirmation", async (context) => {
    // Given
    const confirming = latch();
    const release = latch();
    const test = await runFixture(context, {
      sink: {
        beforeConfirm: async () => {
          confirming.resolve();
          await release.promise;
        },
      },
    });
    // When
    const outcome = test.publish();
    try {
      expect(
        await Promise.race([
          confirming.promise.then(() => "confirming"),
          outcome.then(() => "ended"),
        ]),
      ).toBe("confirming");
      test.abort.abort(new Error("synthetic confidential cancellation"));
      expect(test.sink.quarantined).toBe(true);
      expect(await outcome).toEqual(unknownStage);
    } finally {
      release.resolve();
      await setImmediate();
    }
    // Then
    expect(test.sink.measurements.size).toBe(0);
    expect(test.assemble).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(test.server.closed).toBe(1));
  });

  it("revokes an allocation cancelled during lazy sink startup before opening a socket", async (context) => {
    // Given
    const test = await runFixture(context, {
      sink: { onOpen: () => test.abort.abort() },
    });
    // When
    expect(await test.publish()).toEqual(unknownStage);
    // Then
    expect(test.sink.bindings).toHaveLength(1);
    expect(test.sink.quarantined).toBe(true);
    expect(test.server.connections).toBe(0);
    expect(test.assemble).not.toHaveBeenCalled();
  });

  it("destroys a live request even if synchronous quarantine throws on cancellation", async (context) => {
    // Given
    const requested = latch();
    const test = await runFixture(context, {
      respond: () => {
        requested.resolve();
      },
      sink: {
        onQuarantine: () => {
          throw new Error("synthetic confidential sink failure");
        },
      },
    });
    const outcome = test.publish();
    expect(
      await Promise.race([
        requested.promise.then(() => "requested"),
        outcome.then(() => "ended"),
      ]),
    ).toBe("requested");
    // When
    test.abort.abort();
    // Then
    expect(await outcome).toEqual(unknownStage);
    expect(test.sink.measurements.size).toBe(0);
    expect(test.assemble).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(test.server.closed).toBe(1));
  });

  it("accepts a complete chunked identity response from the Apache archive scope", async (context) => {
    // Given
    const test = await runFixture(context, {
      source: {
        releaseRoot: "https://archive.apache.org/dist/maven/",
        presentIds: ["app-core", "gradle", "database"],
      },
      respond: (_req, res, bytes) => {
        res.writeHead(200, {
          "content-encoding": "identity",
          "transfer-encoding": "chunked",
        });
        res.write(bytes.subarray(0, 3));
        res.end(bytes.subarray(3));
      },
    });
    // When
    expect(await test.publish()).toEqual(unknownStage);
    // Then
    expect(test.server.requests).toHaveLength(1);
    expect(test.server.requests[0]?.headers.host).toBe("archive.apache.org");
    expect(test.sink.measurements.size).toBe(1);
    expect(test.assemble).toHaveBeenCalledTimes(1);
  });

  it("redacts a private sink failure and closes the connection", async (context) => {
    // Given
    const test = await runFixture(context, {
      sink: {
        beforeWrite: async () => {
          throw new Error("synthetic confidential directory /private/owner");
        },
      },
    });
    // When
    expect(await test.publish()).toEqual(unknownStage);
    // Then
    expect(test.sink.quarantined).toBe(true);
    expect(test.sink.writes).toBe(0);
    expect(test.assemble).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(test.server.closed).toBe(1));
  });

  it.for(["bytes", "digest"] as const)(
    "holds when the sink attests different %s than the response",
    async (field, context) => {
      // Given
      const test = await runFixture(context, {
        sink: {
          confirmation: (measured) =>
            field === "bytes"
              ? { ...measured, bytes: measured.bytes + 1 }
              : { ...measured, digest: `sha256:${"1".repeat(64)}` },
        },
      });
      // When
      expect(await test.publish()).toEqual(unknownStage);
      // Then
      expect(test.server.requests).toHaveLength(1);
      expect(test.sink.quarantined).toBe(true);
      expect(test.assemble).not.toHaveBeenCalled();
    },
  );

  it("applies backpressure without accumulating the large object at the sink boundary", async (context) => {
    // Given: an object larger than the local socket buffers and a blocked first write.
    const size = 8 * 1024 * 1024;
    const writing = latch();
    const release = latch();
    let began = false;
    let drained = false;
    let inFlight = 0;
    let largestInFlight = 0;
    const test = await runFixture(context, {
      source: {
        engineBytes: Buffer.alloc(size, 17),
        presentIds: ["temurin", "gradle", "database"],
      },
      respond: (_req, res, bytes) => {
        res.writeHead(200, { "content-length": bytes.length });
        const send = async () => {
          for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
            if (!res.write(bytes.subarray(offset, offset + 64 * 1024)))
              await once(res, "drain");
          }
          drained = true;
          res.end();
        };
        void send().catch(() => res.destroy());
      },
      sink: {
        retainContent: false,
        beforeWrite: async () => {
          inFlight++;
          largestInFlight = Math.max(largestInFlight, inFlight);
          if (!began) {
            began = true;
            writing.resolve();
            await release.promise;
          }
          inFlight--;
        },
      },
    });
    // When
    const outcome = test.publish();
    try {
      expect(
        await Promise.race([
          writing.promise.then(() => "writing"),
          outcome.then(() => "ended"),
        ]),
      ).toBe("writing");
      expect(drained).toBe(false);
      expect(inFlight).toBe(1);
    } finally {
      release.resolve();
    }
    expect(await outcome).toEqual(unknownStage);
    // Then
    const { digest } = test.fixture.preview.missingBlobs[0]!;
    expect(drained).toBe(true);
    expect(largestInFlight).toBe(1);
    expect(test.sink.largestChunk).toBeLessThan(size / 8);
    expect(test.sink.measurements.get(digest)).toEqual({
      digest,
      bytes: size,
      content: [],
    });
    expect(test.assemble).toHaveBeenCalledTimes(1);
  });
});

describe("JVM source IPv4 answer policy", () => {
  it("pins the first address of a fully public answer set", () => {
    // Given
    const answers = ["8.8.8.8", "93.184.216.34"];
    // When / Then
    expect(selectPublicJvmSourceIpv4(answers)).toBe("8.8.8.8");
  });

  it.for([
    "0.0.0.0",
    "10.1.1.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.31.0.1",
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.1.1",
    "198.19.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    "::ffff:8.8.8.8",
    "008.8.8.8",
    "localhost",
  ])("rejects the whole mixed answer set containing %s", (address) => {
    // Given
    const answers = ["8.8.8.8", address];
    // When / Then
    expect(selectPublicJvmSourceIpv4(answers)).toBeNull();
  });

  it("refuses an empty IPv4 answer set", () => {
    expect(selectPublicJvmSourceIpv4([])).toBeNull();
  });
});
