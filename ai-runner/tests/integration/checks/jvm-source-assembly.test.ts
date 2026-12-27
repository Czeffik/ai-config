import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import {
  createJvmSourceLoopbackFixtureAssemblyStage,
  type JvmSourceAssemblyHandoff,
  type JvmSourceStoreCustody,
} from "../../../src/infrastructure/checks/jvm-source-sink.js";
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
import { pathIdentity } from "../sqlite/offline-publication-fixture.js";

const warm = ["app-engine", "temurin", "gradle", "database"];
type Fixture = ReturnType<typeof disposableJvmSourceSink>;
type Invocation = Parameters<OfflinePublicationStager>;

function privateStore(fixture: Fixture, name = "source-store") {
  const { ledger, source } = fixture;
  const path = join(realpathSync.native(ledger.root), name);
  mkdirSync(path, { mode: 0o700 });
  const missing = new Set(
    source.preview.missingBlobs.map(({ digest }) => digest),
  );
  for (const [digest, bytes] of source.bytesByDigest) {
    if (!missing.has(digest))
      writeFileSync(join(path, digest), bytes, { mode: 0o400, flag: "wx" });
  }
  return {
    kind: "exclusive-local",
    root: { ...pathIdentity(path), ownerUid: ledger.installation.ownerUid },
    isHeld: () => true,
  } satisfies JvmSourceStoreCustody;
}

function allocationLeaf(fixture: Fixture, invocation: Invocation) {
  const { scope } = fixture.source.command;
  if (scope.kind !== "jvm-source-collection")
    throw new Error("Missing JVM fixture scope");
  return join(invocation[3].directory, scope.collectionDigest);
}

function collectionIsCopied(fixture: Fixture, invocation: Invocation) {
  const leaf = allocationLeaf(fixture, invocation);
  return (
    lstatSync(leaf, { throwIfNoEntry: false })?.isDirectory() === true &&
    readdirSync(leaf).length === fixture.source.preview.collection.length
  );
}

async function startAssembly(
  context: TestContext,
  fixture: Fixture,
  sourceStore: JvmSourceStoreCustody | null,
  hooks: {
    beforeStage?: (invocation: Invocation) => void;
    beforeObserve?: (invocation: Invocation, count: number) => void;
    beforePublicationObservation?: (invocation: Invocation) => void;
    isStageHeld?: (invocation: Invocation) => boolean;
    currentStore?: () => JvmSourceStoreCustody | null;
    inspectClaim?: (inspect: Invocation[1]) => ReturnType<Invocation[1]>;
    consumeTransfer?: (
      consume: Invocation[2],
      candidate: Invocation[0],
    ) => boolean;
  } = {},
) {
  const { source, options } = fixture;
  const server = await startJvmSourceServer(context, (request, response) => {
    const bytes = responseForJvmSource(source, request);
    response.writeHead(200, { "content-length": bytes.length }).end(bytes);
  });
  const handoff = vi.fn<(collection: JvmSourceAssemblyHandoff) => void>();
  const stage = vi.fn<OfflinePublicationStager>((...invocation) => {
    const [claim, inspectClaim, consumeTransfer, staging] = invocation;
    let observations = 0;
    hooks.beforeStage?.(invocation);
    const assemble = createJvmSourceLoopbackFixtureAssemblyStage(
      server.endpoint,
      {
        ...options,
        observePublication(command) {
          hooks.beforePublicationObservation?.(invocation);
          return options.observePublication(command);
        },
        custody: {
          ...options.custody,
          isHeld: () => hooks.isStageHeld?.(invocation) ?? true,
        },
        observeSource(command) {
          hooks.beforeObserve?.(invocation, ++observations);
          const facts = source.observe(command);
          return (
            facts && {
              ...facts,
              sourceStore: hooks.currentStore
                ? hooks.currentStore()
                : sourceStore,
            }
          );
        },
      },
      handoff,
    );
    return assemble(
      claim,
      hooks.inspectClaim
        ? () => hooks.inspectClaim!(inspectClaim)
        : inspectClaim,
      hooks.consumeTransfer
        ? (candidate) => hooks.consumeTransfer!(consumeTransfer, candidate)
        : consumeTransfer,
      staging,
    );
  });
  return { server, handoff, stage };
}

async function publishHeld(fixture: Fixture, stage: OfflinePublicationStager) {
  using writer = fixture.open(stage);
  expect(await writer.publish(fixture.source.command)).toEqual({
    kind: "held",
    reason: "unknown-staging",
    attemptId: fixture.source.command.attemptId,
  });
}

async function checkRestart(
  fixture: Fixture,
  stage: ReturnType<typeof vi.fn<OfflinePublicationStager>>,
) {
  const [claim, , , staging] = stage.mock.calls[0]!;
  using reader = fixture.ledger.inspect();
  const rows = reader.prepare(publicationRows);
  const retained = {
    attempt_id: claim.command.attemptId,
    destination: claim.command.scope.destination,
    state: "claimed",
    allocation: staging.directory,
    claim: JSON.stringify(claim),
    seal: null,
    completion: null,
  };
  expect(rows.all()).toEqual([retained]);

  using reopened = fixture.open(stage);
  expect(await reopened.publish(fixture.source.command)).toMatchObject({
    kind: "held",
    reason: "claim-already-held",
  });
  expect(stage).toHaveBeenCalledTimes(1);
  expect(rows.all()).toEqual([retained]);
  expect(
    lstatSync(claim.command.scope.destination, { throwIfNoEntry: false }),
  ).toBeUndefined();
}

it.for([
  ["cold", []],
  ["mixed", ["gradle", "database"]],
  ["warm", warm],
] as const)(
  "assembles an exact %s collection and keeps it private across restart",
  async ([temperature, presentIds], context) => {
    // Given an approved ordered collection and the independently held source store when needed.
    using fixture = disposableJvmSourceSink(
      Buffer.alloc(256 * 1024 + 39, 0x7d),
      { presentIds },
    );
    const store = temperature === "cold" ? null : privateStore(fixture);
    let grants = 0;
    const { source, ledger } = fixture;
    const { preview } = source;
    const { stage, handoff, server } = await startAssembly(
      context,
      fixture,
      store,
      {
        consumeTransfer(consume, candidate) {
          grants++;
          return consume(candidate);
        },
      },
    );

    // When the guarded stager fills the winning private allocation.
    await publishHeld(fixture, stage);

    // Then each file is physically distinct, privately restricted, and independently measured.
    expect(grants).toBe(1);
    expect(handoff).toHaveBeenCalledTimes(1);
    const invocation = stage.mock.calls[0]!;
    const leaf = allocationLeaf(fixture, invocation);
    expect(handoff.mock.calls[0]![0]).toMatchObject({
      claim: invocation[0],
      allocation: invocation[3].directory,
      location: pathIdentity(leaf),
      inventory: preview.collection.map(({ digest, bytes }) => ({
        digest,
        bytes,
        location: pathIdentity(join(leaf, digest)),
      })),
    });
    expect(readdirSync(leaf).sort()).toEqual(
      preview.collection.map(({ digest }) => digest),
    );
    expect(lstatSync(leaf).mode & 0o7777).toBe(0o700);
    expect(readdirSync(invocation[3].directory).sort()).toEqual(
      temperature === "warm"
        ? [basename(leaf)]
        : [privateBlobDirectory, basename(leaf)].sort(),
    );
    for (const { digest, bytes } of preview.collection) {
      const output = join(leaf, digest);
      const content = readFileSync(output);
      const stat = lstatSync(output);
      expect(stat.isFile()).toBe(true);
      expect(stat.mode & 0o7777).toBe(0o400);
      expect(stat.uid).toBe(ledger.installation.ownerUid);
      expect(stat.nlink).toBe(1);
      expect(stat.size).toBe(bytes);
      expect(content).toEqual(source.bytesByDigest.get(digest));
      expect(
        `sha256:${createHash("sha256").update(content).digest("hex")}`,
      ).toBe(digest);
      expect(pendingFileDescriptors(output)).toEqual([]);
    }
    const exactRequests = preview.missingBlobs.map(
      ({ url }) => new URL(url).pathname,
    );
    expect(server.requests.map(({ url }) => url)).toEqual(exactRequests);
    await checkRestart(fixture, stage);
    expect(server.requests.map(({ url }) => url)).toEqual(exactRequests);
    expect(handoff).toHaveBeenCalledTimes(1);
  },
);

it.for([
  "missing",
  "wrong bytes",
  "writable",
  "hard link",
  "symbolic link",
  "store replaced",
  "store authority changed",
] as const)(
  "withholds handoff when the original cached input is %s",
  async (change, context) => {
    // Given a warm collection and an initially pinned store.
    using fixture = disposableJvmSourceSink(undefined, { presentIds: warm });
    const store = privateStore(fixture);
    const secondStore = privateStore(fixture, "second-source-store");
    let currentStore = store;
    const digest = fixture.source.preview.collection[0]!.digest;
    const path = join(store.root.path, digest);
    const bytes = readFileSync(path);

    // When the original input or its authority is uncertain.
    const { stage, handoff, server } = await startAssembly(
      context,
      fixture,
      store,
      {
        currentStore: () => currentStore,
        beforeObserve(_invocation, count) {
          if (count !== (change === "store authority changed" ? 2 : 1)) return;
          switch (change) {
            case "missing":
              rmSync(path);
              break;
            case "wrong bytes":
              rmSync(path);
              writeFileSync(path, Buffer.alloc(bytes.length, 0x34), {
                mode: 0o400,
                flag: "wx",
              });
              break;
            case "writable":
              chmodSync(path, 0o600);
              break;
            case "hard link":
              linkSync(path, join(fixture.ledger.root, "alias"));
              break;
            case "symbolic link":
              rmSync(path);
              symlinkSync(join(secondStore.root.path, digest), path);
              break;
            case "store replaced":
              renameSync(
                store.root.path,
                join(fixture.ledger.root, "old-source-store"),
              );
              mkdirSync(store.root.path, { mode: 0o700 });
              break;
            case "store authority changed":
              currentStore = secondStore;
              break;
          }
        },
      },
    );
    await publishHeld(fixture, stage);

    // Then no download fallback, handoff, seal, reuse or publication occurred.
    expect(handoff).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
    await checkRestart(fixture, stage);
  },
);

it.for([
  "extra output",
  "changed confirmed input",
  "changed previously copied input",
  "changed previously copied output",
  "cancelled copy",
  "lost staging custody",
  "lost claim",
  "lost claim during copy",
  "withdrawn approval during copy",
  "expired",
] as const)(
  "withholds handoff on %s and keeps the original allocation",
  async (event, context) => {
    // Given a mixed collection and an approved object copied in multiple chunks.
    const baseline = Date.now();
    let now = baseline;
    using fixture = disposableJvmSourceSink(
      Buffer.alloc(256 * 1024 + 39, 0x7d),
      {
        presentIds: ["app-engine", "gradle", "database"],
        nowMs: () => now,
      },
    );
    const store = privateStore(fixture);
    const { collection, missingBlobs } = fixture.source.preview;
    const approval = fixture.source.state.approval;
    const authorityInterrupted =
      event === "lost claim during copy" ||
      event === "withdrawn approval during copy";
    let disturbed = false;
    let interruptedAt: number | undefined;
    let claimHeld = true;
    const { stage, handoff, server } = await startAssembly(
      context,
      fixture,
      store,
      {
        inspectClaim: (inspect) => (claimHeld ? inspect() : null),
        isStageHeld(invocation) {
          const leaf = allocationLeaf(fixture, invocation);
          const intoCopy =
            authorityInterrupted ||
            event === "cancelled copy" ||
            event === "lost staging custody";
          const first = collection.find(({ digest, inventoryIds }) =>
            intoCopy
              ? inventoryIds.includes("app-engine")
              : digest !== missingBlobs[0]!.digest,
          )!.digest;
          const path = join(leaf, first);
          const observed = lstatSync(path, { throwIfNoEntry: false });
          if (disturbed) return event !== "lost staging custody";
          if (
            !observed ||
            (intoCopy
              ? observed.size === 0
              : (observed.mode & 0o7777) !== 0o400)
          )
            return true;
          disturbed = true;
          if (intoCopy) interruptedAt = observed.size;
          const other = join(fixture.ledger.root, "altered-object");
          switch (event) {
            case "extra output":
              writeFileSync(join(leaf, "extra"), "unapproved", {
                flag: "wx",
                mode: 0o400,
              });
              break;
            case "changed confirmed input":
              disturbConfirmedBlob(
                privateBlobPath(
                  invocation[3].directory,
                  missingBlobs[0]!.digest,
                ),
                other,
                "replaced inode",
              );
              break;
            case "changed previously copied input":
              disturbConfirmedBlob(
                join(store.root.path, first),
                other,
                "replaced inode",
              );
              break;
            case "changed previously copied output":
              disturbConfirmedBlob(path, other, "replaced inode");
              break;
            case "cancelled copy":
              fixture.abort.abort();
              break;
            case "lost staging custody":
              return false;
            case "lost claim":
            case "lost claim during copy":
              claimHeld = false;
              break;
            case "withdrawn approval during copy":
              fixture.source.state.approval = null;
              break;
            case "expired":
              now = baseline + 30_000;
              break;
          }
          return true;
        },
      },
    );

    // When the copy encounters the injected change.
    await publishHeld(fixture, stage);

    // Then it leaves the private work in place and the stager cannot run again.
    expect(disturbed).toBe(true);
    if (interruptedAt !== undefined) {
      expect(interruptedAt).toBeGreaterThan(0);
      expect(interruptedAt).toBeLessThan(256 * 1024 + 39);
    }
    expect(handoff).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(missingBlobs.length);
    const leaf = allocationLeaf(fixture, stage.mock.calls[0]!);
    expect(lstatSync(leaf).isDirectory()).toBe(true);
    if (authorityInterrupted) {
      const { digest } = collection.find(({ inventoryIds }) =>
        inventoryIds.includes("app-engine"),
      )!;
      const output = join(leaf, digest);
      expect(interruptedAt).toBe(64 * 1024);
      expect(lstatSync(output).size).toBe(64 * 1024);
      expect(readFileSync(output)).toEqual(Buffer.alloc(64 * 1024, 0x7d));
      expect(lstatSync(output).mode & 0o7777).toBe(0o600);
    }
    for (const entry of readdirSync(leaf)) {
      expect(pendingFileDescriptors(join(leaf, entry))).toEqual([]);
    }
    fixture.source.state.approval = approval;
    await checkRestart(fixture, stage);
  },
);

it.for([
  "extra allocation entry",
  "extra output",
  "replaced transferred input",
  "replaced available input",
  "replaced output",
] as const)(
  "rejects %s introduced during the final publication observation",
  async (change, context) => {
    // Given a mixed collection whose entire output has been copied and restricted.
    using fixture = disposableJvmSourceSink();
    const store = privateStore(fixture);
    const { collection, missingBlobs } = fixture.source.preview;
    const transferred = missingBlobs[0]!.digest;
    const available = collection.find(({ digest }) =>
      missingBlobs.every((blob) => blob.digest !== digest),
    )!.digest;
    let sourcesRefreshedAfterCopy = false;
    let publicationReadsAfterRefresh = 0;
    const mutated =
      vi.fn<
        (directory: string, identity: ReturnType<typeof pathIdentity>) => void
      >();
    const { stage, handoff, server } = await startAssembly(
      context,
      fixture,
      store,
      {
        beforeObserve(invocation) {
          sourcesRefreshedAfterCopy = collectionIsCopied(fixture, invocation);
        },
        beforePublicationObservation(invocation) {
          if (
            !sourcesRefreshedAfterCopy ||
            ++publicationReadsAfterRefresh !== 2
          )
            return;
          const allocation = invocation[3].directory;
          const leaf = allocationLeaf(fixture, invocation);
          const displaced = join(fixture.ledger.root, "displaced-at-handoff");
          const directory = {
            "extra allocation entry": allocation,
            "extra output": leaf,
            "replaced transferred input": join(
              allocation,
              privateBlobDirectory,
            ),
            "replaced available input": store.root.path,
            "replaced output": leaf,
          }[change];
          const identity = pathIdentity(directory);
          switch (change) {
            case "extra allocation entry":
              mkdirSync(join(allocation, "extra"), { mode: 0o700 });
              break;
            case "extra output":
              writeFileSync(join(leaf, "extra"), "unapproved", {
                flag: "wx",
                mode: 0o400,
              });
              break;
            case "replaced transferred input":
              disturbConfirmedBlob(
                privateBlobPath(allocation, transferred),
                displaced,
                "replaced inode",
              );
              break;
            case "replaced available input":
              disturbConfirmedBlob(
                join(store.root.path, available),
                displaced,
                "replaced inode",
              );
              break;
            case "replaced output":
              disturbConfirmedBlob(
                join(leaf, available),
                displaced,
                "replaced inode",
              );
              break;
          }
          mutated(directory, identity);
        },
      },
    );

    // When the final trusted publication read returns current facts alongside a mutation.
    await publishHeld(fixture, stage);

    // Then unchanged directory identities cannot allow the altered inventory to escape.
    expect(publicationReadsAfterRefresh).toBe(2);
    expect(mutated).toHaveBeenCalledTimes(1);
    const [directory, identity] = mutated.mock.calls[0]!;
    expect(pathIdentity(directory)).toEqual(identity);
    expect(server.requests).toHaveLength(missingBlobs.length);
    expect(handoff.mock.calls).toHaveLength(0);
    await checkRestart(fixture, stage);
  },
);

it("withholds handoff when the original source observation ages out during the final checks", async (context) => {
  // Given a complete mixed collection and an independently refreshed source.
  const baseline = Date.now();
  let now = baseline;
  using fixture = disposableJvmSourceSink(undefined, { nowMs: () => now });
  const store = privateStore(fixture);
  const { maxObservationMs } = fixture.source.state.approval!.limits;
  let sourceObservedAt: number | undefined;
  let publicationObservedAt: number | undefined;
  let publicationReadsAfterRefresh = 0;
  let checkpointsAfterFinalRead = 0;
  const { stage, handoff } = await startAssembly(context, fixture, store, {
    beforeObserve(invocation) {
      if (collectionIsCopied(fixture, invocation)) sourceObservedAt = now;
    },
    beforePublicationObservation() {
      if (
        sourceObservedAt !== undefined &&
        ++publicationReadsAfterRefresh === 2
      ) {
        now = baseline + 200;
        publicationObservedAt = now;
      }
    },
    isStageHeld() {
      if (
        publicationObservedAt !== undefined &&
        ++checkpointsAfterFinalRead === 2
      )
        now = baseline + maxObservationMs + 1;
      return true;
    },
  });

  // When the source observation expires while the final publication observation remains fresh.
  await publishHeld(fixture, stage);

  // Then a complete physical inventory cannot substitute for fresh source authority.
  expect(publicationReadsAfterRefresh).toBe(2);
  expect(sourceObservedAt).toBe(baseline);
  expect(publicationObservedAt).toBe(baseline + 200);
  expect(now - sourceObservedAt!).toBeGreaterThan(maxObservationMs);
  expect(now - publicationObservedAt!).toBeLessThan(maxObservationMs);
  expect(handoff.mock.calls).toHaveLength(0);
  await checkRestart(fixture, stage);
});

it.for(["directory", "symbolic link"] as const)(
  "keeps an occupied warm allocation intact when it is a %s",
  async (kind, context) => {
    // Given a guarded allocation name that becomes occupied before opening it.
    using fixture = disposableJvmSourceSink(undefined, { presentIds: warm });
    const store = privateStore(fixture);
    const { stage, handoff, server } = await startAssembly(
      context,
      fixture,
      store,
      {
        beforeStage([, , , { directory }]) {
          if (kind === "directory") mkdirSync(directory, { mode: 0o700 });
          else symlinkSync(store.root.path, directory);
        },
      },
    );

    // When the warm stager tries to allocate private work.
    await publishHeld(fixture, stage);

    // Then it attempts no copy or send and preserves the original occupant.
    const allocation = stage.mock.calls[0]![3].directory;
    expect(lstatSync(allocation).isSymbolicLink()).toBe(
      kind === "symbolic link",
    );
    if (kind === "directory") expect(readdirSync(allocation)).toEqual([]);
    expect(handoff).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
    await checkRestart(fixture, stage);
  },
);

it("uses the pre-observation elapsed-time anchor for a warm collection", async (context) => {
  // Given a stalled UTC clock and a bounded warm approval.
  const baseline = Date.now();
  using fixture = disposableJvmSourceSink(undefined, {
    presentIds: warm,
    maxDurationMs: 200,
    nowMs: () => baseline,
  });
  const store = privateStore(fixture);
  const { stage, handoff, server } = await startAssembly(
    context,
    fixture,
    store,
    {
      beforeObserve(_invocation, count) {
        if (count === 1)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 220);
      },
    },
  );

  // When the first source observation consumes the elapsed budget.
  await publishHeld(fixture, stage);

  // Then the warm grant cannot create a new allocation or reset the clock.
  expect(handoff).not.toHaveBeenCalled();
  expect(server.requests).toEqual([]);
  expect(readdirSync(fixture.ledger.installation.stagingRoot.path)).toEqual([]);
  await checkRestart(fixture, stage);
});

it("creates no warm allocation when the transfer grant is refused", async (context) => {
  // Given a warm collection whose guarded transfer grant is unavailable.
  using fixture = disposableJvmSourceSink(undefined, { presentIds: warm });
  const store = privateStore(fixture);
  const observe = vi.fn();
  const consume = vi.fn(() => false);
  const { stage, handoff, server } = await startAssembly(
    context,
    fixture,
    store,
    {
      beforeObserve: observe,
      consumeTransfer: consume,
    },
  );

  // When the winning callback requests assembly.
  await publishHeld(fixture, stage);

  // Then source observation and physical work remain behind the grant.
  expect(consume).toHaveBeenCalledTimes(1);
  expect(observe).not.toHaveBeenCalled();
  expect(handoff).not.toHaveBeenCalled();
  expect(server.requests).toEqual([]);
  expect(readdirSync(fixture.ledger.installation.stagingRoot.path)).toEqual([]);
  await checkRestart(fixture, stage);
});

it("rejects a cache nested in staging even when its approved blobs match", async (context) => {
  // Given a warm collection whose otherwise complete store overlaps staging.
  using fixture = disposableJvmSourceSink(undefined, { presentIds: warm });
  const stagingRoot = fixture.ledger.installation.stagingRoot.path;
  const store = privateStore(fixture, join(basename(stagingRoot), "nested"));
  const { stage, handoff, server } = await startAssembly(
    context,
    fixture,
    store,
  );

  // When the authorized warm preparation reloads its source store.
  await publishHeld(fixture, stage);

  // Then the overlapping root cannot serve as authority for the private work.
  expect(handoff).not.toHaveBeenCalled();
  expect(server.requests).toEqual([]);
  expect(readdirSync(stagingRoot)).toEqual(["nested"]);
  await checkRestart(fixture, stage);
});

it("preserves an occupied digest leaf after the final transfer", async (context) => {
  // Given a cold collection and a symlink introduced after all GETs.
  using fixture = disposableJvmSourceSink(undefined, { presentIds: [] });
  const { source, ledger } = fixture;
  const target = join(ledger.root, "untouched");
  mkdirSync(target, { mode: 0o700 });
  const { stage, handoff, server } = await startAssembly(
    context,
    fixture,
    null,
    {
      beforeObserve(invocation, count) {
        if (count === source.preview.missingBlobs.length + 1)
          symlinkSync(target, allocationLeaf(fixture, invocation));
      },
    },
  );

  // When assembly reaches the occupied collection name.
  await publishHeld(fixture, stage);

  // Then no files cross the symlink and the original allocation stays retained.
  expect(handoff).not.toHaveBeenCalled();
  expect(server.requests).toHaveLength(source.preview.missingBlobs.length);
  expect(
    lstatSync(allocationLeaf(fixture, stage.mock.calls[0]!)).isSymbolicLink(),
  ).toBe(true);
  expect(readdirSync(target)).toEqual([]);
  await checkRestart(fixture, stage);
});
