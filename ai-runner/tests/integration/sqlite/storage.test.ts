import { DatabaseSync } from "node:sqlite";

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  localDarwinMount,
  openStorage,
} from "../../../src/infrastructure/sqlite/storage.js";

it("stores immutable evidence and rolls back a late conflict with its state and event", () => {
  // given: two connections to one private host-local database
  const root = mkdtempSync(join(tmpdir(), "runner-sqlite-"));
  try {
    using writer = openStorage(join(root, "runner"));
    using reader = openStorage(join(root, "runner"));
    // when: writing an observation and trying to reuse its identity after a different write
    expect(
      writer.write((tx) => tx.insert("receipt", ["id"], { amount: null })),
    ).toBe("recorded");
    expect(
      writer.write((tx) => {
        tx.insert("event", ["new"], { evidenceId: "id" });
        tx.insert("receipt", ["id"], { amount: "3" });
      }),
    ).toBe("conflict");
    // then: readers see the original observation and no partial event
    expect(reader.read((tx) => tx.get("receipt", ["id"]))).toEqual({
      amount: null,
    });
    expect(reader.read((tx) => tx.get("event", ["new"]))).toBeNull();
    expect(statSync(join(root, "runner", "runner.sqlite")).mode & 0o777).toBe(
      0o600,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps an outer and nested read on one snapshot while another handle commits", () => {
  // given: two connections to the same WAL database
  const root = mkdtempSync(join(tmpdir(), "runner-snapshot-"));
  try {
    const home = join(root, "store");
    using writer = openStorage(home, "create");
    using reader = openStorage(home, "read-only");

    // when: a writer commits after the first read has established the snapshot
    const observed = reader.inspect((tx) => {
      const first = tx.get("receipt", ["latest"]);
      expect(writer.write((next) => next.put("receipt", ["latest"], 1))).toBe(
        "recorded",
      );
      const nested = reader.inspect((next) => next.get("receipt", ["latest"]));
      const point = reader.read((next) => next.get("receipt", ["latest"]));
      return [first, nested, point, tx.get("receipt", ["latest"])];
    });

    // then: only a new read sees the commit
    expect(observed).toEqual([null, null, null, null]);
    expect(reader.read((tx) => tx.get("receipt", ["latest"]))).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("releases a failed read and leaves nested reads under writer ownership", () => {
  // given: a writer whose connection can also read
  const root = mkdtempSync(join(tmpdir(), "runner-snapshot-error-"));
  try {
    using store = openStorage(join(root, "store"), "create");
    const failure = new Error("inspection failed");

    // when: a read throws after establishing its snapshot
    expect(() =>
      store.inspect((tx) => {
        tx.get("receipt", ["latest"]);
        throw failure;
      }),
    ).toThrow(failure);

    // then: a writer can start and its nested reads see uncommitted changes
    expect(
      store.write((tx) => {
        tx.put("receipt", ["latest"], 1);
        expect(store.read((read) => read.get("receipt", ["latest"]))).toBe(1);
        expect(store.inspect((read) => read.get("receipt", ["latest"]))).toBe(
          1,
        );
        expect(() =>
          store.inspect(() => {
            throw failure;
          }),
        ).toThrow(failure);
        expect(store.read((read) => read.get("receipt", ["latest"]))).toBe(1);
      }),
    ).toBe("recorded");
    expect(store.read((tx) => tx.get("receipt", ["latest"]))).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects asynchronous inspection and expires readers at callback exit", async () => {
  // given: a private store with a committed receipt
  const root = mkdtempSync(join(tmpdir(), "runner-snapshot-lifetime-"));
  try {
    using store = openStorage(join(root, "store"), "create");
    expect(store.write((tx) => tx.put("receipt", ["latest"], 1))).toBe(
      "recorded",
    );

    // when: both a returned closure and an async callback retain their reader
    const escaped = store.inspect((tx) => () => tx.get("receipt", ["latest"]));
    let continuation: Promise<unknown> | undefined;
    expect(() =>
      store.inspect((tx) => {
        continuation = Promise.resolve().then(() =>
          tx.get("receipt", ["latest"]),
        );
        return continuation;
      }),
    ).toThrow("A SQLite transaction must complete synchronously");

    // then: expired readers cannot issue queries and a fresh read still works
    expect(escaped).toThrow("The SQLite read has ended");
    await expect(continuation).rejects.toThrow("The SQLite read has ended");
    expect(store.read((tx) => tx.get("receipt", ["latest"]))).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("backs up committed WAL state, restores independently and rejects a newer schema", async () => {
  // given: a private store with live writer and committed data
  const root = mkdtempSync(join(tmpdir(), "runner-backup-"));
  try {
    const source = join(root, "source");
    const backup = join(root, "backup");
    using writer = openStorage(source);
    expect(
      writer.write((tx) => tx.insert("receipt", ["id"], { amount: "3" })),
    ).toBe("recorded");
    // when: backing up with the live connection still open and adding another value
    await writer.backup(backup);
    expect(
      writer.write((tx) => tx.put("receipt", ["id"], { amount: "5" })),
    ).toBe("recorded");
    {
      using restored = openStorage(backup);
      // then: the separate database includes the original value and rejects replacement
      expect(restored.read((tx) => tx.get("receipt", ["id"]))).toEqual({
        amount: "3",
      });
      await expect(writer.backup(backup)).rejects.toMatchObject({
        code: "EEXIST",
      });
    }
    using fixture = new DatabaseSync(join(backup, "runner.sqlite"));
    fixture.exec("PRAGMA user_version = 999");
    expect(() => openStorage(backup)).toThrow(
      "unsupported SQLite store version",
    );
    expect(fixture.prepare("PRAGMA user_version").get()).toMatchObject({
      user_version: 999,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("classifies the closest Darwin mount and rejects unsupported mounts", () => {
  // given: an APFS root that also contains a nested remote mount and local disk
  const mounts =
    "/dev/root on / (apfs, local)\nserver:/share on /Volumes/share (nfs)\n/dev/data on /Volumes/Local Data (apfs, local)";
  // then: filesystem support comes from the actual store or backup location
  expect(localDarwinMount("/private/tmp/store", mounts)).toBe(true);
  expect(localDarwinMount("/Volumes/Local Data/store", mounts)).toBe(true);
  expect(localDarwinMount("/Volumes/share/store", mounts)).toBe(false);
  expect(localDarwinMount("/Volumes/share-old/store", mounts)).toBe(true);
  expect(localDarwinMount("/private/tmp/store", "unknown format")).toBe(false);
});
