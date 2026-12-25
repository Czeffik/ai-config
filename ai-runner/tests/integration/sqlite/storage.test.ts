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
