import { expect, it, vi } from "vitest";
import { GitSession } from "../../../src/infrastructure/git/repository.js";
import { LocalTargetSync } from "../../../src/infrastructure/target-sync/git.js";
import { syncRepository } from "../../fixtures/target-sync/repository.js";
import { syncRoots } from "./fixtures.js";

it("previews a clean merge from exact local refs without changing either checkout", async () => {
  // given: independent task and main changes
  using owned = syncRoots();
  const fixture = await syncRepository(owned.roots);
  const git = new LocalTargetSync(fixture.options);
  const { integration, binding } = fixture;

  // when: previewing the pinned heads
  const observed = git.preview(integration, binding, 3);

  // then: both changes are in the tree and neither ref is moved
  expect(observed.ancestors).toEqual({
    base: fixture.head,
    taskHead: binding.taskHead,
    mainTip: binding.mainTip,
  });
  if (observed.preview.kind !== "clean") throw Error("Expected clean preview");
  const { tree } = observed.preview;
  expect(fixture.git("show", `${tree}:src/file`)).toBe("retain task behavior");
  expect(fixture.git("show", `${tree}:main-only`)).toBe("main inventory");
  expect(fixture.git("rev-parse", integration.ref)).toBe(binding.taskHead);
  expect(fixture.git("rev-parse", "main")).toBe(binding.mainTip);
  expect(fixture.git("status", "--porcelain")).toBe("");
  expect(fixture.gitAt(integration.path, "status", "--porcelain")).toBe("");
});

it("observes exact ordered conflicted history and limits an isolated edit to the unmerged path", async () => {
  // given: two edits to the same regular text file and a separate main addition
  using owned = syncRoots();
  const fixture = await syncRepository(owned.roots, "conflict");
  const git = new LocalTargetSync(fixture.options);
  const { integration, binding } = fixture;

  // when: previewing and applying a proposal that retains both behaviors
  const { preview } = git.preview(integration, binding, 3);
  if (preview.kind !== "conflict") throw Error("Expected conflicted preview");
  const packet = {
    version: 1 as const,
    planRef: integration.planRef,
    taskHead: binding.taskHead,
    mainTip: binding.mainTip,
    base: preview.base,
    scope: ["src/**"],
    intent: "Retain both supported behaviors",
    hunks: preview.hunks,
    targetHistory: preview.targetHistory,
  };
  const result = git.resolve(integration, binding, packet, [
    {
      operation: "replace",
      path: "src/file",
      content: "retain task behavior\nretain main behavior\n",
    },
  ]);

  // then: the new isolated Git tree preserves both sides and the separate addition
  expect(preview.ambiguous).toBe(false);
  expect(preview.targetHistory).toEqual([fixture.mainOnly, binding.mainTip]);
  expect(
    git.history(integration, binding, packet).map(({ commit }) => commit),
  ).toEqual(preview.targetHistory);
  expect(result.changedPaths).toEqual(["src/file"]);
  expect(result.unresolvedPaths).toEqual([]);
  expect(fixture.git("show", `${result.tree}:src/file`)).toBe(
    "retain task behavior\nretain main behavior",
  );
  expect(fixture.git("show", `${result.tree}:main-only`)).toBe(
    "main inventory",
  );
  expect(fixture.git("rev-parse", integration.ref)).toBe(binding.taskHead);
  expect(fixture.git("rev-parse", "main")).toBe(binding.mainTip);
  expect(() =>
    git.resolve(integration, binding, packet, [
      {
        operation: "replace",
        path: "main-only",
        content: "lost main inventory",
      },
    ]),
  ).toThrow();
});

it.each(["forward", "forked"])(
  "revalidates owned main advancement when the tip moves during its proof (%s)",
  async (lineage) => {
    // given: main has advanced and will move again as the adapter proves ancestry
    using owned = syncRoots();
    const fixture = await syncRepository(owned.roots);
    const { integration, binding } = fixture;
    const git = new LocalTargetSync(fixture.options);
    const observed = fixture.moveMain();
    const later = fixture.git(
      "commit-tree",
      fixture.git("rev-parse", "main^{tree}"),
      "-p",
      lineage === "forward" ? observed : binding.mainTip,
      "-m",
      "Move main during ancestry proof",
    );
    const operate = GitSession.prototype.operate;
    let changed = false;
    const spy = vi
      .spyOn(GitSession.prototype, "operate")
      .mockImplementation(function (this: GitSession, args, options) {
        const result = operate.call(this, args, options);
        if (
          !changed &&
          args[0] === "merge-base" &&
          args[1] === "--is-ancestor" &&
          args[3] === observed
        ) {
          fixture.git("update-ref", binding.mainRef, later, observed);
          changed = true;
        }
        return result;
      });

    // when: the first ancestry check completes against the superseded tip
    try {
      const advanced = git.advancedMain(integration, binding);

      // then: only a continuous advance can produce a fresh observation
      expect(changed).toBe(true);
      if (lineage === "forward")
        expect(advanced).toMatchObject({ mainTip: later });
      else expect(advanced).toBeNull();
      expect(fixture.git("rev-parse", binding.mainRef)).toBe(later);
      expect(fixture.git("rev-parse", integration.ref)).toBe(binding.taskHead);
    } finally {
      spy.mockRestore();
    }
  },
  10_000,
);

it("holds an unsupported binary conflict and rejects a superseded main pin", async () => {
  // given: a binary conflict Git cannot represent as textual evidence
  using owned = syncRoots();
  const fixture = await syncRepository(owned.roots, "binary");
  const git = new LocalTargetSync(fixture.options);

  // when: inspecting this conflict and then observing a further advance
  const observed = git.preview(fixture.integration, fixture.binding, 3);
  const later = fixture.moveMain();

  // then: there is no resolver packet for the unsupported conflict
  expect(observed.preview).toMatchObject({ kind: "conflict", ambiguous: true });
  expect(() => git.preview(fixture.integration, fixture.binding, 4)).toThrow();
  expect(fixture.git("rev-parse", fixture.integration.ref)).toBe(
    fixture.binding.taskHead,
  );
  expect(fixture.git("rev-parse", "main")).toBe(later);
});

it("holds custom Git conflict marker sizes before opening a resolver attempt", async () => {
  // given: the conflicting text path uses twelve-character Git markers
  using owned = syncRoots();
  const fixture = await syncRepository(owned.roots, "wide-conflict");
  const { integration, binding } = fixture;
  const git = new LocalTargetSync(fixture.options);

  // when: previewing the pinned merge
  const preview = () => git.preview(integration, binding, 3);

  // then: this unsupported attribute requires manual inspection
  expect(
    fixture.gitAt(
      integration.path,
      "check-attr",
      "conflict-marker-size",
      "--",
      "src/file",
    ),
  ).toBe("src/file: conflict-marker-size: 12");
  expect(preview).toThrow(
    "Custom Git merge attributes require manual inspection",
  );
  expect(fixture.git("rev-parse", integration.ref)).toBe(binding.taskHead);
  expect(fixture.git("rev-parse", "main")).toBe(binding.mainTip);
});
