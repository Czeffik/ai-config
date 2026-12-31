import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";

export type Mode = "100644" | "100755";
export type File = Readonly<{ mode: Mode; bytes: Buffer }>;
export type WorktreeLink =
  Readonly<{ mode: "120000"; bytes: Buffer }> | Readonly<{ mode: "160000" }>;

export function requireGit(
  condition: unknown,
  reason: string,
): asserts condition {
  if (!condition) throw new Error(reason);
}

export function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

export function directory(path: string) {
  const file = stat(path);
  requireGit(
    file &&
      isAbsolute(path) &&
      file.isDirectory() &&
      realpathSync(path) === path,
    "Git directory identity is unverified",
  );
  return file;
}

export function identity(path: string) {
  const file = stat(path);
  requireGit(file && !file.isSymbolicLink(), "Git path identity is unverified");
  return { dev: file.dev, ino: file.ino, birthtime: file.birthtimeMs };
}

export function inside(path: string, root: string) {
  const tail = relative(root, path);
  return (
    isAbsolute(path) &&
    resolve(path) === path &&
    tail !== "" &&
    tail !== ".." &&
    !tail.startsWith(`..${sep}`) &&
    !isAbsolute(tail)
  );
}

function safePath(path: string) {
  return (
    path.length > 0 &&
    !/[\\\p{Cc}]/u.test(path) &&
    path === path.normalize("NFC") &&
    path.split("/").every((part) => {
      const folded = part.toLowerCase();
      return (
        part.length > 0 &&
        !/[. ]$/u.test(part) &&
        folded !== ".git" &&
        folded !== "git~1" &&
        !/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/u.test(part)
      );
    })
  );
}

export function validateScope(scope: readonly string[]) {
  requireGit(
    scope.length > 0 &&
      scope.every(
        (entry) =>
          !/[*?[\]]/u.test(entry) &&
          safePath(entry.endsWith("/") ? entry.slice(0, -1) : entry),
      ),
    "Git scope requires exact paths or directory prefixes ending in slash",
  );
}

export function safeInventory(
  paths: Iterable<string>,
  withDirectories = false,
) {
  paths = new Set(paths);
  if (!withDirectories) {
    const directories = parents(paths);
    requireGit(
      [...paths].every((path) => !directories.has(path)),
      "Git tree paths collide between a file and directory",
    );
  }
  const spellings = new Map<string, string>();
  for (const path of paths) {
    requireGit(safePath(path), "Unsupported repository path");
    let prefix = "";
    for (const part of path.split("/")) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const key = prefix.toLowerCase();
      requireGit(
        !spellings.has(key) || spellings.get(key) === prefix,
        "Repository paths collide on a case-insensitive filesystem",
      );
      spellings.set(key, prefix);
    }
  }
}

export function requireUnlinkedScope(
  scope: readonly string[],
  omitted: readonly string[],
) {
  const paths = new Set(omitted);
  requireGit(
    !scope.some((path) => paths.has(path)),
    "Symlink, submodule or overlapping path requested as an editable file.",
  );
  safeInventory([...scope, ...omitted]);
}

export function readRegular(
  path: string,
  linkedFile = false,
  size?: number,
): File {
  const expected = stat(path);
  requireGit(
    expected && expected.isFile() && expected.nlink === 1,
    "Unsupported linked or special file",
  );
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const file = fstatSync(fd);
    requireGit(
      file.isFile() &&
        file.nlink === 1 &&
        (size === undefined || file.size === size) &&
        file.ino === expected.ino &&
        file.dev === expected.dev,
      "File identity changed",
    );
    const permissions = file.mode & 0o7777;
    requireGit(
      !linkedFile || permissions === 0o644 || permissions === 0o755,
      "Owned worktree has unsupported file permissions",
    );
    return {
      mode: file.mode & 0o100 ? "100755" : "100644",
      bytes: readFileSync(fd),
    };
  } finally {
    closeSync(fd);
  }
}

export function parents(paths: Iterable<string>) {
  const result = new Set<string>();
  for (const path of paths) {
    let parent = dirname(path);
    while (parent !== ".") {
      result.add(parent);
      parent = dirname(parent);
    }
  }
  return result;
}

function requireWorktreeLink(path: string, link: WorktreeLink) {
  const entry = stat(path);
  if (link.mode === "120000") {
    requireGit(
      entry?.isSymbolicLink() &&
        entry.nlink === 1 &&
        readlinkSync(path, { encoding: "buffer" }).equals(link.bytes),
      "Tracked symlink type or target changed in the project worktree.",
    );
  } else {
    requireGit(
      entry?.isDirectory() &&
        realpathSync(path) === path &&
        readdirSync(path).length === 0,
      "Tracked gitlink must be an empty plain directory in the project worktree.",
    );
  }
}

type ExpectedInventory = {
  files: ReadonlyMap<string, File>;
  directories: ReadonlySet<string>;
  links: ReadonlyMap<string, WorktreeLink>;
};

export function scan(
  root: string,
  linked = false,
  limits?: { bytes: number; entries: number },
  expected?: ExpectedInventory,
) {
  let remaining = limits?.bytes ?? Infinity;
  directory(root);
  const files = new Map<string, File>();
  const directories = new Set<string>();
  const verifiedLinks = new Set<string>();
  function visit(base: string) {
    for (const name of readdirSync(join(root, base))) {
      requireGit(
        !limits || files.size + directories.size < limits.entries,
        "Excess worktree entries",
      );
      if (linked && base === "" && name === ".git") continue;
      const path = base ? `${base}/${name}` : name;
      requireGit(safePath(path), "Unsupported worktree path");
      const absolute = join(root, path);
      const link = expected?.links.get(path);
      if (link) {
        requireWorktreeLink(absolute, link);
        verifiedLinks.add(path);
        continue;
      }
      const entry = stat(absolute);
      if (entry?.isDirectory()) {
        requireGit(
          !expected || expected.directories.has(path),
          "Unexpected worktree directory",
        );
        directory(absolute);
        directories.add(path);
        visit(path);
      } else {
        requireGit(
          entry && entry.size <= remaining,
          "Worktree exceeds its byte limit",
        );
        // Check the Git path and length before loading any worktree bytes,
        // including files ignored by Git status.
        requireGit(
          !expected || expected.files.get(path)?.bytes.length === entry.size,
          "Unexpected worktree file or size",
        );
        remaining -= entry.size;
        files.set(path, readRegular(absolute, linked || !!limits, entry.size));
      }
    }
  }
  visit("");
  requireGit(
    verifiedLinks.size === (expected?.links.size ?? 0),
    "Worktree is missing a tracked symlink or gitlink.",
  );
  safeInventory([...files.keys(), ...directories, ...verifiedLinks], true);
  return { files, directories };
}

export function sameFile(a?: File, b?: File) {
  return a === undefined || b === undefined
    ? a === b
    : a.mode === b.mode && a.bytes.equals(b.bytes);
}

export function changed(
  before: ReadonlyMap<string, File>,
  after: ReadonlyMap<string, File>,
) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => !sameFile(before.get(path), after.get(path)))
    .sort();
}

export function requireFiles(
  root: string,
  expected: ReadonlyMap<string, File>,
  linked: boolean,
  links: ReadonlyMap<string, WorktreeLink> = new Map(),
) {
  const inventory = scan(root, linked, undefined, {
    files: expected,
    directories: parents([...expected.keys(), ...links.keys()]),
    links,
  });
  requireGit(
    changed(expected, inventory.files).length === 0,
    "Worktree contains missing, modified, untracked or ignored content",
  );
}

export function applyFiles(
  root: string,
  before: ReadonlyMap<string, File>,
  after: ReadonlyMap<string, File>,
) {
  safeInventory(after.keys());
  const paths = changed(before, after);
  const oldParents = parents(before.keys());
  const newParents = parents(after.keys());
  for (const path of paths) {
    if (!before.has(path)) continue;
    const target = join(root, path);
    directory(dirname(target));
    requireGit(
      sameFile(readRegular(target), before.get(path)),
      "File baseline changed",
    );
    if (!after.has(path)) unlinkSync(target);
  }
  for (const dir of [...oldParents].sort((a, b) => b.length - a.length))
    if (!newParents.has(dir)) rmdirSync(join(root, dir));
  for (const dir of [...newParents].sort((a, b) => a.length - b.length)) {
    const target = join(root, dir);
    if (!stat(target)) mkdirSync(target, { mode: 0o700 });
    directory(target);
  }
  for (const path of paths) {
    const file = after.get(path);
    if (!file) continue;
    const target = join(root, path);
    directory(dirname(target));
    const previous = before.get(path);
    requireGit(
      previous ? sameFile(readRegular(target), previous) : !stat(target),
      "File baseline changed",
    );
    const scratch = join(dirname(target), `.ai-runner-${randomUUID()}`);
    writeFileSync(scratch, file.bytes, { flag: "wx", mode: 0o600 });
    chmodSync(scratch, file.mode === "100755" ? 0o755 : 0o644);
    renameSync(scratch, target);
  }
}
