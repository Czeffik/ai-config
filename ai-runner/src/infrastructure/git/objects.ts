import { createHash } from "node:crypto";
import {
  requireGit,
  safeInventory,
  type File,
  type Mode,
  type WorktreeLink,
} from "./files.js";
import { oid, records, text } from "./repository.js";

export type ObjectReader = {
  operate(
    args: readonly string[],
    options?: { input?: Buffer },
  ): { bytes: Buffer };
};

type Entry<M = Mode> = Readonly<{ mode: M; id: string }>;
type LinkEntry = Entry<WorktreeLink["mode"]>;

export function treeEntries(git: ObjectReader, tree: string) {
  const result = git.operate(["ls-tree", "-r", "-z", oid(tree)]);
  const files = new Map<string, Entry>();
  const links = new Map<string, LinkEntry>();
  for (const row of records(result.bytes)) {
    const match = /^(\d+) (blob|commit) ([0-9a-f]{40})\t(.+)$/su.exec(row);
    requireGit(
      match?.[1] && match[2] && match[3] && match[4],
      "Unsupported Git tree entry",
    );
    const [, mode, kind, id, path] = match;
    requireGit(!files.has(path) && !links.has(path), "Duplicate Git tree path");
    if (
      (mode === "120000" && kind === "blob") ||
      (mode === "160000" && kind === "commit")
    ) {
      links.set(path, { mode, id });
    } else {
      requireGit(
        kind === "blob" && (mode === "100644" || mode === "100755"),
        "Unsupported Git file mode",
      );
      files.set(path, { mode, id });
    }
  }
  safeInventory([...files.keys(), ...links.keys()]);
  return { files, links };
}

export function roleInventory(git: ObjectReader, tree: string) {
  const { files, links } = treeEntries(git, tree);
  return { files, omitted: [...links.keys()] };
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
  const blobs = blobBytes(
    git,
    [...entries.values()].map(({ id }) => id),
  );
  const files = new Map<string, File>();
  for (const [path, entry] of entries)
    files.set(path, { mode: entry.mode, bytes: blobs.get(entry.id)! });
  return files;
}

export function readWorktreeLinks(
  git: ObjectReader,
  entries: ReadonlyMap<string, LinkEntry>,
) {
  // A gitlink identifies a commit in a different repository. Read only the
  // symlink blobs, which belong to this tree.
  const blobs = blobBytes(
    git,
    [...entries.values()].flatMap(({ mode, id }) =>
      mode === "120000" ? [id] : [],
    ),
  );
  const links = new Map<string, WorktreeLink>();
  for (const [path, { mode, id }] of entries)
    links.set(
      path,
      mode === "120000" ? { mode, bytes: blobs.get(id)! } : { mode },
    );
  return links;
}

function blobBytes(git: ObjectReader, ids: readonly string[]) {
  const hashes = [...new Set(ids)];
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
  return blobs;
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
