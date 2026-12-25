import { execFileSync } from "node:child_process";
import {
  closeSync,
  lstatSync,
  linkSync,
  fsyncSync,
  unlinkSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as sqlite from "node:sqlite";
import { same, snapshot } from "../../domain/coordination/identity.js";

// The pinned runtime exports Database. Its declarations still use the legacy alias.
const { Database } = sqlite as typeof sqlite & {
  Database: typeof sqlite.DatabaseSync;
};
const applicationId = 0x4149524e;
const schemaVersion = 1;
const busyTimeoutMs = 250;
const fileName = "runner.sqlite";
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

function checkOwnership(path: string, directory: boolean, missing = false) {
  const entry = lstatSync(path, { throwIfNoEntry: !missing, bigint: false });
  if (!entry && missing) return;
  if (
    !entry ||
    entry.uid !== process.getuid?.() ||
    (Number(entry.mode) & 0o777) !== (directory ? 0o700 : 0o600) ||
    (directory ? !entry.isDirectory() : !entry.isFile() || entry.nlink !== 1)
  )
    throw new Error(`Unsafe SQLite storage entry: ${path}`);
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

function checkLocalFilesystem(path: string) {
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

function guardSidecars(path: string) {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    checkOwnership(path + suffix, false, true);
  }
}

function openDatabase(path: string) {
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  checkOwnership(path, false);
  checkLocalFilesystem(path);
  guardSidecars(path);
  return new Database(path, { timeout: busyTimeoutMs, defensive: true });
}

function initialize(db: sqlite.DatabaseSync) {
  const versions = () => ({
    application: db.prepare("PRAGMA application_id").get()?.application_id,
    schema: db.prepare("PRAGMA user_version").get()?.user_version,
  });
  const accepted = ({ application, schema }: ReturnType<typeof versions>) =>
    application === applicationId && schema === schemaVersion;
  if (!accepted(versions())) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const current = versions();
      if (!accepted(current)) {
        const existing = db
          .prepare("SELECT name FROM sqlite_schema LIMIT 1")
          .get();
        if (current.application !== 0 || current.schema !== 0 || existing)
          throw new Error("Unrecognized or unsupported SQLite store version");
        db.exec(schema);
        db.exec(
          `PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${schemaVersion}`,
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const mode = db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
  if (mode !== "wal")
    throw new Error("Runner storage requires SQLite WAL mode");
  db.exec("PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF");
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
  const all = db.prepare(`SELECT body FROM records WHERE collection = ?
    AND (? = '[]' OR identity = ? OR substr(identity, 1, length(?)) = ?)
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
      const key = JSON.stringify(prefix);
      const partial = `${key.slice(0, -1)},`;
      return Object.freeze(
        all.all(collection, key, key, partial, partial).map(parse<T>),
      );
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

export function openStorage(path: string) {
  const home = homePath(path);
  checkLocalFilesystem(dirname(home));
  createHome(home);
  checkLocalFilesystem(home);
  const db = openDatabase(join(home, fileName));
  let rows: Transaction;
  try {
    initialize(db);
    rows = records(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    home,
    [Symbol.dispose]() {
      db.close();
    },
    read<R>(operation: (tx: Reader) => R): R {
      return operation(rows);
    },
    write(operation: (tx: Transaction) => void): WriteResult {
      db.exec("BEGIN IMMEDIATE");
      try {
        if (operation(rows) !== undefined)
          throw new Error("A SQLite transaction must complete synchronously");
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
