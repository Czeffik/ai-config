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
    expect(
      reconcileCommit({
        intent,
        observed: {
          commit: "commit",
          parents: ["parent"],
          tree: "tree",
          clean: true,
        },
      }).kind,
    ).toBe("record");
    for (const observed of [
      {
        commit: "commit",
        parents: ["parent", "other"],
        tree: "tree",
        clean: true,
      },
      { commit: "commit", parents: ["parent"], tree: "other", clean: true },
      { commit: "commit", parents: ["parent"], tree: "tree", clean: false },
      { commit: "other", parents: ["parent"], tree: "tree", clean: true },
    ])
      expect(reconcileCommit({ intent, observed }).kind).toBe("pause");
  });
});
