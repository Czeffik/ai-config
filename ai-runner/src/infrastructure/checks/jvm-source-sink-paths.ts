import {
  lstatSync,
  mkdirSync,
  opendirSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { OfflinePublicationPathIdentity } from "../sqlite/offline-publication.js";

export type StagingRootPin = OfflinePublicationPathIdentity &
  Readonly<{ ownerUid: number }>;

const allocationName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const blobDirectoryName = "jvm-source-blobs";

export function requirePrivateSource(condition: unknown): asserts condition {
  if (!condition) throw new Error("jvm-private-source-unavailable");
}

export function samePhysicalFile(first: BigIntStats, last: BigIntStats) {
  return (
    first.dev === last.dev &&
    first.ino === last.ino &&
    first.birthtimeNs === last.birthtimeNs
  );
}

export function sameFileTimes(first: BigIntStats, last: BigIntStats) {
  return first.ctimeNs === last.ctimeNs && first.mtimeNs === last.mtimeNs;
}

export function permissionBits(stat: BigIntStats) {
  return stat.mode & 0o7777n;
}

function directoryStat(path: string, checkpoint: () => void) {
  checkpoint();
  const stat = lstatSync(path, { bigint: true });
  requirePrivateSource(stat.isDirectory());
  return stat;
}

function privateDirectory(stat: BigIntStats, owner: bigint, device: bigint) {
  return (
    stat.uid === owner && stat.dev === device && permissionBits(stat) === 0o700n
  );
}

export function createPrivateSourcePaths(
  directory: string,
  pin: StagingRootPin,
  checkpoint: () => void,
) {
  const { path, ownerUid, device, inode, birthtime } = pin;
  requirePrivateSource(
    path.startsWith(sep) &&
      path !== sep &&
      path === resolve(path) &&
      path === path.normalize("NFC") &&
      ownerUid === process.getuid?.() &&
      allocationName.test(basename(directory)) &&
      directory === join(path, basename(directory)),
  );
  checkpoint();
  requirePrivateSource(realpathSync.native(path) === path);
  const owner = BigInt(ownerUid);
  const root = directoryStat(path, checkpoint);
  requirePrivateSource(
    privateDirectory(root, owner, root.dev) &&
      String(root.dev) === device &&
      String(root.ino) === inode &&
      String(root.birthtimeNs) === birthtime,
  );

  const ancestors: [string, BigIntStats][] = [[path, root]];
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const stat = directoryStat(parent, checkpoint);
    const mode = permissionBits(stat);
    requirePrivateSource(
      (stat.uid === 0n || stat.uid === owner) &&
        ((mode & 0o022n) === 0n ||
          (stat.uid === 0n && (mode & 0o1000n) !== 0n)),
    );
    ancestors.push([parent, stat]);
    if (parent === sep) break;
  }
  ancestors.reverse();

  function verifyPaths(check: () => void) {
    for (const [entry, expected] of ancestors) {
      const current = directoryStat(entry, check);
      requirePrivateSource(
        samePhysicalFile(expected, current) &&
          current.uid === expected.uid &&
          current.mode === expected.mode,
      );
    }
  }

  // This custody excludes other writers and renames of every held ancestor.
  // Exclusive creation still rejects an occupied name without touching it.
  const blobs = join(directory, blobDirectoryName);
  for (const entry of [directory, blobs]) {
    verifyPaths(checkpoint);
    mkdirSync(entry, { mode: 0o700 });
    const stat = directoryStat(entry, checkpoint);
    requirePrivateSource(privateDirectory(stat, owner, root.dev));
    ancestors.push([entry, stat]);
  }

  return {
    blobs,
    owner,
    device: root.dev,
    verifyPaths,
    verifyPrivateBlobs(
      confirmed: ReadonlyMap<string, BigIntStats>,
      check: () => void,
      activeDigest?: string,
    ) {
      check();
      const contents = opendirSync(blobs, { bufferSize: 16 });
      try {
        const remaining = new Set(confirmed.keys());
        for (;;) {
          check();
          const entry = contents.readSync();
          if (!entry) break;
          requirePrivateSource(entry.isFile());
          if (entry.name === activeDigest) continue;
          requirePrivateSource(remaining.delete(entry.name));
          const previous = confirmed.get(entry.name)!;
          check();
          const current = lstatSync(join(blobs, entry.name), { bigint: true });
          requirePrivateSource(
            current.isFile() &&
              samePhysicalFile(previous, current) &&
              current.uid === previous.uid &&
              current.gid === previous.gid &&
              current.mode === previous.mode &&
              current.size === previous.size &&
              current.nlink === 1n &&
              sameFileTimes(previous, current),
          );
        }
        requirePrivateSource(remaining.size === 0);
      } finally {
        contents.closeSync();
      }
    },
  };
}
