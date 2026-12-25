import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import * as sqlite from "node:sqlite";

const { Database } = sqlite as typeof sqlite & {
  Database: typeof sqlite.DatabaseSync;
};
type Custody = "foreground" | "workers";
type Mode = "shared" | "exclusive";

export type CustodyLock = Disposable;
const held = new WeakMap<
  CustodyLock,
  {
    home: string;
    runId: string;
    custody: Custody;
    mode: Mode;
  }
>();

export function holdsExclusiveCustody(
  lock: CustodyLock,
  home: string,
  runId: string,
  custody: Custody,
) {
  const identity = held.get(lock);
  return (
    identity?.mode === "exclusive" &&
    identity.home === home &&
    identity.runId === runId &&
    identity.custody === custody
  );
}

/** Private rollback-journal locks are released by the kernel on process exit.
 * The application ledger uses a different database, with no long transaction. */
export function acquireCustody(
  home: string,
  runId: string,
  custody: Custody,
  mode: Mode,
) {
  const name = createHash("sha256").update(runId).digest("hex");
  const path = join(home, `custody-${name}-${custody}.sqlite`);
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o600
  )
    throw Error("Unsafe process custody file");
  const db = new Database(path, { timeout: 0, defensive: true });
  try {
    if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "delete")
      throw Error("Process custody requires a rollback-journal database");
    db.exec(mode === "exclusive" ? "BEGIN EXCLUSIVE" : "BEGIN");
    if (mode === "shared") db.prepare("PRAGMA user_version").get();
    const lock = Object.freeze({
      [Symbol.dispose]() {
        held.delete(lock);
        db.close();
      },
    });
    held.set(lock, { home, runId, custody, mode });
    return lock;
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === 5) return null;
    throw error;
  }
}
