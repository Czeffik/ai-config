import { lstatSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { createJvmSourceLoopbackFixtureStage } from "../../../src/infrastructure/checks/jvm-source.js";
import {
  openOfflinePublication,
  type OfflinePublicationAuthority,
  type OfflinePublicationStager,
} from "../../../src/infrastructure/sqlite/offline-publication.js";
import {
  createJvmSourceFixture,
  createJvmSourceMemorySink,
  responseForJvmSource,
  startJvmSourceServer,
} from "../../fixtures/checks/jvm-source.js";
import { disposablePublication } from "../sqlite/offline-publication-fixture.js";

async function sourcePublication(
  context: TestContext,
  ledger: ReturnType<typeof disposablePublication>,
  respond: (
    request: IncomingMessage,
    response: ServerResponse,
    bytes: Buffer,
  ) => void = (_request, response, bytes) =>
    response.writeHead(200, { "content-length": bytes.length }).end(bytes),
) {
  const source = createJvmSourceFixture({
    destinationRoot: ledger.installation.publicationRoot.path,
    ownerId: ledger.installation.ownerId,
  });
  const authority: OfflinePublicationAuthority = {
    ...ledger.authority,
    observe(command) {
      const facts = source.lookup.observe(command);
      return facts && { facts, verifiedReference: null };
    },
  };
  const server = await startJvmSourceServer(context, (request, response) => {
    respond(request, response, responseForJvmSource(source, request));
  });
  // The measured items are still private. The fixture stops before assembly.
  const assemble = vi.fn<OfflinePublicationStager>(async () => null);
  const stage = (sink: ReturnType<typeof createJvmSourceMemorySink>) =>
    createJvmSourceLoopbackFixtureStage(
      server.endpoint,
      {
        observe: source.observe,
        nowMs: source.nowMs,
        openSink: sink.openSink,
        signal: new AbortController().signal,
      },
      assemble,
    );
  return {
    source,
    server,
    stage,
    assemble,
    open: (stager: OfflinePublicationStager) =>
      openOfflinePublication(authority, stager),
  };
}

const publicationRows =
  "SELECT attempt_id, destination, state, allocation, claim, seal, completion FROM publications";

function heldRow([
  claim,
  ,
  ,
  { directory },
]: Parameters<OfflinePublicationStager>) {
  return {
    attempt_id: claim.command.attemptId,
    destination: claim.command.scope.destination,
    state: "claimed",
    allocation: directory,
    claim: JSON.stringify(claim),
    seal: null,
    completion: null,
  };
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

it("authorizes one private JVM transfer under SQLite contention and refuses copied grants", async (context) => {
  // Given: a measured preview and separate transfer wrappers and ledger connections.
  using ledger = disposablePublication();
  const test = await sourcePublication(context, ledger);
  const { command, preview } = test.source;
  expect(preview.missingBlobs).toHaveLength(2);
  const confirming = latch();
  const release = latch();
  const sink = createJvmSourceMemorySink({
    async beforeConfirm() {
      confirming.resolve();
      await release.promise;
    },
  });
  const duplicateSink = createJvmSourceMemorySink();
  const stage = test.stage(sink);
  const duplicate = vi.fn(test.stage(duplicateSink));
  const winningStage = vi.fn<OfflinePublicationStager>(
    async (...invocation) => {
      const [claim, ...capabilities] = invocation;
      await duplicate(structuredClone(claim), ...capabilities);
      return stage(...invocation);
    },
  );
  using reader = ledger.inspect();
  const read = reader.prepare(publicationRows);
  using writer = test.open(winningStage);
  using contender = test.open(duplicate);

  // When: an unauthorized principal tries to claim the measured preview.
  test.source.state.principalId = "other-owner";
  expect(await writer.publish(command)).toEqual({
    kind: "rejected",
    reason: "unauthorized",
  });
  // Then: the ledger and listener see no effect.
  expect(read.all()).toEqual([]);
  expect(winningStage).not.toHaveBeenCalled();
  expect(test.server.connections).toBe(0);

  // When: the approved invocation starts and pauses after its first GET.
  test.source.state.principalId = command.ownerId;
  const winner = writer.publish(command);
  try {
    expect(
      await Promise.race([
        confirming.promise.then(() => "confirming"),
        winner.then(() => "settled"),
      ]),
    ).toBe("confirming");
    const invocation = winningStage.mock.calls[0]!;
    const [claim, , , staging] = invocation;
    expect(dirname(staging.directory)).toBe(
      ledger.installation.stagingRoot.path,
    );
    const held = heldRow(invocation);
    expect(read.all()).toEqual([held]);

    // Then: neither a competing publication nor another live wrapper can send.
    expect(await contender.publish(command)).toMatchObject({
      kind: "held",
      reason: "claim-already-held",
    });
    expect(
      await contender.publish({ ...command, attemptId: "replacement" }),
    ).toEqual({ kind: "rejected", reason: "conflicting-attempt" });
    await duplicate(...invocation);
    expect(duplicate).toHaveBeenCalledTimes(2);
    expect(duplicateSink.bindings).toEqual([]);
    expect(test.server.connections).toBe(1);
    expect(test.server.requests).toHaveLength(1);

    // And: the original sink measures each missing object once and stays private.
    release.resolve();
    expect(await winner).toEqual({
      kind: "held",
      reason: "unknown-staging",
      attemptId: command.attemptId,
    });
    expect(winningStage).toHaveBeenCalledTimes(1);
    expect(
      test.server.requests.map(({ method, url }) => [method, url]),
    ).toEqual(
      preview.missingBlobs.map(({ url }) => ["GET", new URL(url).pathname]),
    );
    expect(sink.bindings).toEqual([{ claim, directory: staging.directory }]);
    expect(sink.measurements.size).toBe(preview.missingBlobs.length);
    for (const { digest, bytes } of preview.missingBlobs) {
      expect(sink.measurements.get(digest)).toMatchObject({ digest, bytes });
    }
    expect(test.assemble.mock.calls).toEqual([invocation]);
    expect(sink.quarantined).toBe(true);
    expect(read.all()).toEqual([held]);
  } finally {
    release.resolve();
    await winner;
  }
});

it.for(["interrupted stream", "changed approval"] as const)(
  "keeps the original allocation and sends nothing after reopening for %s",
  async (failure, context) => {
    // Given: an approved transfer whose first response is interrupted or loses authority.
    using ledger = disposablePublication();
    const test = await sourcePublication(
      context,
      ledger,
      (_request, res, bytes) => {
        res.writeHead(200, { "content-length": bytes.length });
        if (failure === "interrupted stream") {
          res.write(bytes.subarray(0, 4), () => res.destroy());
        } else {
          res.end(bytes);
        }
      },
    );
    const { command, preview, state } = test.source;
    const approval = state.approval;
    const sink = createJvmSourceMemorySink({
      async beforeConfirm() {
        if (failure === "changed approval") state.approval = null;
      },
    });
    const stage = vi.fn(test.stage(sink));
    let held;
    // When: the winning invocation attempts to transfer the measured preview.
    {
      using writer = test.open(stage);
      expect(await writer.publish(command)).toEqual({
        kind: "held",
        reason: "unknown-staging",
        attemptId: command.attemptId,
      });
      // Then: the first GET leaves the original claim and allocation without a seal.
      expect(stage).toHaveBeenCalledTimes(1);
      const invocation = stage.mock.calls[0]!;
      const [claim, , , { directory }] = invocation;
      using reader = ledger.inspect();
      held = reader.prepare(publicationRows).all();
      expect(held).toEqual([heldRow(invocation)]);
      expect(sink.bindings).toEqual([{ claim, directory }]);
      expect(sink.quarantined).toBe(true);
      expect(sink.measurements.size).toBe(
        failure === "changed approval" ? 1 : 0,
      );
    }
    expect(
      test.server.requests.map(({ method, url }) => [method, url]),
    ).toEqual([["GET", new URL(preview.missingBlobs[0]!.url).pathname]]);

    // When: the approved attempt is resubmitted through a reopened writer.
    state.approval = approval;
    const replayStage = vi.fn(test.stage(createJvmSourceMemorySink()));
    using replay = test.open(replayStage);
    expect(await replay.publish(command)).toMatchObject({
      kind: "held",
      reason: "claim-already-held",
    });
    // Then: reopening preserves the row without staging, sending or exposing any collection.
    using reader = ledger.inspect();
    expect(reader.prepare(publicationRows).all()).toEqual(held);
    expect(replayStage).not.toHaveBeenCalled();
    expect(test.server.connections).toBe(1);
    expect(test.server.requests).toHaveLength(1);
    expect(test.assemble).not.toHaveBeenCalled();
    expect(
      lstatSync(command.scope.destination, { throwIfNoEntry: false }),
    ).toBeUndefined();
  },
);
