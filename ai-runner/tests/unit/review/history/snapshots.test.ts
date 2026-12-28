import { describe, expect, it } from "vitest";
import {
  compareSnapshots,
  createSnapshot,
  historyLimits,
  verifySnapshot,
} from "../../../../src/domain/review/history/snapshots.js";
import { file, sha256, snapshot, snapshotInput } from "./snapshot-fixture.js";
import { scope } from "./wallet-fixture.js";

describe("reviewed snapshots", () => {
  it("uses path order, file mode and exact UTF-8 bytes for immutable identity", () => {
    // given: two paths in an intentionally unsorted observation
    const input = snapshotInput({
      files: [file("src/Z.java", "λ\r\n"), file("src/A.java", "a\\0b")],
    });
    const original = snapshot(input);

    // when: order or observations change
    const reordered = snapshot({ ...input, files: [...input.files].reverse() });
    const lf = snapshot({
      ...input,
      files: [file("src/Z.java", "λ\n"), file("src/A.java", "a\\0b")],
    });
    const executable = snapshot({
      ...input,
      files: [
        file("src/Z.java", "λ\r\n", true, 0o755),
        file("src/A.java", "a\\0b"),
      ],
    });
    const reparented = snapshot({
      ...input,
      parentRef: original.ref,
      baselineRef: original.ref,
    });

    // then: only ordering is irrelevant and mutations of a persisted record are detected
    expect(reordered).toEqual(original);
    expect(
      new Set([original.ref, lf.ref, executable.ref, reparented.ref]).size,
    ).toBe(4);
    expect(Object.isFrozen(original.files[0])).toBe(true);
    expect(verifySnapshot({ ...original, files: lf.files }, sha256)).toEqual({
      kind: "refused",
      reason: "snapshot-reference-mismatch",
    });
  });

  it("identifies each change in both directions and keeps cumulative evidence separate", () => {
    // given: baseline, reviewed candidate and correction with a reverted file and a move
    const baseline = snapshot({
      files: [
        file("src/Delete.java", "delete"),
        file("src/Move.java", "move"),
        file("src/Mode.java", "mode"),
        file("src/Modify.java", "first"),
        file("src/Revert.java", "before"),
      ],
    });
    const first = snapshot({
      baselineRef: baseline.ref,
      files: baseline.files.map((entry) =>
        entry.path === "src/Revert.java"
          ? { ...entry, content: "intermediate" }
          : entry,
      ),
    });
    const second = snapshot({
      baselineRef: baseline.ref,
      parentRef: first.ref,
      files: [
        file("src/Added.java", "new", false),
        file("src/Renamed.java", "move", false),
        file("src/Mode.java", "mode", true, 0o755),
        file("src/Modify.java", "second"),
        file("src/Revert.java", "before"),
      ],
    });

    // when: all paths are considered against both predecessors
    const result = compareSnapshots({
      baseline,
      previous: first,
      current: second,
    });
    expect(result.kind).toBe("compared");
    if (result.kind !== "compared") throw Error(result.reason);

    // then: a move has observable source and destination and the revert is an actual edit
    expect(result.delta.files.map(({ path, kind }) => [path, kind])).toEqual([
      ["src/Added.java", "added"],
      ["src/Delete.java", "deleted"],
      ["src/Mode.java", "mode-only"],
      ["src/Modify.java", "modified"],
      ["src/Move.java", "deleted"],
      ["src/Renamed.java", "added"],
      ["src/Revert.java", "modified"],
    ]);
    expect(result.delta.files[0]?.after?.tracked).toBe(false);
    expect(result.cumulative.files.map(({ path }) => path)).not.toContain(
      "src/Revert.java",
    );
    const same = snapshot({ ...second, parentRef: second.ref });
    expect(
      compareSnapshots({ baseline, previous: second, current: same }),
    ).toMatchObject({
      kind: "compared",
      delta: { files: [], planChanged: false },
    });
  });

  it("preserves rejected plan v1 exactly when comparing it with v2", () => {
    // given: v1 remains in the history while v2 changes criteria, scope and ordered tasks
    const planScope = { ...scope, artifact: "plan" as const };
    const plan1 = {
      acceptanceCriteria: ["one"],
      tasks: [{ id: "first" }, { id: "second" }],
    };
    const plan2 = {
      tasks: [{ id: "second" }, { id: "first" }],
      acceptanceCriteria: ["two"],
    };
    const baseline = snapshot({ scope: planScope, approvedPlanRef: null });
    const first = snapshot({
      scope: planScope,
      baselineRef: baseline.ref,
      plan: plan1,
      approvedPlanRef: null,
    });
    const second = snapshot({
      scope: { ...planScope, criteria: ["two"] },
      baselineRef: baseline.ref,
      parentRef: first.ref,
      plan: plan2,
      approvedPlanRef: null,
    });
    const reorderedKeys = snapshot({
      ...first,
      plan: {
        tasks: plan1.tasks,
        acceptanceCriteria: plan1.acceptanceCriteria,
      },
    });

    // when: v1 and v2 are compared
    const comparison = compareSnapshots({
      baseline,
      previous: first,
      current: second,
    });

    // then: key order canonicalizes, array order is meaningful and both plans remain available
    expect(reorderedKeys).toEqual(first);
    expect(first.plan).toEqual(plan1);
    expect(second.plan).toEqual(plan2);
    expect(first.ref).not.toEqual(second.ref);
    expect(comparison).toMatchObject({
      kind: "compared",
      delta: { planChanged: true },
    });
  });

  it.each([
    { path: "../Private.java", content: "", reason: "invalid-snapshot" },
    { path: "src/Counter.java", content: "a\0b", reason: "invalid-snapshot" },
    { path: "src/Counter.java", content: "\ud800", reason: "invalid-snapshot" },
    {
      path: "src/Counter.java",
      content: "password=not-for-review",
      reason: "unsafe-evidence",
    },
    {
      path: "src/Counter.java",
      content: "λ".repeat(historyLimits.file / 2 + 1),
      reason: "snapshot-bound-exceeded",
    },
  ])(
    "refuses unsupported or oversized observations ($reason)",
    ({ path, content, reason }) => {
      // given: a supplied path and content
      const input = snapshotInput({ files: [file(path, content)] });
      // when/then: no usable snapshot is produced
      expect(createSnapshot(input, sha256)).toEqual({
        kind: "refused",
        reason,
      });
    },
  );

  it("accepts files and inventories exactly at the original bounds", () => {
    // given: UTF-8 files exactly at the file and total context limits
    const filled = "λ".repeat(historyLimits.file / 2);
    const files = Array.from({ length: historyLimits.files }, (_, i) =>
      file(
        `src/F${i}.java`,
        i < historyLimits.context / historyLimits.file ? filled : "",
      ),
    );
    // when/then: max is inclusive, one more byte or entry is refused
    expect(createSnapshot(snapshotInput({ files }), sha256).kind).toBe(
      "snapshot",
    );
    expect(
      createSnapshot(
        snapshotInput({
          files: [...files.slice(0, -1), file("src/Extra.java", "a")],
        }),
        sha256,
      ),
    ).toEqual({ kind: "refused", reason: "snapshot-bound-exceeded" });
    expect(
      createSnapshot(
        snapshotInput({ files: [...files, file("src/Extra.java", "")] }),
        sha256,
      ),
    ).toEqual({ kind: "refused", reason: "snapshot-bound-exceeded" });
  });
});
