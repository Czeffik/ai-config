import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  readSync,
  lstatSync,
  linkSync,
  fsyncSync,
  fstatSync,
  unlinkSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  statfsSync,
  type Stats,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as sqlite from "node:sqlite";
import { isPromise } from "node:util/types";
import { same, snapshot } from "../../domain/coordination/identity.js";

// The pinned runtime exports Database. Its declarations still use the legacy alias.
const { Database } = sqlite as typeof sqlite & {
  Database: typeof sqlite.DatabaseSync;
};
const applicationId = 0x4149524e;
const schemaVersion = 1;
const busyTimeoutMs = 250;
const fileName = "runner.sqlite";
export type StorageMode = "read-only" | "existing" | "create";
const schema = `
  CREATE TABLE records (
    collection TEXT NOT NULL,
    identity TEXT NOT NULL CHECK (json_valid(identity)),
    body TEXT NOT NULL CHECK (json_valid(body)),
    PRIMARY KEY (collection, identity)
  ) STRICT, WITHOUT ROWID;
`;

type Key = readonly (string | number | null)[];
export type WriteResult = "recorded" | "conflict";

export class Conflict extends Error {}

export function requireCurrent(condition: unknown): asserts condition {
  if (!condition) throw new Conflict("The durable facts changed");
}

export function checkOwnership(
  path: string,
  directory: boolean,
  missing = false,
) {
  const entry = missing
    ? lstatSync(path, { throwIfNoEntry: false })
    : lstatSync(path);
  if (!entry && missing) return;
  if (
    !entry ||
    entry.uid !== process.getuid?.() ||
    (Number(entry.mode) & 0o777) !== (directory ? 0o700 : 0o600) ||
    (directory ? !entry.isDirectory() : !entry.isFile() || entry.nlink !== 1)
  )
    throw new Error(`Unsafe SQLite storage entry: ${path}`);
  return entry;
}

function absent(path: string) {
  return lstatSync(path, { throwIfNoEntry: false }) === undefined;
}

function homePath(path: string) {
  if (!isAbsolute(path) || path !== resolve(path) || path === sep)
    throw new Error("An absolute normalized runner home is required");
  const parent = realpathSync(dirname(path));
  const home = join(parent, relative(dirname(path), path));
  for (let ancestor = home; ; ancestor = dirname(ancestor)) {
    if (!absent(join(ancestor, ".git")))
      throw new Error("The SQLite home must be outside Git worktrees");
    if (ancestor === dirname(ancestor)) break;
  }
  return home;
}

/** macOS mount lists its filesystem type and the kernel's local-volume flag. */
export function localDarwinMount(path: string, listing: string) {
  const entries = listing.split("\n").flatMap((line) => {
    const match = / on (\/.*) \(([^()]*)\)$/.exec(line);
    if (!match?.[1] || !match[2]) return [];
    return [{ path: match[1], options: match[2].split(", ") }];
  });
  const nearest = entries
    .filter(
      (entry) =>
        entry.path === sep ||
        entry.path === path ||
        path.startsWith(`${entry.path}${sep}`),
    )
    .sort((a, b) => b.path.length - a.path.length)[0];
  return (
    !!nearest &&
    (nearest.options[0] === "apfs" || nearest.options[0] === "hfs") &&
    nearest.options.includes("local")
  );
}

export function checkLocalFilesystem(path: string) {
  // SQLite WAL requires local locks and shared memory. Probe the actual path,
  // including preexisting mount points and bind-mounted database files.
  const local =
    process.platform === "darwin"
      ? localDarwinMount(
          path,
          execFileSync("/sbin/mount", [], { encoding: "utf8", timeout: 2000 }),
        )
      : process.platform === "linux" &&
        [
          0xef53, 0x58465342, 0x9123683e, 0x2fc12fc1, 0x794c7630, 0x01021994,
        ].includes(statfsSync(path).type >>> 0);
  if (!local)
    throw new Error("Unsupported filesystem for private SQLite storage");
}

function createHome(home: string) {
  try {
    mkdirSync(home, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  checkOwnership(home, true);
}

export function guardSidecars(path: string) {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    checkOwnership(path + suffix, false, true);
  }
}

function requireFileIdentity(before: Stats, after: Stats) {
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.birthtimeMs !== after.birthtimeMs
  )
    throw new Error("SQLite store file changed during open");
}

function verifyHeader(path: string, entry: Stats) {
  // New stores persist the identity before switching to WAL. Reject foreign
  // files before SQLite can create WAL coordination files beside them.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    requireFileIdentity(entry, fstatSync(fd));
    const header = Buffer.alloc(100);
    if (
      readSync(fd, header, 0, header.length, 0) !== header.length ||
      header.toString("utf8", 0, 16) !== "SQLite format 3\0" ||
      header.readUInt32BE(68) !== applicationId ||
      header.readUInt32BE(60) !== schemaVersion
    )
      throw new Error("Unrecognized or unsupported SQLite store version");
  } finally {
    closeSync(fd);
  }
}

function openDatabase(path: string, mode: StorageMode | undefined) {
  let created = false;
  if (mode === "create" || mode === undefined) {
    try {
      closeSync(openSync(path, "wx", 0o600));
      created = true;
    } catch (error) {
      if (
        mode === "create" ||
        (error as NodeJS.ErrnoException).code !== "EEXIST"
      )
        throw error;
    }
  }
  const entry = checkOwnership(path, false)!;
  checkLocalFilesystem(path);
  // Explicit CLI admission owns the first handle in its process. The default
  // adapter can join an existing in-process SQLite handle, whose POSIX locks
  // must not be affected by closing a raw descriptor to the same file.
  if (!created && mode !== undefined) verifyHeader(path, entry);
  const connect = (readOnly: boolean) => {
    requireFileIdentity(entry, checkOwnership(path, false)!);
    guardSidecars(path);
    const db = new Database(path, {
      timeout: busyTimeoutMs,
      defensive: true,
      readOnly,
    });
    try {
      requireFileIdentity(entry, checkOwnership(path, false)!);
      db.exec("PRAGMA trusted_schema = OFF");
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  };
  if (!created && mode !== "read-only") {
    // Closing a writable connection can checkpoint the WAL even when it
    // performed no writes. Establish compatibility before opening one.
    const probe = connect(true);
    try {
      verifyDatabase(probe);
    } finally {
      probe.close();
    }
  }
  return { created, db: connect(mode === "read-only") };
}

function initialize(db: sqlite.DatabaseSync) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(schema);
    db.exec(
      `PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${schemaVersion}`,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function verifyDatabase(db: sqlite.DatabaseSync) {
  // The committed WAL may contain a newer schema or conflicting version.
  const application = db.prepare("PRAGMA application_id").get()?.application_id;
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (application !== applicationId || version !== schemaVersion)
    throw new Error("Unrecognized or unsupported SQLite store version");
  const tables = db
    .prepare(
      "SELECT name, type, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
    )
    .all();
  if (
    tables.length !== 1 ||
    tables[0]?.name !== "records" ||
    tables[0].type !== "table" ||
    tables[0].sql !== schema.trim().slice(0, -1)
  )
    throw new Error("Unrecognized or unsupported SQLite store schema");
}

interface Reader {
  get<T>(collection: string, key: Key): T | null;
  all<T>(collection: string, prefix?: Key): readonly T[];
  expect(collection: string, key: Key, value: unknown): void;
}

export interface Transaction extends Reader {
  insert(collection: string, key: Key, value: unknown): void;
  put(collection: string, key: Key, value: unknown): void;
  delete(collection: string, key: Key): void;
}

function records(db: sqlite.DatabaseSync): Transaction {
  const get = db.prepare(
    "SELECT body FROM records WHERE collection = ? AND identity = ?",
  );
  const byCollection = db.prepare(
    "SELECT body FROM records WHERE collection = ? ORDER BY identity",
  );
  const byPrefix = db.prepare(`
    SELECT identity, body FROM records WHERE collection = ? AND identity = ?
    UNION ALL
    SELECT identity, body FROM records
    WHERE collection = ? AND identity >= ? AND identity < ?
    ORDER BY identity`);
  const insert = db.prepare("INSERT OR IGNORE INTO records VALUES (?, ?, ?)");
  const put = db.prepare(`INSERT INTO records VALUES (?, ?, ?)
    ON CONFLICT (collection, identity) DO UPDATE SET body = excluded.body`);
  const remove = db.prepare(
    "DELETE FROM records WHERE collection = ? AND identity = ?",
  );
  const parse = <T>(row: Record<string, sqlite.SQLOutputValue>): T =>
    snapshot(JSON.parse(String(row.body))) as T;
  const read = <T>(collection: string, key: Key): T | null => {
    const row = get.get(collection, JSON.stringify(key));
    return row ? parse<T>(row) : null;
  };
  return {
    get: read,
    all<T>(collection: string, prefix: Key = []) {
      if (prefix.length === 0)
        return Object.freeze(byCollection.all(collection).map(parse<T>));
      // JSON descendants replace the closing bracket with a comma. In BINARY
      // order the next byte is a hyphen, so this range excludes adjacent keys.
      const key = JSON.stringify(prefix);
      const stem = key.slice(0, -1);
      const rows = byPrefix.all(
        collection,
        key,
        collection,
        stem + ",",
        stem + "-",
      );
      return Object.freeze(rows.map(parse<T>));
    },
    expect(collection, key, value) {
      requireCurrent(same(read(collection, key), value));
    },
    insert(collection, key, value) {
      requireCurrent(
        insert.run(collection, JSON.stringify(key), JSON.stringify(value))
          .changes === 1,
      );
    },
    put(collection, key, value) {
      put.run(collection, JSON.stringify(key), JSON.stringify(value));
    },
    delete(collection, key) {
      remove.run(collection, JSON.stringify(key));
    },
  };
}

function scopedReader(rows: Reader, requireActive: () => void): Reader {
  return {
    get<T>(collection: string, key: Key) {
      requireActive();
      return rows.get<T>(collection, key);
    },
    all<T>(collection: string, prefix?: Key) {
      requireActive();
      return rows.all<T>(collection, prefix);
    },
    expect(collection, key, value) {
      requireActive();
      rows.expect(collection, key, value);
    },
  };
}

function requireSynchronous(result: unknown) {
  if (isPromise(result)) {
    // The callback can already have started. Surface the synchronous failure
    // and handle any later rejection when the expired methods refuse access.
    void result.catch(() => undefined);
    throw new Error("A SQLite transaction must complete synchronously");
  }
}

function inspectRows<R>(rows: Reader, operation: (tx: Reader) => R): R {
  let active = true;
  const requireActive = () => {
    if (!active) throw new Error("The SQLite read has ended");
  };
  try {
    const result = operation(scopedReader(rows, requireActive));
    requireSynchronous(result);
    return result;
  } finally {
    active = false;
  }
}

export function requireSynchronousWrite(result: unknown) {
  requireSynchronous(result);
  if (result !== undefined)
    throw new Error("A SQLite transaction must complete synchronously");
}

function writeRows(rows: Transaction, operation: (tx: Transaction) => void) {
  // A later transaction can reuse this connection. The lifetime belongs to
  // this callback, even when a caller retains an individual method.
  let active = true;
  const requireActive = () => {
    if (!active) throw new Error("The SQLite write has ended");
  };
  try {
    const result = operation({
      ...scopedReader(rows, requireActive),
      insert(collection, key, value) {
        requireActive();
        rows.insert(collection, key, value);
      },
      put(collection, key, value) {
        requireActive();
        rows.put(collection, key, value);
      },
      delete(collection, key) {
        requireActive();
        rows.delete(collection, key);
      },
    });
    requireSynchronousWrite(result);
  } finally {
    active = false;
  }
}

export function openStorage(path: string, mode?: StorageMode) {
  const home = homePath(path);
  checkLocalFilesystem(dirname(home));
  if (mode === "create") mkdirSync(home, { mode: 0o700 });
  if (mode === undefined) createHome(home);
  checkOwnership(home, true);
  checkLocalFilesystem(home);
  const { db, created } = openDatabase(join(home, fileName), mode);
  let rows: Transaction;
  try {
    if (created) initialize(db);
    verifyDatabase(db);
    if (mode !== "read-only") {
      const journalMode = db
        .prepare("PRAGMA journal_mode = WAL")
        .get()?.journal_mode;
      if (journalMode !== "wal")
        throw new Error("Runner storage requires SQLite WAL mode");
      db.exec("PRAGMA synchronous = FULL");
    }
    rows = records(db);
  } catch (error) {
    db.close();
    throw error;
  }
  const reader: Reader = { get: rows.get, all: rows.all, expect: rows.expect };
  return {
    home,
    [Symbol.dispose]() {
      db.close();
    },
    read<R>(operation: (tx: Reader) => R): R {
      return operation(reader);
    },
    inspect<R>(operation: (tx: Reader) => R): R {
      // Nested readers share the outer snapshot or the writer's uncommitted
      // state. Only the outer read owns this deferred transaction.
      if (db.isTransaction) return inspectRows(rows, operation);
      db.exec("BEGIN DEFERRED");
      try {
        const result = inspectRows(rows, operation);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        if (db.isTransaction) {
          try {
            db.exec("ROLLBACK");
          } catch (rollback) {
            throw new AggregateError(
              [error, rollback],
              "SQLite inspection and rollback failed",
            );
          }
        }
        throw error;
      }
    },
    write(operation: (tx: Transaction) => void): WriteResult {
      if (mode === "read-only")
        throw new Error("The store was opened for read-only inspection");
      db.exec("BEGIN IMMEDIATE");
      try {
        writeRows(rows, operation);
        db.exec("COMMIT");
        return "recorded";
      } catch (error) {
        db.exec("ROLLBACK");
        if (error instanceof Conflict) return "conflict";
        throw error;
      }
    },
    /** A new home can be opened as an independent restore. SQLite copies a
     * consistent snapshot including committed WAL pages. Publish after backup. */
    async backup(destination: string) {
      const backupHome = homePath(destination);
      checkLocalFilesystem(dirname(backupHome));
      mkdirSync(backupHome, { mode: 0o700 });
      checkOwnership(backupHome, true);
      checkLocalFilesystem(backupHome);
      const pending = join(backupHome, "snapshot.pending");
      try {
        closeSync(openSync(pending, "wx", 0o600));
        checkLocalFilesystem(pending);
        await sqlite.backup(db, pending);
        checkOwnership(pending, false);
        const snapshotFile = openSync(pending, "r");
        try {
          fsyncSync(snapshotFile);
        } finally {
          closeSync(snapshotFile);
        }
        linkSync(pending, join(backupHome, fileName));
        unlinkSync(pending);
      } catch (error) {
        rmSync(pending, { force: true });
        throw error;
      }
    },
  };
}

export type Storage = ReturnType<typeof openStorage>;
