import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { freeze, isCredential } from "../../domain/contract-values.js";
import {
  runtimeReleaseAuthority,
  type RuntimeInstallEvidence,
  type RuntimeReleaseAuthority,
} from "../../domain/runtime-install.js";

type Inventory = Extract<
  RuntimeInstallEvidence["destination"],
  { kind: "present" }
>["inventory"];
type Identity = Inventory["root"]["identity"];
type DirectoryBoundary = Readonly<{ path: string; identity: Identity }>;

type Custody = Readonly<{
  kind: "exclusive-local";
  anchor: DirectoryBoundary;
  ownerId: number;
  projectRoots: readonly DirectoryBoundary[];
}>;

type RuntimeInventoryInput = Readonly<{
  authority: unknown;
  custody: Custody | undefined;
  rootPath: string;
  rootIdentity: Identity;
  clock: () => number;
}>;

type Asset = RuntimeReleaseAuthority["assets"][number];
type Node = { children: Map<string, Node> } | { asset: Asset };
type CapturedFile = { asset: Asset; snapshot: BigIntStats };
const unavailable = freeze({ kind: "unavailable" as const });
const chunkBytes = 64 * 1024;

function requireObservation(condition: unknown): asserts condition {
  if (!condition) throw new Error("Runtime inventory unavailable");
}

function isCanonicalPath(path: string): boolean {
  return (
    path.startsWith("/") &&
    path.normalize("NFC") === path &&
    (path === "/" ||
      path
        .slice(1)
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== "..")) &&
    [...path].every((c) => c >= " " && c !== "\x7f" && c !== "\\") &&
    !isCredential(path)
  );
}

function within(path: string, parent: string): boolean {
  return (
    path === parent || path.startsWith(parent === "/" ? "/" : parent + "/")
  );
}

function validateCustody(input: RuntimeInventoryInput): Custody {
  const { custody, rootPath } = input;
  requireObservation(custody?.kind === "exclusive-local");
  const { anchor, ownerId, projectRoots } = custody;
  requireObservation(
    Number.isSafeInteger(ownerId) &&
      ownerId >= 0 &&
      isCanonicalPath(anchor.path) &&
      anchor.path !== "/" &&
      isCanonicalPath(rootPath) &&
      rootPath !== anchor.path &&
      within(rootPath, anchor.path) &&
      Array.isArray(projectRoots),
  );
  return custody;
}

function reviewedTree(
  { assets, limits }: RuntimeReleaseAuthority,
  checkDeadline: () => number,
) {
  requireObservation(assets.length <= limits.maxItems);
  let remaining = limits.maxTotalBytes;
  const tree = new Map<string, Node>();
  const spellings = new Map<string, string>();
  for (const asset of assets) {
    checkDeadline();
    requireObservation(
      asset.sizeBytes <= limits.maxItemBytes && asset.sizeBytes <= remaining,
    );
    remaining -= asset.sizeBytes;
    const segments = asset.path.split("/");
    const name = segments.pop()!;
    let children = tree;
    let prefix = "";
    for (const part of segments) {
      prefix += part;
      const lower = prefix.toLowerCase();
      const existing = spellings.get(lower);
      requireObservation(existing === undefined || existing === prefix);
      spellings.set(lower, prefix);
      let node = children.get(part);
      if (!node) {
        node = { children: new Map() };
        children.set(part, node);
      }
      requireObservation("children" in node);
      children = node.children;
      prefix += "/";
    }
    const lower = (prefix + name).toLowerCase();
    requireObservation(!spellings.has(lower));
    spellings.set(lower, prefix + name);
    children.set(name, { asset });
  }
  return tree;
}

function checkedTime(clock: () => number): number {
  const now = clock();
  requireObservation(Number.isSafeInteger(now) && now >= 0);
  return now;
}

function deadline(
  clock: () => number,
  startedAtMs: number,
  maxObservationMs: number,
) {
  let previous = startedAtMs;
  return () => {
    const now = checkedTime(clock);
    requireObservation(
      now >= previous && now - startedAtMs <= maxObservationMs,
    );
    previous = now;
    return now;
  };
}

function identity(stat: BigIntStats): Identity {
  return { device: stat.dev.toString(), inode: stat.ino.toString() };
}

function matchesIdentity(stat: BigIntStats, expected: Identity): boolean {
  const actual = identity(stat);
  return actual.device === expected.device && actual.inode === expected.inode;
}

function sameSnapshot(first: BigIntStats, last: BigIntStats): boolean {
  return (
    first.dev === last.dev &&
    first.ino === last.ino &&
    first.uid === last.uid &&
    first.gid === last.gid &&
    first.mode === last.mode &&
    first.nlink === last.nlink &&
    first.size === last.size &&
    first.ctimeNs === last.ctimeNs &&
    first.mtimeNs === last.mtimeNs
  );
}

function permissionBits(stat: BigIntStats): bigint {
  return stat.mode & 0o7777n;
}

function privateDirectory(stat: BigIntStats, owner: bigint): boolean {
  const mode = permissionBits(stat);
  return (
    stat.isDirectory() &&
    stat.uid === owner &&
    (mode === 0o500n || mode === 0o700n)
  );
}

function safeAncestor(stat: BigIntStats, owner: bigint): boolean {
  return (
    stat.isDirectory() &&
    (stat.uid === 0n || stat.uid === owner) &&
    (stat.mode & 0o7022n) === 0n &&
    (stat.mode & 0o100n) !== 0n
  );
}

function captureProjectRoots(
  root: string,
  projects: readonly DirectoryBoundary[],
  checkDeadline: () => number,
) {
  const snapshots = new Map<string, BigIntStats>();
  const selected = root.toLowerCase();
  for (const { path, identity } of projects) {
    checkDeadline();
    requireObservation(isCanonicalPath(path));
    const spelling = path.toLowerCase();
    requireObservation(
      !within(selected, spelling) && !within(spelling, selected),
    );
    const stat = lstatSync(path, { bigint: true });
    requireObservation(
      stat.isDirectory() &&
        matchesIdentity(stat, identity) &&
        realpathSync.native(path) === path,
    );
    snapshots.set(path, stat);
  }
  return snapshots;
}

function currentAncestry(
  root: string,
  { anchor, ownerId }: Custody,
  expected: Identity,
  checkDeadline: () => number,
) {
  const owner = BigInt(ownerId);
  const snapshots = new Map<string, BigIntStats>();
  let path = anchor.path;
  checkDeadline();
  const anchorStat = lstatSync(path, { bigint: true });
  requireObservation(
    privateDirectory(anchorStat, owner) &&
      matchesIdentity(anchorStat, anchor.identity),
  );
  requireObservation(realpathSync.native(path) === path);
  snapshots.set(path, anchorStat);
  for (const part of root.slice(path.length + 1).split("/")) {
    path += "/" + part;
    checkDeadline();
    const stat = lstatSync(path, { bigint: true });
    requireObservation(
      stat.dev === anchorStat.dev && safeAncestor(stat, owner),
    );
    snapshots.set(path, stat);
  }
  const rootStat = snapshots.get(root)!;
  requireObservation(
    privateDirectory(rootStat, owner) && matchesIdentity(rootStat, expected),
  );
  requireObservation(realpathSync.native(root) === root);
  return snapshots;
}

function observeNames(
  path: string,
  snapshot: BigIntStats,
  children: Map<string, Node>,
  checkDeadline: () => number,
) {
  const seen = new Set<string>();
  recheck(path, snapshot, checkDeadline);
  const directory = opendirSync(path, { bufferSize: 1 });
  try {
    for (;;) {
      checkDeadline();
      const entry = directory.readSync();
      if (entry === null) break;
      requireObservation(children.has(entry.name) && !seen.has(entry.name));
      seen.add(entry.name);
    }
    requireObservation(seen.size === children.size);
  } finally {
    directory.closeSync();
  }
}

function validateStat(stat: BigIntStats, device: bigint, seen: Set<bigint>) {
  requireObservation(
    stat.dev === device &&
      stat.ino > 0n &&
      stat.nlink > 0n &&
      !seen.has(stat.ino),
  );
  seen.add(stat.ino);
}

function observeTree(
  root: string,
  ancestry: Map<string, BigIntStats>,
  projects: Map<string, BigIntStats>,
  ownerId: number,
  tree: Map<string, Node>,
  checkDeadline: () => number,
) {
  const rootStat = ancestry.get(root)!;
  const owner = BigInt(ownerId);
  const seen = new Set<bigint>();
  for (const stat of projects.values()) {
    if (stat.dev === rootStat.dev) seen.add(stat.ino);
  }
  for (const stat of ancestry.values()) validateStat(stat, rootStat.dev, seen);
  const dirs = new Map<string, BigIntStats>();
  const files: CapturedFile[] = [];
  const pending = [{ relative: "", children: tree, snapshot: rootStat }];
  while (pending.length > 0) {
    const { relative, children, snapshot } = pending.pop()!;
    const prefix = relative ? relative + "/" : "";
    observeNames(
      relative ? root + "/" + relative : root,
      snapshot,
      children,
      checkDeadline,
    );
    for (const [name, node] of children) {
      checkDeadline();
      const path = prefix + name;
      const stat = lstatSync(root + "/" + path, { bigint: true });
      validateStat(stat, rootStat.dev, seen);
      if ("children" in node) {
        requireObservation(privateDirectory(stat, owner));
        dirs.set(path, stat);
        pending.push({
          relative: path,
          children: node.children,
          snapshot: stat,
        });
      } else {
        const { asset } = node;
        requireObservation(
          stat.isFile() &&
            stat.uid === owner &&
            stat.nlink === 1n &&
            permissionBits(stat) === BigInt("0o" + asset.mode) &&
            stat.size === BigInt(asset.sizeBytes),
        );
        files.push({ asset, snapshot: stat });
      }
    }
  }
  return { dirs, files };
}

function hashFile(
  path: string,
  file: CapturedFile,
  buffer: Buffer,
  checkDeadline: () => number,
): string {
  const { snapshot, asset } = file;
  checkDeadline();
  const descriptor = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(descriptor, { bigint: true });
    requireObservation(sameSnapshot(snapshot, opened));
    const hash = createHash("sha256");
    let position = 0;
    while (position < asset.sizeBytes) {
      checkDeadline();
      const length = Math.min(buffer.length, asset.sizeBytes - position);
      const count = readSync(descriptor, buffer, 0, length, position);
      requireObservation(count > 0 && count <= length);
      hash.update(buffer.subarray(0, count));
      position += count;
    }
    checkDeadline();
    requireObservation(
      sameSnapshot(opened, fstatSync(descriptor, { bigint: true })),
    );
    const digest = "sha256:" + hash.digest("hex");
    requireObservation(digest === asset.digest);
    return digest;
  } finally {
    closeSync(descriptor);
  }
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function statEvidence(path: string, canonicalPath: string, stat: BigIntStats) {
  return {
    path,
    canonicalPath,
    ownerId: Number(stat.uid),
    mode: permissionBits(stat).toString(8).padStart(4, "0"),
    identity: identity(stat),
  };
}

function recheck(
  path: string,
  snapshot: BigIntStats,
  checkDeadline: () => number,
) {
  checkDeadline();
  requireObservation(sameSnapshot(snapshot, lstatSync(path, { bigint: true })));
}

function validateInventoryInput(input: RuntimeInventoryInput) {
  const startedAtMs = checkedTime(input.clock);
  const authority = runtimeReleaseAuthority.safeParse(input.authority);
  requireObservation(authority.success);
  const checkDeadline = deadline(
    input.clock,
    startedAtMs,
    authority.data.limits.maxObservationMs,
  );
  const tree = reviewedTree(authority.data, checkDeadline);
  const custody = validateCustody(input);
  requireObservation(constants.O_NOFOLLOW > 0 && constants.O_NONBLOCK > 0);
  return { startedAtMs, checkDeadline, tree, custody };
}

/**
 * The caller supplies the authenticated catalog separately and holds exclusive custody of
 * the private anchor, the excluded project roots, and their ancestry on a stable local
 * filesystem throughout the read.
 * Path checks and snapshots detect drift within that boundary. They cannot establish custody.
 */
export function readRuntimeInventory(
  input: RuntimeInventoryInput,
):
  | Readonly<
      { kind: "observed" } & Pick<
        Inventory,
        "root" | "directories" | "files" | "span"
      >
    >
  | typeof unavailable {
  try {
    const { startedAtMs, checkDeadline, tree, custody } =
      validateInventoryInput(input);
    const { rootPath, rootIdentity } = input;
    const projects = captureProjectRoots(
      rootPath,
      custody.projectRoots,
      checkDeadline,
    );
    const ancestry = currentAncestry(
      rootPath,
      custody,
      rootIdentity,
      checkDeadline,
    );
    const capture = observeTree(
      rootPath,
      ancestry,
      projects,
      custody.ownerId,
      tree,
      checkDeadline,
    );
    const buffer = Buffer.alloc(chunkBytes);
    capture.files.sort((a, b) => comparePaths(a.asset.path, b.asset.path));
    const files = capture.files.map((file): Inventory["files"][number] => {
      const { path } = file.asset;
      const canonicalPath = rootPath + "/" + path;
      const digest = hashFile(canonicalPath, file, buffer, checkDeadline);
      return {
        ...statEvidence(path, canonicalPath, file.snapshot),
        kind: "regular",
        digest,
        sizeBytes: Number(file.snapshot.size),
        linkCount: Number(file.snapshot.nlink),
      };
    });
    const directories = [...capture.dirs.entries()]
      .sort(([a], [b]) => comparePaths(a, b))
      .map(([path, stat]) => ({
        ...statEvidence(path, rootPath + "/" + path, stat),
        kind: "directory" as const,
      }));
    const root = {
      ...statEvidence(rootPath, rootPath, ancestry.get(rootPath)!),
      kind: "directory" as const,
    };
    for (const { asset, snapshot } of capture.files)
      recheck(rootPath + "/" + asset.path, snapshot, checkDeadline);
    for (const [path, snapshot] of capture.dirs)
      recheck(rootPath + "/" + path, snapshot, checkDeadline);
    for (const [path, snapshot] of ancestry)
      recheck(path, snapshot, checkDeadline);
    for (const [path, snapshot] of projects) {
      recheck(path, snapshot, checkDeadline);
      requireObservation(realpathSync.native(path) === path);
    }
    requireObservation(
      realpathSync.native(custody.anchor.path) === custody.anchor.path &&
        realpathSync.native(rootPath) === rootPath,
    );
    return freeze({
      kind: "observed" as const,
      root,
      directories,
      files,
      span: { startedAtMs, observedAtMs: checkDeadline() },
    });
  } catch {
    return unavailable;
  }
}
