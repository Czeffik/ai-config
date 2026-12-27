import {
  lstatSync,
  mkdirSync,
  opendirSync,
  realpathSync,
  type BigIntStats,
  type Dirent,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { OfflinePublicationPathIdentity } from "../sqlite/offline-publication.js";

export type StagingRootPin = OfflinePublicationPathIdentity &
  Readonly<{ ownerUid: number }>;

const allocationName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const jvmSourceDigestName = /^sha256:[a-f0-9]{64}$/;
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

export function pinPrivateSourceRoot(
  pin: StagingRootPin,
  checkpoint: () => void,
) {
  const { path, ownerUid, device, inode, birthtime } = pin;
  requirePrivateSource(
    path.startsWith(sep) &&
      path !== sep &&
      path === resolve(path) &&
      path === path.normalize("NFC") &&
      ownerUid === process.getuid?.(),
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

  verifyDirectories(ancestors, checkpoint);
  return {
    path,
    owner,
    device: root.dev,
    verifyPaths: (check: () => void) => verifyDirectories(ancestors, check),
    isWithin(candidate: StagingRootPin) {
      return ancestors.some(
        ([, stat]) =>
          String(stat.dev) === candidate.device &&
          String(stat.ino) === candidate.inode &&
          String(stat.birthtimeNs) === candidate.birthtime,
      );
    },
  };
}

function verifyDirectories(
  directories: readonly (readonly [string, BigIntStats])[],
  check: () => void,
) {
  for (const [entry, expected] of directories) {
    const current = directoryStat(entry, check);
    requirePrivateSource(
      samePhysicalFile(expected, current) &&
        current.uid === expected.uid &&
        current.gid === expected.gid &&
        current.mode === expected.mode,
    );
  }
}

export function sourcePathIdentity(path: string, stat: BigIntStats) {
  return {
    path,
    device: String(stat.dev),
    inode: String(stat.ino),
    birthtime: String(stat.birthtimeNs),
  } satisfies OfflinePublicationPathIdentity;
}

export function createPrivateSourcePaths(
  directory: string,
  root: ReturnType<typeof pinPrivateSourceRoot>,
  checkpoint: () => void,
  hasBlobs: boolean,
) {
  requirePrivateSource(
    allocationName.test(basename(directory)) &&
      directory === join(root.path, basename(directory)),
  );
  const { owner, device } = root;
  const directories: [string, BigIntStats][] = [];
  const blobs = join(directory, blobDirectoryName);

  function verifyPaths(check: () => void) {
    root.verifyPaths(check);
    verifyDirectories(directories, check);
  }

  function createDirectory(path: string, check: () => void) {
    // Independent custody protects held parents. Exclusive creation also
    // refuses an occupied leaf without touching it.
    verifyPaths(check);
    mkdirSync(path, { mode: 0o700 });
    const stat = directoryStat(path, check);
    requirePrivateSource(privateDirectory(stat, owner, device));
    directories.push([path, stat]);
    return sourcePathIdentity(path, stat);
  }

  createDirectory(directory, checkpoint);
  if (hasBlobs) createDirectory(blobs, checkpoint);

  function verifyAllocation(digest: string | null, check: () => void) {
    verifyPaths(check);
    const expected = new Set(hasBlobs ? [blobDirectoryName] : []);
    if (digest) expected.add(digest);
    visitDirectory(directory, expected, check, (entry) => {
      requirePrivateSource(entry.isDirectory());
    });
  }

  return {
    blobs,
    owner,
    device,
    verifyPaths,
    createCollection(digest: string, check: () => void) {
      requirePrivateSource(jvmSourceDigestName.test(digest));
      verifyAllocation(null, check);
      return createDirectory(join(directory, digest), check);
    },
    verifyAllocation,
    verifyPrivateBlobs(
      confirmed: ReadonlyMap<string, BigIntStats>,
      check: () => void,
      activeDigest?: string,
    ) {
      verifyBlobDirectory(blobs, confirmed, check, activeDigest);
    },
  };
}

function visitDirectory(
  path: string,
  remaining: Set<string>,
  check: () => void,
  verify: (entry: Dirent) => void,
) {
  check();
  const contents = opendirSync(path, { bufferSize: 16 });
  try {
    for (;;) {
      check();
      const entry = contents.readSync();
      if (!entry) break;
      requirePrivateSource(remaining.delete(entry.name));
      verify(entry);
    }
    requirePrivateSource(remaining.size === 0);
  } finally {
    contents.closeSync();
  }
}

export function verifyBlobDirectory(
  path: string,
  identities: ReadonlyMap<string, BigIntStats>,
  check: () => void,
  activeDigest?: string,
) {
  const expected = new Set(identities.keys());
  if (activeDigest) expected.add(activeDigest);
  visitDirectory(path, expected, check, (entry) => {
    requirePrivateSource(entry.isFile());
    if (entry.name !== activeDigest) {
      check();
      verifyBlobIdentity(
        identities.get(entry.name)!,
        lstatSync(join(path, entry.name), { bigint: true }),
      );
    }
  });
}

export function verifyBlobIdentity(
  previous: BigIntStats,
  current: BigIntStats,
) {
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
