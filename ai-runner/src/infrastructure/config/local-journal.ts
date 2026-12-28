import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  directory,
  identity,
  readRegular,
  requireGit,
  stat,
} from "../git/files.js";
import { hash } from "./repository.js";

function flushDirectory(path: string) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function createTaskDirectory(path: string) {
  mkdirSync(path, { mode: 0o700 });
  flushDirectory(dirname(path));
}

export function privateDirectory(path: string, create = false) {
  if (create && !stat(path)) {
    try {
      mkdirSync(path, { mode: 0o700 });
      flushDirectory(dirname(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const entry = directory(path);
  requireGit(
    entry.uid === process.getuid?.() && (entry.mode & 0o077) === 0,
    "Local state requires an owner-only directory.",
  );
  return path;
}

function privateFile(path: string) {
  const entry = stat(path);
  requireGit(
    entry?.isFile() &&
      entry.nlink === 1 &&
      entry.uid === process.getuid?.() &&
      (entry.mode & 0o077) === 0,
    "Unsafe private state file.",
  );
}

// A short SQLite exclusive transaction gives the guard process lifetime, even
// after an abrupt exit. No task or tracked delivery data lives in this database.
export function guard(root: string, timeout = 0) {
  privateDirectory(root);
  const path = join(root, "writer.sqlite");
  try {
    writeFileSync(path, "", { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  privateFile(path);
  const binding = JSON.stringify([identity(root), identity(path)]);
  const db = new DatabaseSync(path, { timeout });
  function verify() {
    privateDirectory(root);
    privateFile(path);
    requireGit(
      db.isTransaction &&
        binding === JSON.stringify([identity(root), identity(path)]),
      "Local writer lost custody.",
    );
  }
  try {
    db.exec("BEGIN EXCLUSIVE");
    verify();
    return {
      verify,
      [Symbol.dispose]() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function privateJson(path: string): unknown {
  privateFile(path);
  return JSON.parse(readRegular(path).bytes.toString("utf8"));
}

export function reserveFile(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value), {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  flushDirectory(dirname(path));
}

export function loadSnapshot(root: string) {
  privateDirectory(root);
  const { state, digest } = privateJson(join(root, "journal.json")) as {
    state: { version: number };
    digest: string;
  };
  requireGit(
    hash(JSON.stringify(state)) === digest &&
      Number.isSafeInteger(state.version) &&
      state.version > 0,
    "Invalid local journal.",
  );
  return state;
}

export function saveSnapshot<T extends { version: number }>(
  root: string,
  state: T,
) {
  privateDirectory(root);
  const path = join(root, "journal.json");
  const current = stat(path) ? loadSnapshot(root).version : 0;
  requireGit(state.version === current + 1, "Stale local task journal.");
  const temp = join(root, randomUUID());
  reserveFile(temp, { state, digest: hash(JSON.stringify(state)) });
  renameSync(temp, path);
  flushDirectory(root);
}
