import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const fixtureRoot = resolve("../tests/runner-contract");
const readJson = (name: string) =>
  JSON.parse(readFileSync(resolve(fixtureRoot, name), "utf8"));

describe("pinned legacy evidence", () => {
  it("keeps the approved fixture bytes tied to the legacy revision", () => {
    // given: the recorded synthetic legacy manifest
    const manifest = readJson("manifest.json") as {
      revision: string;
      fixtures: { file: string; sha256: string }[];
    };
    // when: fixture bytes are hashed independently
    // then: every digest and the source revision match
    expect(manifest.revision).toBe("86a64f09254a415a2f90b835dcef5b4f2af6acbe");
    expect(manifest.fixtures.length).toBeGreaterThan(0);
    for (const fixture of manifest.fixtures)
      expect(
        createHash("sha256")
          .update(readFileSync(resolve(fixtureRoot, fixture.file)))
          .digest("hex"),
      ).toBe(fixture.sha256);
  });
  it("retains the observed atomic rollback without claiming a new store exists", () => {
    // given: the pinned interrupted legacy write observation
    const observed = readJson("interruption.json") as {
      state_before: unknown;
      state_after: unknown;
      events_before: unknown;
      events_after: unknown;
      snapshot_table_exists: boolean;
    };
    // when: the before and after observations are compared
    // then: the failed write left state and events unchanged
    expect(observed.state_after).toEqual(observed.state_before);
    expect(observed.events_after).toEqual(observed.events_before);
    expect(observed.snapshot_table_exists).toBe(false);
  });
});
