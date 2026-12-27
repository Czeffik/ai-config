import { createHash } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  type BigIntStats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { same } from "../../domain/coordination/identity.js";
import { requireGit, safePath } from "./files.js";

function fileIdentity(stat: BigIntStats) {
  return {
    device: stat.dev.toString(),
    inode: stat.ino.toString(),
    born: stat.birthtimeNs.toString(),
    mode: stat.mode.toString(),
  };
}

type Identity = ReturnType<typeof fileIdentity>;
type Entry = Readonly<{
  path: string;
  identity: Identity;
  digest: string | null;
}>;

type Parent = Readonly<{ directory: string; identity: Identity }>;
export type PrivateView = Readonly<{
  directory: string;
  parent: Parent;
  identity: Identity;
}>;
export type PrivateViewSeal = PrivateView &
  Readonly<{ entries: readonly Entry[] }>;

function uid() {
  return BigInt(process.getuid?.() ?? -1);
}

export function privateViewParent(directory: string): Parent {
  const stat = lstatSync(directory, { bigint: true });
  requireGit(
    stat.isDirectory() &&
      stat.uid === uid() &&
      (stat.mode & 0o7777n) === 0o700n &&
      realpathSync(directory) === directory,
    "Private view directory ownership is unverified",
  );
  return { directory, identity: fileIdentity(stat) };
}

export function privateView(directory: string, parent: Parent): PrivateView {
  requireGit(
    dirname(directory) === parent.directory &&
      same(privateViewParent(parent.directory), parent),
    "Private view parent changed",
  );
  return { ...privateViewParent(directory), parent };
}

export function emptyPrivateView(
  view: PrivateView,
  root: string,
  prefix: string,
) {
  requireGit(
    view.parent.directory === root &&
      basename(view.directory).startsWith(`${prefix}-`) &&
      same(privateView(view.directory, view.parent), view) &&
      readdirSync(view.directory).length === 0,
    "Managed private view is not an empty owned copy",
  );
  return view.directory;
}

function entryAt(root: string, path: string): Entry | null {
  const absolute = join(root, path);
  const stat = lstatSync(absolute, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  requireGit(stat.uid === uid(), "Private view entry has a foreign owner");
  const identity = fileIdentity(stat);
  if (stat.isDirectory()) {
    requireGit(
      realpathSync(absolute) === absolute,
      "Private view directory moved",
    );
    return { path, identity, digest: null };
  }
  requireGit(
    stat.isFile() && stat.nlink === 1n,
    "Private view contains a linked or special file",
  );
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd, { bigint: true });
    requireGit(
      opened.isFile() &&
        opened.nlink === 1n &&
        opened.uid === uid() &&
        same(fileIdentity(opened), identity),
      "Private view file changed",
    );
    const digest = createHash("sha256").update(readFileSync(fd)).digest("hex");
    const after = fstatSync(fd, { bigint: true });
    requireGit(
      opened.ctimeNs === after.ctimeNs && opened.mtimeNs === after.mtimeNs,
      "Private view file changed during observation",
    );
    return { path, identity, digest };
  } finally {
    closeSync(fd);
  }
}

export function sealPrivateView(view: PrivateView): PrivateViewSeal {
  requireGit(
    same(privateView(view.directory, view.parent), view),
    "Private view changed",
  );
  const entries: Entry[] = [];
  function visit(base: string) {
    for (const name of readdirSync(join(view.directory, base)).sort()) {
      const path = base ? `${base}/${name}` : name;
      requireGit(safePath(path), "Unsupported private view entry");
      const entry = entryAt(view.directory, path);
      requireGit(entry, "Private view entry disappeared");
      entries.push(entry);
      if (entry.digest === null) visit(path);
    }
  }
  visit("");
  requireGit(
    same(privateView(view.directory, view.parent), view),
    "Private view moved during observation",
  );
  return { ...view, entries };
}

function currentEntries(seal: PrivateViewSeal, interrupted: boolean) {
  const { entries, ...view } = seal;
  requireGit(
    same(privateViewParent(view.parent.directory), view.parent),
    "Private view parent changed",
  );
  if (!lstatSync(view.directory, { throwIfNoEntry: false })) {
    requireGit(interrupted, "Private view disappeared before removal");
    return null;
  }
  const current = sealPrivateView(view);
  const expected = new Map(entries.map((entry) => [entry.path, entry]));
  requireGit(
    (interrupted || current.entries.length === entries.length) &&
      current.entries.every((entry) => same(entry, expected.get(entry.path))),
    "Private view contains foreign or missing entries",
  );
  return current.entries;
}

export function verifiedPrivateView(
  seal: PrivateViewSeal,
  interrupted: boolean,
) {
  try {
    currentEntries(seal, interrupted);
    return true;
  } catch {
    return false;
  }
}

export function removeSealedView(seal: PrivateViewSeal, interrupted: boolean) {
  const { entries: _sealed, ...view } = seal;
  try {
    const entries = currentEntries(seal, interrupted);
    if (!entries) return true;
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));
    for (const entry of [...entries].reverse()) {
      const absolute = join(view.directory, entry.path);
      for (
        let parent = dirname(entry.path);
        parent !== ".";
        parent = dirname(parent)
      )
        requireGit(
          same(entryAt(view.directory, parent), byPath.get(parent)),
          "Private view entry has a replaced parent",
        );
      requireGit(
        same(privateView(view.directory, view.parent), view) &&
          realpathSync(dirname(absolute)) === dirname(absolute) &&
          same(entryAt(view.directory, entry.path), entry),
        "Private view changed during removal",
      );
      if (entry.digest === null) rmdirSync(absolute);
      else unlinkSync(absolute);
    }
    requireGit(
      same(privateView(view.directory, view.parent), view),
      "Private view changed during removal",
    );
    rmdirSync(view.directory);
    return true;
  } catch {
    return false;
  }
}
