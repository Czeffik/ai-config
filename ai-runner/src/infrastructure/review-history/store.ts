import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  byteLength,
  containsHistoryCredential,
  safeText,
} from "../../domain/review/history/bounds.js";
import type {
  HistoryCheckpoint,
  HistoryCursor,
  HistoryEvent,
  HistoryIdentity,
  HistoryPort,
  HistoryRead,
  HistoryRecord,
} from "../../domain/review/history/checkpoints.js";
import {
  verifySnapshot,
  type Snapshot,
} from "../../domain/review/history/snapshots.js";
import { sha256 } from "./diff.js";
import {
  decodeCheckpoint,
  maxHistoryBytes,
  maxRecords,
  maxSnapshots,
  decodeIdentity,
  sameEvidence,
  serialize,
  validateEvent,
} from "./encoding.js";
import { cursorFor, reconstruct } from "./timeline.js";

const historyFile = "review-history.json";
const lockFile = ".review-history.lock";
const stagingFile = ".review-history-next";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type Reason = Extract<HistoryRead, { kind: "refused" }>["reason"];
class HistoryError extends Error {
  readonly reason: Reason;

  constructor(reason: Reason) {
    super(reason);
    this.reason = reason;
  }
}
function refuse(reason: Reason) {
  return Object.freeze({ kind: "refused" as const, reason });
}
function requireHistory(value: unknown, reason: Reason): asserts value {
  if (!value) throw new HistoryError(reason);
}
function guarded<T>(fallback: Reason, operation: () => T) {
  try {
    return operation();
  } catch (error) {
    return refuse(error instanceof HistoryError ? error.reason : fallback);
  }
}
function sameFile(left: Stats, right: Stats | undefined) {
  return (
    right?.dev === left.dev &&
    right.ino === left.ino &&
    right.birthtimeMs === left.birthtimeMs
  );
}
function owned(entry: Stats, mode: number) {
  return entry.uid === process.geteuid?.() && (entry.mode & 0o7777) === mode;
}
function sameCursor(left: HistoryCursor, right: HistoryCursor) {
  return left.sequence === right.sequence && left.digest === right.digest;
}
function stat(file: string) {
  return lstatSync(file, { throwIfNoEntry: false });
}

function pinRoot(directory: string) {
  const initial = stat(directory);
  requireHistory(
    initial &&
      initial.isDirectory() &&
      owned(initial, 0o700) &&
      isAbsolute(directory) &&
      resolve(directory) === directory &&
      realpathSync(directory) === directory,
    "history-path-unverified",
  );
  const original = initial;
  function verify() {
    const current = stat(directory);
    requireHistory(
      current?.isDirectory() &&
        owned(current, 0o700) &&
        sameFile(original, current) &&
        realpathSync(directory) === directory,
      "history-path-unverified",
    );
  }
  function sync() {
    verify();
    const fd = openSync(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      requireHistory(
        sameFile(original, fstatSync(fd)),
        "history-path-unverified",
      );
      fsyncSync(fd);
      verify();
    } finally {
      closeSync(fd);
    }
  }
  return { path: directory, verify, sync };
}

type Root = ReturnType<typeof pinRoot>;

function readPrivateFile(root: Root) {
  root.verify();
  const file = join(root.path, historyFile);
  const before = stat(file);
  requireHistory(before, "history-missing");
  requireHistory(
    before.isFile() && owned(before, 0o600) && before.nlink === 1,
    "history-path-unverified",
  );
  requireHistory(
    before.size > 0 && before.size <= maxHistoryBytes,
    "history-corrupt",
  );
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(fd);
    requireHistory(
      sameFile(before, opened) && owned(opened, 0o600) && opened.nlink === 1,
      "history-path-unverified",
    );
    const bytes = Buffer.alloc(before.size + 1);
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, null);
      if (count === 0) break;
      read += count;
    }
    const after = fstatSync(fd);
    root.verify();
    requireHistory(
      read === before.size &&
        after.mtimeMs === before.mtimeMs &&
        after.ctimeMs === before.ctimeMs &&
        owned(after, 0o600) &&
        after.nlink === 1 &&
        sameFile(after, stat(file)),
      "history-path-unverified",
    );
    return utf8.decode(bytes.subarray(0, read));
  } finally {
    closeSync(fd);
  }
}

function checkpointBytes({
  identity,
  records,
  snapshots,
  cursor,
}: HistoryCheckpoint) {
  return serialize({ version: 1, identity, cursor, records, snapshots });
}

function readCheckpoint(root: Root, identity: HistoryIdentity) {
  const raw = readPrivateFile(root);
  const parsed = decodeCheckpoint(JSON.parse(raw));
  requireHistory(parsed.success, "history-corrupt");
  const {
    identity: observed,
    records: incoming,
    snapshots: selected,
    cursor,
  } = parsed.data;
  requireHistory(sameEvidence(observed, identity), "history-identity-mismatch");
  const records = incoming.map(({ sequence, event: value }): HistoryRecord => {
    const decoded = validateEvent(value);
    requireHistory(decoded.kind === "event", "history-corrupt");
    return { sequence, event: decoded.event };
  });
  const snapshots = selected.map((value) => {
    const decoded = verifySnapshot(value, sha256);
    requireHistory(decoded.kind === "snapshot", "history-corrupt");
    return decoded.snapshot;
  });
  const checkpoint = reconstruct(identity, records, snapshots);
  requireHistory(
    checkpoint &&
      sameCursor(cursor, checkpoint.cursor) &&
      checkpointBytes(checkpoint) === raw,
    "history-corrupt",
  );
  return checkpoint;
}

function writeCheckpoint(root: Root, checkpoint: HistoryCheckpoint) {
  writePrivateFile(root, historyFile, stagingFile, checkpointBytes(checkpoint));
}

const reports = [
  "review-history.txt",
  "calls.json",
  "report.json",
  "changes.patch",
  "summary.txt",
] as const;
export type PrivateReportWriter = (
  name: (typeof reports)[number],
  contents: string,
) => void;

export function privateReports(directory: string): PrivateReportWriter {
  const root = pinRoot(directory);
  return (name, bytes) => {
    requireHistory(reports.includes(name), "history-path-unverified");
    requireHistory(
      safeText(bytes) && !containsHistoryCredential(bytes),
      "unsafe-evidence",
    );
    writePrivateFile(root, name, ".report-next", bytes);
  };
}

function writePrivateFile(
  root: Root,
  name: string,
  stagingName: string,
  bytes: string,
) {
  requireHistory(
    byteLength(bytes) <= maxHistoryBytes,
    "history-bound-exceeded",
  );
  root.verify();
  const staging = join(root.path, stagingName);
  const file = join(root.path, name);
  const existing = stat(file);
  requireHistory(
    !existing ||
      (existing.isFile() && owned(existing, 0o600) && existing.nlink === 1),
    "history-path-unverified",
  );
  const fd = openSync(staging, "wx", 0o600);
  try {
    fchmodSync(fd, 0o600);
    const prepared = fstatSync(fd);
    requireHistory(
      owned(prepared, 0o600) && prepared.nlink === 1,
      "history-path-unverified",
    );
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    root.verify();
    requireHistory(
      sameFile(prepared, stat(staging)) && fstatSync(fd).nlink === 1,
      "history-path-unverified",
    );
    renameSync(staging, file);
    root.sync();
  } finally {
    const prepared = fstatSync(fd);
    closeSync(fd);
    root.verify();
    if (sameFile(prepared, stat(staging))) unlinkSync(staging);
  }
}

function withWriter<T>(root: Root, operation: () => T) {
  root.verify();
  const lock = join(root.path, lockFile);
  if (stat(lock)) return refuse("history-writer-busy");
  let fd: number;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch (error) {
    if (stat(lock) || (error as NodeJS.ErrnoException).code === "EEXIST")
      return refuse("history-writer-busy");
    throw error;
  }
  const allocated = fstatSync(fd);
  try {
    fchmodSync(fd, 0o600);
    return operation();
  } finally {
    closeSync(fd);
    root.verify();
    requireHistory(sameFile(allocated, stat(lock)), "history-path-unverified");
    unlinkSync(lock);
  }
}

function verified(
  root: Root,
  identity: HistoryIdentity,
  expected?: HistoryCursor,
) {
  const checkpoint = readCheckpoint(root, identity);
  if (expected && !sameCursor(expected, checkpoint.cursor))
    return refuse("stale-cursor");
  return Object.freeze({ kind: "verified" as const, checkpoint });
}

function append(
  root: Root,
  identity: HistoryIdentity,
  expected: HistoryCursor,
  observation: HistoryEvent,
  selected?: Snapshot,
) {
  const parsed = validateEvent(observation);
  if (parsed.kind === "refused") return parsed;
  const { event } = parsed;
  const current = guarded("history-corrupt", () =>
    readCheckpoint(root, identity),
  );
  if ("kind" in current) return current;
  const reference =
    event.kind === "snapshot" || event.kind === "edit-observed"
      ? event.candidateRef
      : null;
  let snapshot: Snapshot | undefined;
  if (selected !== undefined) {
    const checked = verifySnapshot(selected, sha256);
    if (checked.kind === "refused")
      return refuse(
        checked.reason === "unsafe-evidence"
          ? "unsafe-evidence"
          : "invalid-snapshot",
      );
    snapshot = checked.snapshot;
    if (snapshot.ref !== reference) return refuse("invalid-snapshot");
  }
  const duplicate = current.records.find((row) => row.event.key === event.key);
  const currentCursor = sameCursor(current.cursor, expected);
  if (duplicate) {
    if (!sameEvidence(duplicate.event, event))
      return refuse("conflicting-event");
    const immediatelyAfterExpected =
      duplicate.sequence === current.cursor.sequence &&
      sameCursor(expected, cursorFor(identity, current.records.slice(0, -1)));
    if (!currentCursor && !immediatelyAfterExpected)
      return refuse("stale-cursor");
    return Object.freeze({ kind: "duplicate" as const, checkpoint: current });
  }
  if (!currentCursor) return refuse("stale-cursor");
  if (current.records.length === maxRecords)
    return refuse("history-bound-exceeded");
  const records = [
    ...current.records,
    { sequence: current.cursor.sequence + 1, event },
  ];
  const snapshots =
    snapshot && !current.snapshots.some(({ ref }) => ref === snapshot?.ref)
      ? [...current.snapshots, snapshot]
      : current.snapshots;
  if (snapshots.length > maxSnapshots) return refuse("history-bound-exceeded");
  const checkpoint = reconstruct(identity, records, snapshots);
  if (!checkpoint) return refuse("invalid-event");
  writeCheckpoint(root, checkpoint);
  return Object.freeze({ kind: "saved" as const, checkpoint });
}

// Creation is the only way to acquire an append port. After interruption users
// can inspect an existing checkpoint, and a fresh run must create a new root.
export function createReviewHistory(directory: string, value: HistoryIdentity) {
  return guarded("history-write-unverified", () => {
    const identity = decodeIdentity(value);
    requireHistory(identity, "history-identity-mismatch");
    const root = pinRoot(directory);
    return withWriter(root, () => {
      requireHistory(
        !stat(join(root.path, historyFile)),
        "history-already-exists",
      );
      const initial = reconstruct(identity, [], []);
      requireHistory(initial, "history-corrupt");
      writeCheckpoint(root, initial);
      const store: HistoryPort = Object.freeze({
        read: (expected: HistoryCursor) =>
          guarded("history-corrupt", () => verified(root, identity, expected)),
        append: (
          expected: HistoryCursor,
          event: HistoryEvent,
          selected?: Snapshot,
        ) =>
          guarded("history-write-unverified", () =>
            withWriter(root, () =>
              append(root, identity, expected, event, selected),
            ),
          ),
      });
      return Object.freeze({
        kind: "created" as const,
        initial: initial.cursor,
        store,
      });
    });
  });
}

export function inspectReviewHistory(
  directory: string,
  value: HistoryIdentity,
  expected?: HistoryCursor,
): HistoryRead {
  return guarded("history-corrupt", () => {
    const identity = decodeIdentity(value);
    requireHistory(identity, "history-identity-mismatch");
    return verified(pinRoot(directory), identity, expected);
  });
}
