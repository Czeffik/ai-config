import { createHash } from "node:crypto";
import {
  createSnapshot,
  type SnapshotInput,
} from "../../../../src/domain/review/history/snapshots.js";
import { scope } from "./wallet-fixture.js";

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
export const pin = {
  head: "a".repeat(40),
  branch: "refs/heads/fixture",
  index: "b".repeat(64),
};
export const file = (
  path: string,
  content: string,
  tracked = true,
  mode = 0o644,
) => ({ path, content, tracked, mode });
export function snapshotInput(
  overrides: Partial<SnapshotInput> = {},
): SnapshotInput {
  return {
    scope,
    pin,
    baselineRef: null,
    parentRef: null,
    approvedPlanRef: "sha256:" + "c".repeat(64),
    recipe: "Run the fixture assertions.",
    files: [file("src/Counter.java", "return 1;\n")],
    plan: null,
    ...overrides,
  };
}
export function snapshot(overrides: Partial<SnapshotInput> = {}) {
  const result = createSnapshot(snapshotInput(overrides), sha256);
  if (result.kind !== "snapshot") throw Error(result.reason);
  return result.snapshot;
}
