import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { z } from "zod";
import { freeze } from "../../domain/contract-values.js";
import {
  evidenceQuestion,
  projectTaskVersion,
  type ProjectTask,
} from "../../domain/project-task.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { hash, isInside } from "./repository.js";

function privateDirectory(path: string, create: boolean, missing = false) {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && missing)
    throw new CliError(
      "stale-state",
      "The selected private store appeared after confirmation.",
    );
  if (!existing) {
    if (!create) return false;
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (missing)
        throw new CliError(
          "stale-state",
          "The selected private store appeared during creation.",
        );
    }
  }
  const info = lstatSync(path);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid!() ||
    (info.mode & 0o077) !== 0 ||
    realpathSync(path) !== path
  )
    throw new CliError(
      "store",
      "Use a private, owner-only task home without links.",
    );
  return true;
}

export function canonicalProjectHome(root: string) {
  try {
    return join(realpathSync(dirname(root)), basename(root));
  } catch {
    throw new CliError(
      "store",
      "Use a private task home with an existing parent directory.",
    );
  }
}

export function projectDirectory(
  root: string,
  create: boolean,
  repo?: string,
  absent?: Readonly<{ home: boolean; store: boolean }>,
) {
  const home = canonicalProjectHome(root);
  if (repo && (isInside(home, repo) || isInside(repo, home)))
    throw new CliError(
      "store",
      "Keep the task home separate from the target repository.",
    );
  const directory = join(home, "project-tasks");
  if (
    !privateDirectory(home, create, absent?.home) ||
    !privateDirectory(directory, create, absent?.store)
  )
    return null;
  return directory;
}
export function createTaskDirectory(root: string) {
  const id = randomBytes(6).toString("hex");
  mkdirSync(join(root, id), { mode: 0o700 });
  return id;
}
export function listTasks(root: string) {
  return readdirSync(root)
    .filter((id) => /^[a-f0-9]{12}$/.test(id))
    .map((id) => {
      const directory = join(root, id);
      try {
        const { phase, created, repo, head, pending, stop } =
          loadTask(directory);
        return { id, created, repo, phase, head, pending, stop };
      } catch {
        return { id, phase: "unavailable", created: 0 };
      }
    })
    .sort((a, b) => b.created - a.created);
}
function openDatabase(directory: string, file: string, readOnly: boolean) {
  if (!privateDirectory(directory, false))
    throw new CliError("not-found", "Task not found.");
  const path = join(directory, file);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (
    entry &&
    (!entry.isFile() || entry.uid !== process.getuid!() || entry.nlink !== 1)
  )
    throw new CliError("store", "Invalid private database.");
  return new DatabaseSync(path, { readOnly, allowExtension: false });
}
export function loadTask(directory: string): ProjectTask {
  using db = openDatabase(directory, "task.sqlite", true);
  const row = db
    .prepare("SELECT payload, digest FROM snapshot WHERE id=1")
    .get();
  if (
    !row ||
    typeof row.payload !== "string" ||
    hash(row.payload) !== row.digest
  )
    throw new CliError("store", "Task snapshot is damaged.");
  return decodeTaskSnapshot(row.payload, basename(directory));
}

const snapshotFormat = z.looseObject({
  version: z.literal(projectTaskVersion),
  id: z.string(),
  launcher: z.strictObject({
    revision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
    path: z.literal("config/models.json"),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  }),
  queue: z.never().optional(),
  evidenceRequests: z.array(evidenceQuestion).optional(),
});

function decodeTaskSnapshot(payload: string, id: string): ProjectTask {
  const snapshot: unknown = JSON.parse(payload);
  const format = snapshotFormat.safeParse(snapshot);
  if (!format.success)
    throw new CliError(
      "store",
      "Unsupported task snapshot format. Use the launcher that created it.",
    );
  if (format.data.id !== id)
    throw new CliError("store", "Unknown task identity.");
  // Keep the stored field order used by reference calculations.
  return freeze(snapshot as ProjectTask);
}

// A separate SQLite writer lock survives awaits without hiding committed snapshots from status.
// Process exit releases the lock, never an unsettled reservation in the task database.
function writerLock(directory: string, filename: string) {
  const lock = openDatabase(directory, filename, false);
  try {
    lock.exec("BEGIN IMMEDIATE");
  } catch {
    lock.close();
    throw new CliError(
      "conflict",
      "Another foreground process owns this task.",
    );
  }
  return lock;
}

export function projectAdmission(root: string) {
  return writerLock(root, "admission.sqlite");
}

export function taskWriter(directory: string, create: boolean) {
  // Reject unsupported records before opening a writer or its lock file.
  if (!create) loadTask(directory);
  const lock = writerLock(directory, "writer.sqlite");
  try {
    const checkpoint = create ? null : loadTask(directory);
    const db = openDatabase(directory, "task.sqlite", false);
    try {
      if (create)
        db.exec(
          "CREATE TABLE snapshot (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL, digest TEXT NOT NULL) STRICT",
        );
      const replace = db.prepare(
        "INSERT OR REPLACE INTO snapshot VALUES (1,?,?)",
      );
      return {
        checkpoint,
        save(task: ProjectTask) {
          const payload = JSON.stringify(task);
          replace.run(payload, hash(payload));
        },
        [Symbol.dispose]() {
          try {
            db.close();
          } finally {
            lock.close();
          }
        },
      };
    } catch (error) {
      db.close();
      throw error;
    }
  } catch (error) {
    lock.close();
    throw error;
  }
}
