import { createHash } from "node:crypto";
import { requireGit, safeInventory, type File, type Mode } from "./files.js";
import { oid, records, text } from "./repository.js";

export type ObjectReader = {
  operate(
    args: readonly string[],
    options?: { input?: Buffer },
  ): { bytes: Buffer };
};

type Entry = Readonly<{ mode: Mode; id: string }>;

function mode(value: string) {
  requireGit(
    value === "100644" || value === "100755",
    "Symlink, submodule or unsupported Git file mode",
  );
  return value;
}

export function treeEntries(git: ObjectReader, tree: string) {
  return inventory(git, tree);
}

// Role guidance skips links but still checks their paths for collisions.
export function roleInventory(git: ObjectReader, tree: string) {
  const omitted: string[] = [];
  const files = inventory(git, tree, omitted);
  safeInventory([...files.keys(), ...omitted]);
  return { files, omitted };
}

function inventory(git: ObjectReader, tree: string, omitted?: string[]) {
  const result = git.operate(["ls-tree", "-r", "-z", oid(tree)]);
  const entries = new Map<string, Entry>();
  for (const row of records(result.bytes)) {
    const link =
      omitted &&
      /^(?:120000 blob|160000 commit) [0-9a-f]{40}\t(.+)$/su.exec(row);
    if (omitted && link?.[1]) {
      omitted.push(link[1]);
      continue;
    }
    const match = /^(\d+) blob ([0-9a-f]{40})\t(.*)$/su.exec(row);
    requireGit(
      match?.[1] && match[2] && match[3],
      "Unsupported Git tree entry",
    );
    requireGit(!entries.has(match[3]), "Duplicate Git tree path");
    entries.set(match[3], { mode: mode(match[1]), id: oid(match[2]) });
  }
  safeInventory(entries.keys());
  return entries;
}

/** Resolve and verify the exact tree type in one read before accessing its files. */
export function treeOf(git: ObjectReader, commit: string) {
  const result = git.operate(
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    { input: Buffer.from(`${oid(commit)}^{tree}\n`) },
  );
  const tree = /^([0-9a-f]{40}) tree\n$/u.exec(text(result.bytes))?.[1];
  requireGit(tree, "Commit must resolve to an exact tree");
  return tree;
}

export function readBlobs(
  git: ObjectReader,
  entries: ReadonlyMap<string, Entry>,
) {
  const hashes = [...new Set([...entries.values()].map(({ id }) => id))];
  const blobs = new Map<string, Buffer>();
  if (hashes.length) {
    const { bytes } = git.operate(["cat-file", "--batch"], {
      input: Buffer.from(hashes.join("\n") + "\n"),
    });
    let cursor = 0;
    for (const hash of hashes) {
      const newline = bytes.indexOf(10, cursor);
      const header = /^([a-f0-9]{40}) blob (\d+)$/u.exec(
        text(bytes.subarray(cursor, newline)),
      );
      const size = Number(header?.[2]);
      const end = newline + 1 + size;
      requireGit(
        newline >= cursor &&
          header?.[1] === hash &&
          Number.isSafeInteger(size) &&
          end < bytes.length &&
          bytes[end] === 10,
        "Invalid Git blob inventory",
      );
      const blob = bytes.subarray(newline + 1, end);
      requireGit(
        blobId(blob) === hash,
        "Git blob content failed its object identity",
      );
      blobs.set(hash, blob);
      cursor = end + 1;
    }
    requireGit(cursor === bytes.length, "Unexpected Git batch output");
  }
  const files = new Map<string, File>();
  for (const [path, entry] of entries)
    files.set(path, { mode: entry.mode, bytes: blobs.get(entry.id)! });
  return files;
}

function blobId(bytes: Buffer) {
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

/** Read only the chosen regular blob after checking the caller's byte limit. */
export function boundedBlob(git: ObjectReader, entry: Entry, limit: number) {
  const hash = oid(entry.id);
  const size = Number(text(git.operate(["cat-file", "-s", hash]).bytes));
  requireGit(
    Number.isSafeInteger(size) && size >= 0 && size <= limit,
    "Role guidance exceeds its byte limit",
  );
  const { bytes } = git.operate(["cat-file", "blob", hash]);
  requireGit(
    bytes.length === size && blobId(bytes) === hash,
    "Git blob content failed its object identity",
  );
  return bytes;
}
