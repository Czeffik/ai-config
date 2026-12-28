import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { verifiedHunks } from "../../../src/domain/review/history/hunks.js";
import {
  compareSnapshots,
  createSnapshot,
} from "../../../src/domain/review/history/snapshots.js";
import {
  reviewDiff,
  sha256,
} from "../../../src/infrastructure/review-history/diff.js";
import {
  historyFixture,
  snapshotInput,
  source,
} from "../../fixtures/review-history/workspace.js";

test.for(["flat", "nested"])(
  "pins complete %s workspace evidence and preserves the cumulative Git patch",
  (layout, context) => {
    // Given a clean Git checkout and an immutable base snapshot
    const { workspace, production, checks, repo, git } = historyFixture(
      context,
      layout,
    );
    const index = readFileSync(join(repo, ".git/index"));
    const before = workspace.historyObservation();
    expect(before.kind).toBe("observed");
    if (before.kind !== "observed") return;
    const input = snapshotInput(before.pin, before.files);
    const baseline = createSnapshot(input, sha256);
    expect(baseline.kind).toBe("snapshot");
    if (baseline.kind !== "snapshot") return;

    // When the authorized workspace adapter modifies and adds Java without staging
    const added = production.replace("Counter", "Reset");
    const update = source.replace("return 1", "return 2");
    workspace.apply([
      { path: added, content: "class Reset {}\n" },
      { path: production, content: update },
    ]);
    const after = workspace.historyObservation();

    // Then evidence preserves modes, contract files, sorted Git rows and unstaged changes
    expect(after).toMatchObject({
      kind: "observed",
      pin: before.pin,
      status: [
        { code: " M", path: production, expected: true },
        { code: "??", path: added, expected: true },
      ],
      files: expect.arrayContaining([
        { path: production, mode: 0o644, tracked: true, content: update },
        {
          path: added,
          mode: 0o644,
          tracked: false,
          content: "class Reset {}\n",
        },
        {
          path: checks,
          tracked: true,
          content: "class Checks {}\n",
          mode: 0o644,
        },
      ]),
    });
    expect(workspace.diff()).toContain(`--- /dev/null\n+++ b/${added}`);
    expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
    expect(git("diff", "--cached")).toBe("");
    if (after.kind !== "observed") return;
    const candidate = createSnapshot(
      {
        ...input,
        baselineRef: baseline.snapshot.ref,
        files: after.files,
        plan: { plan: "One" },
      },
      sha256,
    );
    expect(candidate.kind).toBe("snapshot");
    if (candidate.kind !== "snapshot") return;
    const comparison = compareSnapshots({
      baseline: baseline.snapshot,
      previous: null,
      current: candidate.snapshot,
    });
    expect(comparison.kind).toBe("compared");
    if (comparison.kind !== "compared") return;
    expect(verifiedHunks(comparison.delta.files, reviewDiff)).toEqual([
      {
        path: production,
        beforeLine: 1,
        before: source,
        afterLine: 1,
        after: update,
      },
      {
        path: added,
        beforeLine: 1,
        before: "",
        afterLine: 1,
        after: "class Reset {}\n",
      },
    ]);
  },
);

test("refuses the complete dirty inventory before reading unexpected contents or editing", (context) => {
  // Given an external deletion, a staged file, ignored content and a credential-like untracked name
  const { workspace, production, repo, git, write } = historyFixture(context);
  const unsafe = `ghp_${"a".repeat(36)}`;
  unlinkSync(join(repo, production));
  write("extra.txt", "unexpected contents");
  git("add", "extra.txt");
  write("ignored.txt", "ignored contents");
  write(unsafe, Buffer.from([255]));

  // When the workflow requests an observation or attempts an edit
  const observed = workspace.historyObservation();
  expect(() =>
    workspace.apply([{ path: production, content: source }]),
  ).toThrow();

  // Then diagnostic rows account for all changes without disclosing unsafe names or contents
  expect(observed).toEqual({
    kind: "refused",
    reason: "checkout-pin-mismatch",
    status: [
      { code: "A ", path: "extra.txt", expected: false },
      { code: "!!", path: "ignored.txt", expected: false },
      { code: " D", path: production, expected: false },
      { code: "??", path: null, expected: false },
    ],
  });
  expect(JSON.stringify(observed)).not.toContain(unsafe);
  expect(git("diff", "--cached", "--name-only")).toBe("extra.txt\n");
});

test("rejects branch drift even when files and status are identical", (context) => {
  // Given a pinned clean checkout
  const { workspace, git } = historyFixture(context);
  // When an external Git command changes only the branch
  git("switch", "-c", "foreign");
  // Then there is no verified candidate
  expect(workspace.historyObservation()).toEqual({
    kind: "refused",
    reason: "checkout-pin-mismatch",
    status: [],
  });
});

test("verifies a genuine no-edit comparison and preserves deletions in supplied immutable copies", (context) => {
  // Given independently captured contents with a final line missing its newline
  const { workspace, production } = historyFixture(context);
  const observed = workspace.historyObservation();
  expect(observed.kind).toBe("observed");
  if (observed.kind !== "observed") return;
  const input = snapshotInput(observed.pin, observed.files);
  const baseline = createSnapshot(input, sha256);
  expect(baseline.kind).toBe("snapshot");
  if (baseline.kind !== "snapshot") return;
  const draft = { ...input, baselineRef: baseline.snapshot.ref, plan: "Draft" };
  const unchanged = createSnapshot(draft, sha256);
  const changed = createSnapshot(
    {
      ...draft,
      files: [
        ...draft.files.filter(({ path }) => path !== production),
        {
          path: "src/Reset.java",
          tracked: false,
          mode: 0o644,
          content: "class Reset {}",
        },
      ],
    },
    sha256,
  );
  expect(unchanged.kind).toBe("snapshot");
  expect(changed.kind).toBe("snapshot");
  if (unchanged.kind !== "snapshot" || changed.kind !== "snapshot") return;

  // When comparisons run on the immutable copies
  const none = compareSnapshots({
    baseline: baseline.snapshot,
    previous: null,
    current: unchanged.snapshot,
  });
  const delta = compareSnapshots({
    baseline: baseline.snapshot,
    previous: null,
    current: changed.snapshot,
  });

  // Then no files change in the first case, and the second reconstructs both sides without editing Git
  expect(none).toMatchObject({ kind: "compared", delta: { files: [] } });
  expect(delta.kind).toBe("compared");
  if (delta.kind !== "compared") return;
  expect(verifiedHunks(delta.delta.files, reviewDiff)).toEqual([
    {
      path: production,
      beforeLine: 1,
      before: source,
      afterLine: 1,
      after: "",
    },
    {
      path: "src/Reset.java",
      beforeLine: 1,
      before: "",
      afterLine: 1,
      after: "class Reset {}",
    },
  ]);
  expect(workspace.changed()).toEqual([]);
});
