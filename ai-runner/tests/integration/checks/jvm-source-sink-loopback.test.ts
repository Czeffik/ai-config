import { lstatSync, readFileSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import {
  createJvmSourceLoopbackFixtureStage,
  type JvmSourcePrivateSink,
} from "../../../src/infrastructure/checks/jvm-source.js";
import { createJvmSourceFileSink } from "../../../src/infrastructure/checks/jvm-source-sink.js";
import type { OfflinePublicationStager } from "../../../src/infrastructure/sqlite/offline-publication.js";
import {
  responseForJvmSource,
  startJvmSourceServer,
} from "../../fixtures/checks/jvm-source.js";
import {
  disposableJvmSourceSink,
  disturbConfirmedBlob,
  pendingFileDescriptors,
  privateBlobDirectory,
  privateBlobPath,
  publicationRows,
} from "../../fixtures/checks/jvm-source-sink.js";

type Response = (
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
) => void;

async function startFixture(
  context: TestContext,
  fixture: ReturnType<typeof disposableJvmSourceSink>,
  respond: Response = (_request, response, bytes) =>
    response.writeHead(200, { "content-length": bytes.length }).end(bytes),
  inspectSink: (
    sink: JvmSourcePrivateSink,
    directory: string,
  ) => JvmSourcePrivateSink = (sink) => sink,
) {
  const { source, options } = fixture;
  const server = await startJvmSourceServer(context, (request, response) => {
    respond(request, response, responseForJvmSource(source, request));
  });
  const assemble = vi.fn<OfflinePublicationStager>(async () => null);
  const stager = vi.fn<OfflinePublicationStager>(
    (claim, inspectClaim, consumeTransfer, staging) => {
      const openSink = createJvmSourceFileSink({
        ...options,
        claim,
        inspectClaim,
        staging,
      });
      const stage = createJvmSourceLoopbackFixtureStage(
        server.endpoint,
        {
          observe: source.observe,
          nowMs: source.nowMs,
          signal: options.signal,
          openSink: (candidate, directory) =>
            inspectSink(openSink(candidate, directory), directory),
        },
        assemble,
      );
      return stage(claim, inspectClaim, consumeTransfer, staging);
    },
  );
  return { server, stager, assemble };
}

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

it("binds exact measured bytes on disk to the authenticated SQLite winner", async (context) => {
  // Given: a measured plan with one object larger than the sink's read buffer.
  using fixture = disposableJvmSourceSink(Buffer.alloc(256 * 1024 + 39, 0x7d));
  const { source, ledger } = fixture;
  const { command, preview } = source;
  const { server, stager, assemble } = await startFixture(context, fixture);
  using reader = ledger.inspect();
  const readRows = reader.prepare(publicationRows);

  {
    using writer = fixture.open(stager);
    // When: an unauthenticated owner requests the approved collection.
    source.state.principalId = "other-owner";
    expect(await writer.publish(command)).toEqual({
      kind: "rejected",
      reason: "unauthorized",
    });
    // Then: there is no reservation, allocation or request.
    expect(readRows.all()).toEqual([]);
    expect(readdirSync(ledger.installation.stagingRoot.path)).toEqual([]);
    expect(stager).not.toHaveBeenCalled();
    expect(server.connections).toBe(0);

    // When: the intended owner invokes the same approval.
    source.state.principalId = command.ownerId;
    expect(await writer.publish(command)).toEqual({
      kind: "held",
      reason: "unknown-staging",
      attemptId: command.attemptId,
    });
  }
  // Then: both blobs are confirmed in the original private directory.
  expect(stager).toHaveBeenCalledTimes(1);
  const invocation = stager.mock.calls[0]!;
  const [, , , { directory }] = invocation;
  const retained = heldRow(invocation);
  expect(readRows.all()).toEqual([retained]);
  expect(assemble.mock.calls).toEqual([invocation]);
  expect(server.requests.map(({ method, url }) => [method, url])).toEqual(
    preview.missingBlobs.map(({ url }) => ["GET", new URL(url).pathname]),
  );
  expect(readdirSync(ledger.installation.stagingRoot.path)).toEqual([
    directory.slice(ledger.installation.stagingRoot.path.length + 1),
  ]);
  expect(readdirSync(directory)).toEqual([privateBlobDirectory]);
  for (const path of [directory, join(directory, privateBlobDirectory)]) {
    const stat = lstatSync(path);
    expect(stat.isDirectory()).toBe(true);
    expect(stat.mode & 0o7777).toBe(0o700);
    expect(stat.uid).toBe(ledger.installation.ownerUid);
  }
  expect(readdirSync(join(directory, privateBlobDirectory)).sort()).toEqual(
    preview.missingBlobs.map(({ digest }) => digest),
  );
  const measured = preview.missingBlobs.map(({ digest, bytes }) => {
    const path = privateBlobPath(directory, digest);
    const stat = lstatSync(path, { bigint: true });
    expect(stat.isFile()).toBe(true);
    expect(stat.mode & 0o7777n).toBe(0o400n);
    expect(stat.nlink).toBe(1n);
    expect(stat.uid).toBe(BigInt(ledger.installation.ownerUid));
    expect(stat.size).toBe(BigInt(bytes));
    expect(readFileSync(path)).toEqual(source.bytesByDigest.get(digest));
    expect(pendingFileDescriptors(path)).toEqual([]);
    return { path, stat };
  });
  expect(
    lstatSync(command.scope.destination, { throwIfNoEntry: false }),
  ).toBeUndefined();

  // When: the same attempt is delivered again through a reopened writer.
  using replay = fixture.open(stager);
  expect(await replay.publish(command)).toMatchObject({
    kind: "held",
    reason: "claim-already-held",
  });
  // Then: neither the winning callback nor any new file or request occurs.
  expect(stager).toHaveBeenCalledTimes(1);
  expect(server.connections).toBe(preview.missingBlobs.length);
  expect(server.requests).toHaveLength(preview.missingBlobs.length);
  expect(readRows.all()).toEqual([retained]);
  for (const { path, stat } of measured) {
    expect(lstatSync(path, { bigint: true })).toMatchObject({
      ino: stat.ino,
      ctimeNs: stat.ctimeNs,
      mtimeNs: stat.mtimeNs,
    });
  }
});

it.for(["interruption", "cancellation", "withdrawn approval"] as const)(
  "holds the original private work on %s and refuses restart",
  async (event, context) => {
    // Given: the preview's first approved object staged through an actual response.
    using fixture = disposableJvmSourceSink();
    const { source, ledger, abort } = fixture;
    const { command, preview, state } = source;
    const approval = state.approval;
    let activeResponse: ServerResponse | undefined;
    const { server, stager, assemble } = await startFixture(
      context,
      fixture,
      (_request, response, bytes) => {
        activeResponse = response;
        response.writeHead(200, { "content-length": bytes.length });
        if (event === "withdrawn approval") response.end(bytes);
        else response.write(bytes.subarray(0, 4));
      },
      (sink) => ({
        quarantine: () => sink.quarantine(),
        begin(blob) {
          const writer = sink.begin(blob);
          return {
            async write(chunk, signal) {
              await writer.write(chunk, signal);
              if (event === "interruption") activeResponse!.destroy();
              if (event === "cancellation") abort.abort();
              if (event === "withdrawn approval") state.approval = null;
            },
            confirm: (signal) => writer.confirm(signal),
          };
        },
      }),
    );
    // When: the first response fails after some bytes are on disk.
    {
      using writer = fixture.open(stager);
      expect(await writer.publish(command)).toEqual({
        kind: "held",
        reason: "unknown-staging",
        attemptId: command.attemptId,
      });
    }
    // Then: only the original allocation and the unconfirmed private file exist.
    expect(stager).toHaveBeenCalledTimes(1);
    expect(assemble).not.toHaveBeenCalled();
    const invocation = stager.mock.calls[0]!;
    const [, , , { directory }] = invocation;
    const row = heldRow(invocation);
    const blob = preview.missingBlobs[0]!;
    const path = privateBlobPath(directory, blob.digest);
    using reader = ledger.inspect();
    const rows = reader.prepare(publicationRows);
    expect(rows.all()).toEqual([row]);
    expect(server.requests.map(({ method, url }) => [method, url])).toEqual([
      ["GET", new URL(blob.url).pathname],
    ]);
    const before = lstatSync(path, { bigint: true });
    const bytes = source.bytesByDigest.get(blob.digest)!;
    expect(readFileSync(path)).toEqual(
      event === "withdrawn approval" ? bytes : bytes.subarray(0, 4),
    );
    expect(before.mode & 0o7777n).toBe(0o600n);
    expect(pendingFileDescriptors(path)).toEqual([]);
    expect(readdirSync(directory)).toEqual([privateBlobDirectory]);
    expect(
      lstatSync(command.scope.destination, { throwIfNoEntry: false }),
    ).toBeUndefined();

    // When: the approved attempt is resubmitted to a reopened ledger.
    state.approval = approval;
    using replay = fixture.open(stager);
    expect(await replay.publish(command)).toMatchObject({
      kind: "held",
      reason: "claim-already-held",
    });
    // Then: no retry, overwrite or completion is recorded.
    expect(stager).toHaveBeenCalledTimes(1);
    expect(server.requests).toHaveLength(1);
    expect(server.connections).toBe(1);
    expect(rows.all()).toEqual([row]);
    expect(lstatSync(path, { bigint: true })).toMatchObject({
      ino: before.ino,
      ctimeNs: before.ctimeNs,
      mtimeNs: before.mtimeNs,
    });
  },
);

it.for(["replaced inode", "new hard link"] as const)(
  "holds the claim before a second GET when a confirmed blob has a %s",
  async (change, context) => {
    // Given: a winning SQLite claim and two approved transfers.
    using fixture = disposableJvmSourceSink();
    const { source, ledger } = fixture;
    const { command, preview } = source;
    const [first, second] = preview.missingBlobs;
    const other = join(ledger.root, "other-object");
    let changed: ReturnType<typeof captureFile> | undefined;
    let secondWriter = false;
    const { server, stager, assemble } = await startFixture(
      context,
      fixture,
      undefined,
      (sink, directory) => ({
        quarantine: () => sink.quarantine(),
        begin(blob) {
          const writer = sink.begin(blob);
          if (blob.digest === second!.digest) secondWriter = true;
          return {
            write: (chunk, signal) => writer.write(chunk, signal),
            async confirm(signal) {
              const measured = await writer.confirm(signal);
              if (blob.digest === first!.digest) {
                const path = privateBlobPath(directory, blob.digest);
                // When: the first confirmed leaf changes before the second begin.
                disturbConfirmedBlob(path, other, change);
                changed = captureFile(path);
              }
              return measured;
            },
          };
        },
      }),
    );
    {
      using writer = fixture.open(stager);
      expect(await writer.publish(command)).toEqual({
        kind: "held",
        reason: "unknown-staging",
        attemptId: command.attemptId,
      });
    }
    // Then: the transfer stops before creating a second writer or sending a second request.
    expect(changed).toBeDefined();
    expect(secondWriter).toBe(false);
    expect(assemble).not.toHaveBeenCalled();
    const invocation = stager.mock.calls[0]!;
    const [, , , { directory }] = invocation;
    expect(readdirSync(join(directory, privateBlobDirectory))).toEqual([
      first!.digest,
    ]);
    expect(server.requests.map(({ url }) => url)).toEqual([
      new URL(first!.url).pathname,
    ]);
    expect(server.connections).toBe(1);
    expect(captureFile(privateBlobPath(directory, first!.digest))).toEqual(
      changed,
    );
    expect(readFileSync(other)).toEqual(
      source.bytesByDigest.get(first!.digest),
    );
    expect(pendingFileDescriptors(other)).toEqual([]);
    expect(
      lstatSync(command.scope.destination, { throwIfNoEntry: false }),
    ).toBeUndefined();

    // And: reopening keeps the claim and altered file left for reconciliation.
    using reader = ledger.inspect();
    const rows = reader.prepare(publicationRows);
    using replay = fixture.open(stager);
    expect(await replay.publish(command)).toMatchObject({
      kind: "held",
      reason: "claim-already-held",
    });
    expect(rows.all()).toEqual([heldRow(invocation)]);
    expect(stager).toHaveBeenCalledTimes(1);
    expect(server.requests).toHaveLength(1);
    expect(captureFile(privateBlobPath(directory, first!.digest))).toEqual(
      changed,
    );
  },
);

function captureFile(path: string) {
  const { ino, mode, nlink, size, ctimeNs, mtimeNs } = lstatSync(path, {
    bigint: true,
  });
  return {
    ino,
    mode,
    nlink,
    size,
    ctimeNs,
    mtimeNs,
    bytes: readFileSync(path),
  };
}
