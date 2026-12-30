import { createHash } from "node:crypto";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  applyFiles,
  requireGit,
  safeInventory,
  stat,
  type File,
  type Mode,
} from "./files.js";
import { GitSession, oid, records, text, type Link } from "./repository.js";
import type { CommitSignature, PreparedCommit } from "./types.js";
import type { RefUpdate } from "../../domain/coordination/effects.js";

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

// Project roles read regular Git blobs only. Registered deliveries still reject
// any inventory that contains a link, regardless of the role's scope.
export function roleInventory(
  git: ObjectReader,
  tree: string,
  scopedGuides = false,
) {
  const omitted: string[] = [];
  const files = inventory(git, tree, omitted, scopedGuides);
  safeInventory([...files.keys(), ...omitted]);
  return { files, omitted };
}

function inventory(
  git: ObjectReader,
  tree: string,
  omitted?: string[],
  scopedGuides = false,
) {
  const result = git.operate(["ls-tree", "-r", "-z", oid(tree)]);
  const entries = new Map<string, Entry>();
  for (const row of records(result.bytes)) {
    const link =
      omitted &&
      /^(?:120000 blob|160000 commit) [0-9a-f]{40}\t(.+)$/su.exec(row);
    if (omitted && link?.[1]) {
      requireGit(
        scopedGuides || !/(?:^|\/)AGENTS\.md$/iu.test(link[1]),
        "Linked project guidance requires a regular file.",
      );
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

export function attrs(git: GitSession, tree: string, paths: Iterable<string>) {
  const result = git.operate(
    ["check-attr", `--source=${oid(tree)}`, "--all", "-z", "--stdin"],
    {
      input: Buffer.from([...paths].map((path) => `${path}\0`).join("")),
    },
  );
  const resultFields = records(result.bytes);
  requireGit(
    resultFields.length % 3 === 0,
    "Invalid Git attribute observation",
  );
  for (let index = 1; index < resultFields.length; index += 3) {
    const name = resultFields[index]!;
    const value = resultFields[index + 1];
    requireGit(
      ![
        "filter",
        "working-tree-encoding",
        "ident",
        "text",
        "crlf",
        "eol",
      ].includes(name) ||
        value === "unset" ||
        value === "unspecified",
      "Git attributes require checkout transformations; manual Git required",
    );
  }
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

export function filesAtCommit(git: GitSession, commit: string, index?: Link) {
  const tree = treeOf(git, commit);
  return { tree, files: readTree(git, tree, index) };
}

export function filesAt(git: GitSession, tree: string, index?: Link) {
  const object = git.operate(["cat-file", "-t", oid(tree)]);
  requireGit(
    text(object.bytes) === "tree\n",
    "Candidate must identify an exact tree",
  );
  return readTree(git, tree, index);
}

function readTree(git: GitSession, tree: string, index?: Link) {
  // Share this one validated inventory only within the current observation.
  const entries = treeEntries(git, tree);
  if (index) requireMatchingIndex(git, index, entries);
  attrs(git, tree, entries.keys());
  return readBlobs(git, entries);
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
        objectId("blob", blob) === hash,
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

export function stage(git: GitSession, link: Link, tree: string) {
  git.operate(["read-tree", "--reset", oid(tree)], { context: link });
  exactIndex(git, link, tree);
}

export function indexMatches(git: GitSession, link: Link, tree: string) {
  return matchesEntries(git, link, treeEntries(git, tree));
}

function matchesEntries(
  git: GitSession,
  link: Link,
  expected: ReadonlyMap<string, Entry>,
) {
  // -v marks skipped and assume-unchanged entries in the same staged record.
  const result = git.operate(["ls-files", "--stage", "-v", "-z"], {
    context: link,
  });
  const rows = records(result.bytes);
  if (rows.length !== expected.size) return false;
  const remaining = new Map(expected);
  for (const row of rows) {
    const match = /^H (\d+) ([0-9a-f]{40}) 0\t(.*)$/su.exec(row);
    const path = match?.[3];
    if (!path) return false;
    const entry = remaining.get(path);
    if (!entry || entry.mode !== match[1] || entry.id !== match[2])
      return false;
    remaining.delete(path);
  }
  return remaining.size === 0;
}

export function exactIndex(git: GitSession, link: Link, tree: string) {
  requireMatchingIndex(git, link, treeEntries(git, tree));
}

function requireMatchingIndex(
  git: GitSession,
  link: Link,
  entries: ReadonlyMap<string, Entry>,
) {
  requireGit(
    matchesEntries(git, link, entries),
    "Git index differs from the expected tree",
  );
}

function objectId(type: "blob" | "commit", bytes: Buffer) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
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
    bytes.length === size && objectId("blob", bytes) === hash,
    "Git blob content failed its object identity",
  );
  return bytes;
}

export function writeTree(
  git: GitSession,
  scratchRoot: string,
  files: ReadonlyMap<string, File>,
  baseTree: string,
) {
  safeInventory(files.keys());
  const rows: string[] = [];
  const existingBlobs = new Set(
    [...treeEntries(git, baseTree).values()].map(({ id }) => id),
  );
  for (const [path, file] of files) {
    const hash = objectId("blob", file.bytes);
    if (!existingBlobs.has(hash)) {
      const written = git.operate(
        ["hash-object", "-w", "--stdin", "--no-filters"],
        { input: file.bytes },
      );
      requireGit(
        oid(text(written.bytes).trimEnd()) === hash,
        "Git wrote a different blob",
      );
      existingBlobs.add(hash);
    }
    rows.push(`${file.mode} ${hash}\t${path}\0`);
  }
  const scratch = mkdtempSync(join(scratchRoot, "index-"));
  const index = join(scratch, "index");
  try {
    git.operate(["read-tree", "--empty"], { index });
    git.operate(["update-index", "-z", "--index-info"], {
      index,
      input: Buffer.from(rows.join("")),
    });
    const tree = oid(
      text(git.operate(["write-tree"], { index }).bytes).trimEnd(),
    );
    attrs(git, tree, files.keys());
    return tree;
  } finally {
    if (stat(index)) unlinkSync(index);
    if (!stat(join(scratch, "index.lock"))) rmdirSync(scratch);
  }
}

export function checkAdditions(
  git: GitSession,
  link: Link,
  scratchRoot: string,
  files: ReadonlyMap<string, File>,
  additions: readonly string[],
) {
  if (additions.length === 0) return;
  const input = Buffer.from(additions.map((path) => `${path}\0`).join(""));
  function ignoreCheck(workTree: string) {
    const result = git.operate(
      ["check-ignore", "--no-index", "-z", "--stdin"],
      {
        context: { gitDir: link.gitDir, workTree },
        input,
        statuses: [0, 1],
      },
    );
    requireGit(
      result.status === 1 && result.bytes.length === 0,
      "Candidate adds an ignored path",
    );
  }
  ignoreCheck(link.workTree);
  const scratch = mkdtempSync(join(scratchRoot, "ignore-"));
  // Ignore rules depend only on .gitignore files, not on the other file contents.
  const rules = new Map(
    [...files].filter(
      ([path]) => path === ".gitignore" || path.endsWith("/.gitignore"),
    ),
  );
  applyFiles(scratch, new Map(), rules);
  try {
    ignoreCheck(scratch);
  } finally {
    applyFiles(scratch, rules, new Map());
    rmdirSync(scratch);
  }
}

function commitBytes(
  tree: string,
  parents: readonly string[],
  signature: CommitSignature,
) {
  const { name, email, timestamp, message } = signature;
  requireGit(
    name.length > 0 &&
      !/[<>\p{Cc}]/u.test(name) &&
      /^[^\s<>\p{Cc}]+@[^\s<>\p{Cc}]+$/u.test(email) &&
      Number.isSafeInteger(timestamp) &&
      timestamp >= 0 &&
      message.trim() &&
      !message.includes("\0"),
    "Invalid Git commit identity or message",
  );
  const author = `${name} <${email}> ${timestamp} +0000`;
  return Buffer.from(
    `tree ${oid(tree)}\n${parents.map((parent) => `parent ${oid(parent)}\n`).join("")}author ${author}\ncommitter ${author}\n\n${message.endsWith("\n") ? message : `${message}\n`}`,
  );
}

export function commitId(
  git: GitSession,
  tree: string,
  parents: readonly string[],
  signature: CommitSignature,
  write = false,
) {
  const result = git.operate(
    ["hash-object", ...(write ? ["-w"] : []), "-t", "commit", "--stdin"],
    {
      input: commitBytes(tree, parents, signature),
    },
  );
  return oid(text(result.bytes).trimEnd());
}

export function inspectCommit(git: GitSession, commit: string) {
  const result = git.operate(["cat-file", "commit", oid(commit)]);
  requireGit(
    objectId("commit", result.bytes) === commit,
    "Git commit content failed its object identity",
  );
  const unparsed = text(result.bytes);
  const headers = unparsed.slice(0, unparsed.indexOf("\n\n")).split("\n");
  const header = headers[0];
  requireGit(header && header.startsWith("tree "), "Invalid Git commit object");
  return {
    tree: oid(header.slice(5)),
    parents: headers
      .filter((row) => row.startsWith("parent "))
      .map((row) => oid(row.slice(7))),
  };
}

export function writeCommit(
  git: GitSession,
  prepared: PreparedCommit<RefUpdate>,
) {
  const { tree, parents, commit } = prepared.update;
  requireGit(
    commitId(git, tree, parents, prepared.signature) === commit,
    "Commit plan differs from its intent",
  );
  requireGit(
    commitId(git, tree, parents, prepared.signature, true) === commit,
    "Exact Git commit object could not be written",
  );
}
