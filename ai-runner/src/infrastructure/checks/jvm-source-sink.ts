import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  type BigIntStats,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import {
  same,
  snapshot,
  validVersion,
} from "../../domain/coordination/identity.js";
import type {
  OfflinePublicationLookup,
  OfflinePublicationObservation,
} from "../../domain/coordination/offline-publication.js";
import { prepareJvmSourceBlobs } from "../../domain/delivery/jvm-provision.js";
import { canonicalJvmProvisionRecord } from "../../domain/delivery/jvm-provision-authority.js";
import type { JvmSourceTransferFacts } from "../../domain/delivery/jvm-transfer.js";
import type {
  OfflinePublicationStager,
  OfflinePublicationStaging,
  OfflinePublicationPathIdentity,
} from "../sqlite/offline-publication.js";
import {
  createJvmSourceHttpsStage,
  createJvmSourceLoopbackFixtureStage,
  type JvmSourcePrivateSink,
  type JvmSourceStageTiming,
} from "./jvm-source.js";
import {
  copyJvmSourceBlob,
  jvmSourceChunkBytes as chunkBytes,
  readPrivateBlobIdentity,
} from "./jvm-source-collection-file.js";
import {
  createPrivateSourcePaths,
  jvmSourceDigestName,
  permissionBits,
  pinPrivateSourceRoot,
  requirePrivateSource,
  sameFileTimes,
  samePhysicalFile,
  sourcePathIdentity,
  verifyBlobDirectory,
  verifyBlobIdentity,
  type StagingRootPin,
} from "./jvm-source-sink-paths.js";

type Claim = Parameters<OfflinePublicationStager>[0];
type Preview = JvmSourceTransferFacts["sealedPreview"];
type Measurement = Parameters<JvmSourcePrivateSink["begin"]>[0];

export type JvmSourceStoreCustody = Readonly<{
  kind: "exclusive-local";
  root: StagingRootPin;
  /** Custody of the canonical private namespace, its ancestors and inputs. */
  isHeld(): boolean;
}>;

export type JvmSourceSinkOptions = Readonly<{
  claim: Claim;
  inspectClaim: Parameters<OfflinePublicationStager>[1];
  staging: OfflinePublicationStaging;
  /** Read independently from trusted custody for this exact approved claim. */
  sealedPreview: Preview;
  observePublication: OfflinePublicationLookup["observe"];
  custody: JvmSourceStoreCustody;
  nowMs(): number;
  signal: AbortSignal;
}>;

const guarded = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const readOnly = guarded | constants.O_RDONLY;
const writeOnly = guarded | constants.O_WRONLY;

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function seal(value: object) {
  return `sha256:${hash(canonicalJvmProvisionRecord(value))}`;
}

function bindPreview(claim: Claim, preview: Preview) {
  const {
    command: { scope },
    approval,
    usage,
  } = claim;
  const { previewDigest, ...body } = preview;
  const { collection, missingBlobs, totalBytes, missingBytes, limits } = body;
  requirePrivateSource(
    scope.kind === "jvm-source-collection" &&
      body.kind === "previewed" &&
      previewDigest === scope.previewDigest &&
      body.authorityDigest === scope.authorityDigest &&
      body.snapshotDigest === scope.snapshotDigest &&
      seal(body) === previewDigest &&
      jvmSourceDigestName.test(scope.collectionDigest) &&
      seal(collection) === scope.collectionDigest &&
      collection.length === usage.items &&
      totalBytes === usage.totalBytes &&
      usage.items <= Math.min(limits.maxItems, approval.limits.maxItems) &&
      totalBytes <=
        Math.min(limits.maxTotalBytes, approval.limits.maxTotalBytes),
  );
  let previousDigest = "";
  let measuredTotal = 0;
  for (const { digest, bytes } of collection) {
    requirePrivateSource(
      jvmSourceDigestName.test(digest) &&
        digest > previousDigest &&
        validVersion(bytes) &&
        bytes > 0,
    );
    measuredTotal += bytes;
    previousDigest = digest;
  }
  const largest = collection.reduce(
    (max, blob) => Math.max(max, blob.bytes),
    0,
  );
  requirePrivateSource(
    validVersion(measuredTotal) &&
      measuredTotal === totalBytes &&
      largest === usage.largestItemBytes &&
      largest <= Math.min(limits.maxBlobBytes, approval.limits.maxItemBytes) &&
      missingBlobs.reduce((sum, blob) => sum + blob.bytes, 0) ===
        missingBytes &&
      missingBytes <= totalBytes,
  );

  let index = 0;
  previousDigest = "";
  return missingBlobs.map(({ digest, bytes }) => {
    requirePrivateSource(
      jvmSourceDigestName.test(digest) &&
        digest > previousDigest &&
        validVersion(bytes) &&
        bytes > 0 &&
        bytes <= largest,
    );
    while (index < collection.length && collection[index]!.digest < digest)
      index++;
    const member = collection[index];
    requirePrivateSource(member?.digest === digest && member.bytes === bytes);
    previousDigest = digest;
    return Object.freeze({ digest, bytes });
  });
}

/** Make a lazy, one-use factory in the trusted ledger's winning callback. */
export function createJvmSourceFileSink(options: JvmSourceSinkOptions) {
  return createSinkSession(options).openSink;
}

function createSinkSession(
  options: JvmSourceSinkOptions,
  timing?: JvmSourceStageTiming,
) {
  const {
    claim,
    inspectClaim,
    staging: { directory },
    custody,
    observePublication,
    signal,
    nowMs,
  } = options;
  const { kind, isHeld } = custody;
  const pin = snapshot(custody.root);
  const original = snapshot(claim);
  const preview = snapshot(options.sealedPreview);
  const startedAt = timing?.startedAt ?? performance.now();

  let opened = false;
  let revoked = false;
  let previousMs = Math.max(original.claimedAtMs, timing?.observedStart ?? 0);
  let paths: ReturnType<typeof createPrivateSourcePaths> | undefined;
  let root: ReturnType<typeof pinPrivateSourceRoot> | undefined;
  let approved: ReturnType<typeof bindPreview> | undefined;
  const confirmed = new Map<string, BigIntStats>();
  const { approval } = original;
  const deadline = Math.min(
    approval.expiresAtMs,
    original.claimedAtMs + approval.limits.maxDurationMs,
    original.claimedAtMs + preview.limits.maxSeconds * 1_000,
  );
  let monotonicDeadline =
    timing && startedAt + (deadline - timing.observedStart);

  function quarantine() {
    // Operations own their descriptor until an already submitted syscall settles.
    revoked = true;
  }

  function checkCancellation(phase?: AbortSignal) {
    requirePrivateSource(!revoked && !signal.aborted && !phase?.aborted);
  }

  function checkpoint(phase?: AbortSignal) {
    checkCancellation(phase);
    requirePrivateSource(kind === "exclusive-local" && isHeld() === true);
    checkCancellation(phase);
    const now = nowMs();
    monotonicDeadline ??= startedAt + (deadline - now);
    requirePrivateSource(
      validVersion(now) &&
        now >= previousMs &&
        now < deadline &&
        performance.now() < monotonicDeadline,
    );
    previousMs = now;
    checkCancellation(phase);
    return now;
  }

  function checkClaim(phase?: AbortSignal) {
    checkpoint(phase);
    requirePrivateSource(
      same(claim, original) && same(inspectClaim(), original),
    );
    checkpoint(phase);
    return checkPublication(observePublication(original.command), phase);
  }

  function checkPublication(
    observed: OfflinePublicationObservation | null,
    phase?: AbortSignal,
  ) {
    const now = checkpoint(phase);
    requirePrivateSource(
      observed &&
        observed.principalId === original.command.ownerId &&
        same(observed.approval, approval) &&
        observed.current?.revision === original.command.revision &&
        same(observed.current.scope, original.command.scope) &&
        same(observed.current.usage, original.usage) &&
        observed.custody.kind === "vacant" &&
        observed.custody.ownerId === original.command.ownerId &&
        observed.custody.destination === original.command.scope.destination &&
        observed.custody.rootDigest === original.rootDigest &&
        observed.staged === null &&
        validVersion(observed.nowMs) &&
        validVersion(observed.observedAtMs) &&
        observed.observedAtMs >= original.claimedAtMs &&
        observed.observedAtMs <= observed.nowMs &&
        observed.nowMs <= now &&
        now - observed.observedAtMs <= approval.limits.maxObservationMs,
    );
    return observed.observedAtMs;
  }

  function identifyStagingRoot() {
    root ??= pinPrivateSourceRoot(pin, checkpoint);
    root.verifyPaths(checkpoint);
    return root;
  }

  function openSink(
    candidate: Claim,
    allocation: string,
  ): JvmSourcePrivateSink {
    try {
      requirePrivateSource(
        !opened && candidate === claim && allocation === directory,
      );
      opened = true;
      checkClaim();
      approved ??= bindPreview(original, preview);
      paths = createPrivateSourcePaths(
        directory,
        identifyStagingRoot(),
        checkpoint,
        true,
      );
      return privateSink(
        paths,
        approved,
        confirmed,
        checkClaim,
        checkpoint,
        quarantine,
      );
    } catch (error) {
      quarantine();
      throw error;
    }
  }

  function finishTransfers() {
    checkClaim();
    approved ??= bindPreview(original, preview);
    requirePrivateSource(confirmed.size === approved.length);
    if (paths) {
      paths.verifyPaths(checkpoint);
      paths.verifyPrivateBlobs(confirmed, checkpoint);
    } else {
      requirePrivateSource(approved.length === 0 && !opened);
      opened = true;
      paths = createPrivateSourcePaths(
        directory,
        identifyStagingRoot(),
        checkpoint,
        false,
      );
    }
    return { paths, confirmed };
  }

  return {
    original,
    preview,
    pin,
    directory,
    deadline,
    checkpoint,
    checkClaim,
    checkPublication,
    identifyStagingRoot,
    openSink,
    finishTransfers,
    quarantine,
  };
}

type JvmSourceAssemblyOptions = Omit<
  JvmSourceSinkOptions,
  "claim" | "inspectClaim" | "staging"
> & {
  /** One independent read of the original preview inputs and their source
   * namespace. Never derive this authority from the staging allocation. */
  observeSource(
    command: Claim["command"],
  ):
    | (JvmSourceTransferFacts &
        Readonly<{ sourceStore: JvmSourceStoreCustody | null }>)
    | null;
};

export type JvmSourceAssemblyHandoff = Readonly<{
  claim: Claim;
  allocation: string;
  collectionDigest: string;
  location: OfflinePublicationPathIdentity;
  deadlineMs: number;
  monotonicDeadline: number;
  inventory: readonly (Measurement &
    Readonly<{
      location: OfflinePublicationPathIdentity;
      source: OfflinePublicationPathIdentity;
    }>)[];
}>;

type Handoff = (collection: JvmSourceAssemblyHandoff) => void | Promise<void>;
type Transport = typeof createJvmSourceHttpsStage<
  null,
  OfflinePublicationStaging
>;

/** Compose under the winning SQLite callback. The handoff attests measured
 * private work. Durable sealing and immutable custody require a separate stage. */
export function createJvmSourceHttpsAssemblyStage(
  options: JvmSourceAssemblyOptions,
  handoff: Handoff,
) {
  return composeAssemblyStage(createJvmSourceHttpsStage, options, handoff);
}

/** Test-only transport redirection through the same successful continuation. */
export function createJvmSourceLoopbackFixtureAssemblyStage(
  endpoint: Parameters<typeof createJvmSourceLoopbackFixtureStage>[0],
  options: JvmSourceAssemblyOptions,
  handoff: Handoff,
) {
  return composeAssemblyStage(
    (transport, next) =>
      createJvmSourceLoopbackFixtureStage(endpoint, transport, next),
    options,
    handoff,
  );
}

function composeAssemblyStage(
  transport: Transport,
  options: JvmSourceAssemblyOptions,
  handoff: Handoff,
): OfflinePublicationStager {
  return async (claim, inspectClaim, consumeTransfer, staging) => {
    // The generic transfer stage also forwards non-JVM publications.
    if (claim.command.scope.kind !== "jvm-source-collection") return null;
    try {
      const timing = {
        startedAt: performance.now(),
        observedStart: options.nowMs(),
      };
      requirePrivateSource(
        validVersion(timing.observedStart) &&
          timing.observedStart >= claim.claimedAtMs,
      );
      const session = createSinkSession(
        { ...options, claim, inspectClaim, staging },
        timing,
      );
      const source = observeOriginalSource(session, (command) =>
        options.observeSource(command),
      );
      const stage = transport(
        {
          observe: source.observe,
          nowMs: options.nowMs,
          signal: options.signal,
          timing,
          openSink: session.openSink,
        },
        async () => {
          await assembleCollection(session, source, timing, handoff);
          return null;
        },
      );
      try {
        return await stage(claim, inspectClaim, consumeTransfer, staging);
      } finally {
        session.quarantine();
      }
    } catch {
      return null;
    }
  };
}

type SinkSession = ReturnType<typeof createSinkSession>;

function observeOriginalSource(
  session: SinkSession,
  readSource: JvmSourceAssemblyOptions["observeSource"],
) {
  const { original, preview, checkpoint } = session;
  const missing = new Set(preview.missingBlobs.map(({ digest }) => digest));
  const available = preview.collection.filter(
    ({ digest }) => !missing.has(digest),
  );
  let store: ReturnType<typeof bindOriginalStore> | undefined;

  function observe(command: Claim["command"]) {
    session.checkClaim();
    const facts = readSource(command);
    requirePrivateSource(facts && same(facts.sealedPreview, preview));
    session.checkPublication(facts.publication);
    requirePrivateSource(
      same(
        prepareJvmSourceBlobs(facts.sourceCommand, facts.sourceFacts, hash),
        preview,
      ),
    );
    const stagingRoot = session.identifyStagingRoot();
    if (available.length) {
      const custody = facts.sourceStore;
      requirePrivateSource(custody?.kind === "exclusive-local");
      store ??= bindOriginalStore(
        custody,
        available,
        { root: stagingRoot, pin: session.pin },
        checkpoint,
      );
      requirePrivateSource(
        same(store.pin, custody.root) && custody.isHeld() === true,
      );
      store.verifyInputs(checkpoint);
    }
    return facts;
  }

  return {
    observe,
    refresh: () => observe(original.command),
    verifyPaths(check: () => void) {
      store?.verifyPaths(check);
    },
    verifyInputs(check: () => void) {
      store?.verifyInputs(check);
    },
    input(digest: string) {
      return store?.inputs.get(digest);
    },
  };
}

function bindOriginalStore(
  custody: JvmSourceStoreCustody,
  available: readonly Measurement[],
  staging: Readonly<{
    pin: StagingRootPin;
    root: ReturnType<typeof pinPrivateSourceRoot>;
  }>,
  checkpoint: () => void,
) {
  const pin = snapshot(custody.root);
  const isHeld = custody.isHeld;
  function checkCustody(check: () => void) {
    check();
    requirePrivateSource(isHeld() === true);
    check();
  }
  const root = pinPrivateSourceRoot(pin, () => checkCustody(checkpoint));
  requirePrivateSource(
    !staging.root.isWithin(pin) && !root.isWithin(staging.pin),
  );
  const inputs = new Map(
    available.map(({ digest, bytes }) => {
      requirePrivateSource(jvmSourceDigestName.test(digest));
      const path = join(root.path, digest);
      const identity = readPrivateBlobIdentity(path, root, bytes, () =>
        checkCustody(checkpoint),
      );
      return [digest, { path, identity }];
    }),
  );

  function verifyPaths(check: () => void) {
    root.verifyPaths(() => checkCustody(check));
  }

  return {
    pin,
    inputs,
    verifyPaths,
    verifyInputs(check: () => void) {
      verifyPaths(check);
      for (const { path, identity } of inputs.values()) {
        checkCustody(check);
        verifyBlobIdentity(identity, lstatSync(path, { bigint: true }));
      }
    },
  };
}

async function assembleCollection(
  session: SinkSession,
  source: ReturnType<typeof observeOriginalSource>,
  timing: JvmSourceStageTiming,
  handoff: Handoff,
) {
  const { original, preview, checkpoint, deadline } = session;
  const { scope } = original.command;
  requirePrivateSource(scope.kind === "jvm-source-collection");
  source.refresh();
  const { paths, confirmed } = session.finishTransfers();
  function checkPaths() {
    paths.verifyPaths(checkpoint);
    source.verifyPaths(checkpoint);
  }
  const { collectionDigest } = scope;
  const location = paths.createCollection(collectionDigest, checkpoint);
  const outputs = new Map<string, BigIntStats>();
  const inventory = [];
  const physicalFiles = new Set<string>();

  function requireDistinct(stat: BigIntStats) {
    const key = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    requirePrivateSource(!physicalFiles.has(key));
    physicalFiles.add(key);
  }

  for (const { digest, bytes } of preview.collection) {
    // Both maps are keyed by their disjoint classes in the original preview.
    const transferred = confirmed.get(digest);
    const input = transferred
      ? { path: join(paths.blobs, digest), identity: transferred }
      : source.input(digest);
    requirePrivateSource(input);
    requireDistinct(input.identity);
    const output = join(location.path, digest);
    const { identity, measurement } = await copyJvmSourceBlob(
      input,
      output,
      paths,
      { digest, bytes },
      checkPaths,
      session.checkClaim,
    );
    requireDistinct(identity);
    outputs.set(digest, identity);
    inventory.push({
      ...measurement,
      location: sourcePathIdentity(output, identity),
      source: sourcePathIdentity(input.path, input.identity),
    });
  }

  const sourceObservedAtMs = source.refresh().publication.observedAtMs;
  session.checkClaim();
  const measuredCollection = inventory.map(({ digest, bytes }, index) => ({
    ...preview.collection[index]!,
    digest,
    bytes,
  }));
  requirePrivateSource(seal(measuredCollection) === collectionDigest);
  const evidence = snapshot({
    claim: original,
    allocation: session.directory,
    collectionDigest,
    location,
    inventory,
    deadlineMs: deadline,
    monotonicDeadline: timing.startedAt + (deadline - timing.observedStart),
  });
  const publicationObservedAtMs = session.checkClaim();
  paths.verifyAllocation(collectionDigest, checkpoint);
  if (confirmed.size) paths.verifyPrivateBlobs(confirmed, checkpoint);
  source.verifyInputs(checkpoint);
  verifyBlobDirectory(location.path, outputs, checkpoint);
  checkPaths();
  const oldestObservationMs = Math.min(
    sourceObservedAtMs,
    publicationObservedAtMs,
  );
  requirePrivateSource(
    checkpoint() - oldestObservationMs <=
      original.approval.limits.maxObservationMs,
  );
  await handoff(evidence);
}

function privateSink(
  paths: ReturnType<typeof createPrivateSourcePaths>,
  approved: readonly Measurement[],
  confirmed: Map<string, BigIntStats>,
  checkClaim: (phase?: AbortSignal) => void,
  checkpoint: (phase?: AbortSignal) => void,
  quarantine: () => void,
): JvmSourcePrivateSink {
  let writerActive = false;
  return {
    begin(candidate) {
      try {
        checkClaim();
        const expected = approved[confirmed.size];
        requirePrivateSource(
          !writerActive &&
            expected &&
            candidate.digest === expected.digest &&
            candidate.bytes === expected.bytes,
        );
        writerActive = true;
        paths.verifyPaths(checkpoint);
        paths.verifyPrivateBlobs(confirmed, checkpoint);
        return newWriter(
          paths,
          expected,
          confirmed,
          checkClaim,
          checkpoint,
          quarantine,
          (stat) => {
            confirmed.set(expected.digest, stat);
            writerActive = false;
          },
        );
      } catch (error) {
        quarantine();
        throw error;
      }
    },
    quarantine,
  };
}

function newWriter(
  paths: ReturnType<typeof createPrivateSourcePaths>,
  expected: Measurement,
  confirmed: ReadonlyMap<string, BigIntStats>,
  checkClaim: (phase?: AbortSignal) => void,
  checkpoint: (phase?: AbortSignal) => void,
  quarantine: () => void,
  complete: (stat: BigIntStats) => void,
): ReturnType<JvmSourcePrivateSink["begin"]> {
  const path = join(paths.blobs, expected.digest);

  function checkFile(stat: BigIntStats, mode: bigint, bytes: number) {
    requirePrivateSource(
      stat.isFile() &&
        stat.dev === paths.device &&
        stat.uid === paths.owner &&
        stat.nlink === 1n &&
        permissionBits(stat) === mode &&
        stat.size === BigInt(bytes),
    );
  }

  checkpoint();
  const fd = openSync(
    path,
    writeOnly | constants.O_CREAT | constants.O_EXCL,
    0o600,
  );
  let identity: BigIntStats;
  try {
    checkpoint();
    identity = fstatSync(fd, { bigint: true });
    checkFile(identity, 0o600n, 0);
  } finally {
    closeSync(fd);
  }

  function checkLeaf(mode: bigint, bytes: number, check: () => void) {
    check();
    const stat = lstatSync(path, { bigint: true });
    checkFile(stat, mode, bytes);
    requirePrivateSource(samePhysicalFile(identity, stat));
    return stat;
  }

  checkLeaf(0o600n, 0, checkpoint);
  let written = 0;
  let busy = false;
  let completeWriter = false;
  let phase: AbortSignal | undefined;

  async function run<T>(
    signal: AbortSignal,
    operation: (check: () => void) => Promise<T>,
    settled?: (check: () => void) => void,
  ) {
    if (busy || completeWriter) {
      quarantine();
      throw new Error("jvm-private-source-unavailable");
    }
    busy = true;
    try {
      phase ??= signal;
      requirePrivateSource(phase === signal);
      checkClaim(signal);
      const check = () => checkpoint(signal);
      paths.verifyPaths(check);
      const result = await operation(check);
      check();
      settled?.(check);
      return result;
    } catch (error) {
      quarantine();
      throw error;
    } finally {
      busy = false;
    }
  }

  return {
    write(chunk, signal) {
      return run(signal, async (check) => {
        requirePrivateSource(
          Buffer.isBuffer(chunk) && chunk.length <= expected.bytes - written,
        );
        checkLeaf(0o600n, written, check);
        check();
        const file = await open(path, writeOnly);
        try {
          check();
          const stat = await file.stat({ bigint: true });
          checkFile(stat, 0o600n, written);
          requirePrivateSource(samePhysicalFile(identity, stat));
          for (let offset = 0; offset < chunk.length;) {
            paths.verifyPaths(check);
            checkLeaf(0o600n, written, check);
            const count = Math.min(chunkBytes, chunk.length - offset);
            const part = Buffer.from(chunk.subarray(offset, offset + count));
            const { bytesWritten } = await file.write(part, 0, count, written);
            check();
            requirePrivateSource(bytesWritten === count);
            written += bytesWritten;
            offset += bytesWritten;
          }
        } finally {
          await file.close();
        }
        checkClaim(signal);
        paths.verifyPaths(check);
        checkLeaf(0o600n, written, check);
      });
    },
    confirm(signal) {
      let restricted: BigIntStats;
      return run(
        signal,
        async (check) => {
          requirePrivateSource(written === expected.bytes);
          checkLeaf(0o600n, written, check);
          check();
          const file = await open(path, readOnly);
          let measured: Measurement;
          try {
            check();
            const before = await file.stat({ bigint: true });
            checkFile(before, 0o600n, written);
            requirePrivateSource(samePhysicalFile(identity, before));
            paths.verifyPaths(check);
            check();
            await file.chmod(0o400);
            check();
            restricted = await file.stat({ bigint: true });
            checkFile(restricted, 0o400n, written);
            requirePrivateSource(samePhysicalFile(identity, restricted));

            const hash = createHash("sha256");
            const buffer = Buffer.alloc(chunkBytes);
            let bytes = 0;
            while (bytes < written) {
              check();
              const { bytesRead } = await file.read(
                buffer,
                0,
                Math.min(buffer.length, written - bytes),
                bytes,
              );
              check();
              requirePrivateSource(bytesRead > 0);
              hash.update(buffer.subarray(0, bytesRead));
              bytes += bytesRead;
            }
            measured = Object.freeze({
              bytes,
              digest: `sha256:${hash.digest("hex")}`,
            });
            requirePrivateSource(same(measured, expected));
          } finally {
            await file.close();
          }
          return measured;
        },
        (check) => {
          checkClaim(signal);
          paths.verifyPaths(check);
          paths.verifyPrivateBlobs(confirmed, check, expected.digest);
          const stat = checkLeaf(0o400n, expected.bytes, check);
          requirePrivateSource(sameFileTimes(restricted, stat));
          completeWriter = true;
          complete(stat);
        },
      );
    },
  };
}
