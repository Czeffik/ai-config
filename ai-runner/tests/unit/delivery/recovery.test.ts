import { describe, expect, it } from "vitest";
import { reconcileCommit } from "../../../src/domain/delivery/recovery.js";
const intent = {
  runId: "run",
  planRef: "plan",
  expectedParent: "parent",
  expectedTree: "tree",
  expectedCommit: "commit",
};
describe("interrupted commit recovery", () => {
  it("recognizes only the intended clean direct child", () => {
    // given: a clean observation of the intended parent, tree and commit
    const exact = {
      commit: "commit",
      parents: ["parent"],
      tree: "tree",
      clean: true,
    };
    // when: reconciling the observed commit with its durable intent
    const result = reconcileCommit({ intent, observed: exact });
    // then: only the exact clean direct child may be recorded
    expect(result).toEqual({ kind: "record", commit: "commit" });
    for (const observed of [
      { ...exact, parents: ["other"] },
      { ...exact, parents: ["parent", "other"] },
      { ...exact, tree: "other" },
      { ...exact, clean: false },
      { ...exact, commit: "other" },
    ])
      expect(
        reconcileCommit({ intent, observed }),
        JSON.stringify(observed),
      ).toEqual({ kind: "pause" });
  });
});
