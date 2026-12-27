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
import type { OfflinePublicationLookup } from "../../domain/coordination/offline-publication.js";
import { canonicalJvmProvisionRecord } from "../../domain/delivery/jvm-provision-authority.js";
import type { JvmSourceTransferFacts } from "../../domain/delivery/jvm-transfer.js";
import type {
  OfflinePublicationStager,
  OfflinePublicationStaging,
} from "../sqlite/offline-publication.js";
import type { JvmSourcePrivateSink } from "./jvm-source.js";
import {
  createPrivateSourcePaths,
  permissionBits,
  requirePrivateSource,
  sameFileTimes,
  samePhysicalFile,
  type StagingRootPin,
} from "./jvm-source-sink-paths.js";

type Claim = Parameters<OfflinePublicationStager>[0];
type Preview = JvmSourceTransferFacts["sealedPreview"];
type Measurement = Parameters<JvmSourcePrivateSink["begin"]>[0];

export type JvmSourceSinkOptions = Readonly<{
  claim: Claim;
  inspectClaim: Parameters<OfflinePublicationStager>[1];
  staging: OfflinePublicationStaging;
  /** Read independently from trusted custody for this exact approved claim. */
  sealedPreview: Preview;
  observePublication: OfflinePublicationLookup["observe"];
  custody: Readonly<{
    kind: "exclusive-local";
    root: StagingRootPin;
    /** Held independently over the private local namespace and its ancestors. */
    isHeld(): boolean;
  }>;
  nowMs(): number;
  signal: AbortSignal;
}>;

const chunkBytes = 64 * 1024;
const guarded = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const readOnly = guarded | constants.O_RDONLY;
const writeOnly = guarded | constants.O_WRONLY;
const digestName = /^sha256:[a-f0-9]{64}$/;

function seal(value: object) {
  return `sha256:${createHash("sha256").update(canonicalJvmProvisionRecord(value)).digest("hex")}`;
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
      seal(collection) === scope.collectionDigest &&
      collection.length === usage.items &&
      totalBytes === usage.totalBytes &&
      usage.items <= Math.min(limits.maxItems, approval.limits.maxItems) &&
      totalBytes <=
        Math.min(limits.maxTotalBytes, approval.limits.maxTotalBytes),
  );
  const largest = collection.reduce(
    (max, blob) => Math.max(max, blob.bytes),
    0,
  );
  requirePrivateSource(
    largest === usage.largestItemBytes &&
      largest <= Math.min(limits.maxBlobBytes, approval.limits.maxItemBytes) &&
      missingBlobs.reduce((sum, blob) => sum + blob.bytes, 0) ===
        missingBytes &&
      missingBytes <= totalBytes,
  );

  let index = 0;
  let previousDigest = "";
  return missingBlobs.map(({ digest, bytes }) => {
    requirePrivateSource(
      digestName.test(digest) &&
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
  const startedAt = performance.now();

  let opened = false;
  let revoked = false;
  let previousMs = original.claimedAtMs;
  let monotonicDeadline: number | undefined;
  const { approval } = original;
  const deadline = Math.min(
    approval.expiresAtMs,
    original.claimedAtMs + approval.limits.maxDurationMs,
    original.claimedAtMs + preview.limits.maxSeconds * 1_000,
  );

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
    const observed = observePublication(original.command);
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
  }

  return (candidate: Claim, allocation: string): JvmSourcePrivateSink => {
    try {
      requirePrivateSource(
        !opened && candidate === claim && allocation === directory,
      );
      opened = true;
      checkClaim();
      const approved = bindPreview(original, preview);
      const paths = createPrivateSourcePaths(directory, pin, checkpoint);
      return privateSink(paths, approved, checkClaim, checkpoint, quarantine);
    } catch (error) {
      quarantine();
      throw error;
    }
  };
}

function privateSink(
  paths: ReturnType<typeof createPrivateSourcePaths>,
  approved: readonly Measurement[],
  checkClaim: (phase?: AbortSignal) => void,
  checkpoint: (phase?: AbortSignal) => void,
  quarantine: () => void,
): JvmSourcePrivateSink {
  const confirmed = new Map<string, BigIntStats>();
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
