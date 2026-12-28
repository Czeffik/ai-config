import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createWorkspace } from "../../fixtures/workspace.js";
import {
  guard,
  loadSnapshot,
  saveSnapshot,
} from "../../../src/infrastructure/config/local-journal.js";

test("the local writer excludes a peer, detects replacement and releases on close", ({
  onTestFinished,
}) => {
  // given: two runner callers using one physical directory
  const fixture = createWorkspace("journal-", () => ({}));
  onTestFinished(fixture.dispose);
  const path = join(fixture.root, "lock");
  mkdirSync(path, { mode: 0o700 });
  // when: one caller is inside the critical section
  {
    using first = guard(path);
    // then: a second caller cannot enter
    expect(() => guard(path)).toThrow();
    first.verify();
  }
  // when: the lock directory is replaced during a subsequent operation
  using next = guard(path);
  renameSync(path, path + "-old");
  mkdirSync(path, { mode: 0o700 });
  // then: the original guard cannot authorize further effects
  expect(() => next.verify()).toThrow();
});

test("rejects stale writers and damaged snapshots without replacing evidence", ({
  onTestFinished,
}) => {
  // given: a durable journal version
  const fixture = createWorkspace("journal-", () => ({}));
  onTestFinished(fixture.dispose);
  const state = { version: 1, record: "first" };
  saveSnapshot(fixture.root, state);
  // when: a stale writer tries to reuse the version
  expect(() => saveSnapshot(fixture.root, state)).toThrow();
  // then: the last durable state is intact
  expect(loadSnapshot(fixture.root)).toEqual(state);
  // when: on-disk evidence becomes inconsistent
  const path = join(fixture.root, "journal.json");
  writeFileSync(path, readFileSync(path, "utf8").replace("first", "other"));
  // then: neither inspection nor advancement trusts the damaged observation
  expect(() => loadSnapshot(fixture.root)).toThrow();
  expect(() =>
    saveSnapshot(fixture.root, { version: 2, record: "next" }),
  ).toThrow();
});
