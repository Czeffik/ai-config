import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { gitFixture, traceInventory } from "./fixtures.js";

it("observes the owned checkout with one private read per Git inventory", async () => {
  // given: an approved integration checkout and a trace of its Git reads
  using f = gitFixture();
  const task = f.claim("one", "integration");
  f.approveIntegration("create", task);
  await f.adapter().create("create", task, "integration");
  const { git, inventory } = traceInventory(f);

  // when: the adapter verifies the checkout
  const observed = git.observeTask(task);

  // then: the head and tree match and no inventory needed a second process
  expect(observed).toEqual({
    head: f.head,
    ref: task.ref,
    tree: f.git("rev-parse", "HEAD^{tree}"),
  });
  expect(inventory().sort()).toEqual(
    ["ls-files", "ls-tree"].map((command) => command + "\t" + f.privateRoot),
  );

  // when: a worker changes an unstaged file without moving HEAD
  writeFileSync(join(task.path, "shared"), "foreign content\n");

  // then: a new observation reads the physical checkout again
  expect(() => git.observeTask(task)).toThrow(/Worktree contains/);
  expect(f.git("rev-parse", task.ref)).toBe(f.head);
});

it("rejects hidden flags and mismatched stage, mode, path and blob on the same task HEAD", async () => {
  // given: one clean checkout whose direct ref and files stay unchanged
  using f = gitFixture();
  const task = f.claim("one", "integration");
  const git = f.adapter();
  f.approveIntegration("create", task);
  await git.create("create", task, "integration");
  const update = (...args: string[]) =>
    f.gitAt(task.path, "update-index", ...args);
  const observe = () => git.observeTask(task);
  const error = /Git index differs/;
  const blob = f.git("rev-parse", "HEAD:shared");
  expect(observe().head).toBe(f.head);

  // when: the index conceals changes to an otherwise correct entry
  update("--assume-unchanged", "shared");
  // then: an assume-unchanged entry rejects
  expect(observe).toThrow(error);

  // when: only the skip-worktree flag remains
  update("--no-assume-unchanged", "shared");
  update("--skip-worktree", "shared");
  // then: the skipped path still rejects
  expect(observe).toThrow(error);

  // when: all flags are clean but the mode differs
  update("--no-skip-worktree", "shared");
  update("--chmod=+x", "shared");
  // then: a correct blob alone cannot authorize an executable
  expect(observe).toThrow(error);

  // when: a different blob is staged with the correct mode
  update("--cacheinfo", `100644,${f.git("rev-parse", "HEAD:src2")},shared`);
  // then: the object identity mismatch rejects
  expect(observe).toThrow(error);

  // when: the path disappears from the index
  update("--force-remove", "shared");
  // then: the missing path rejects
  expect(observe).toThrow(error);

  // when: the correct blob returns in an unresolved stage
  f.invoke(
    task.path,
    ["update-index", "--index-info"],
    `100644 ${blob} 2\tshared\n`,
  );
  // then: only a resolved stage-zero entry can match
  expect(observe).toThrow(error);

  // when: Git restores the exact original index
  f.gitAt(task.path, "read-tree", "--reset", f.head);
  // then: a fresh observation succeeds and the registered ref never moved
  expect(observe().head).toBe(f.head);
  expect(f.git("rev-parse", task.ref)).toBe(f.head);
});

it("materializes an empty tree and rejects a commit in place of its tree", () => {
  // given: an empty tree with no blobs to read
  using f = gitFixture();
  const git = f.adapter();
  const tree = f.invoke(f.repository, ["mktree"], "");

  // when: materializing an exact tree with no contents
  const path = git.materialize(tree);

  // then: the view is empty and an object that merely resolves to a tree is refused
  expect(readdirSync(path)).toEqual([]);
  expect(() => git.materialize(f.head)).toThrow(/exact tree/);
});

it("refuses a blob in place of a baseline before reserving creation", async () => {
  // given: an existing object that cannot resolve to a tree
  using f = gitFixture();
  const worker = {
    ...f.claim("one", "worker"),
    head: f.git("rev-parse", "HEAD:shared"),
  };
  f.claims.set(worker.id, worker);

  // when: the adapter tries to resolve the baseline
  await expect(f.adapter().create("create", worker, "worker")).rejects.toThrow(
    /exact tree/,
  );

  // then: no worktree was reserved or created
  expect(f.intents).toEqual([]);
  expect(f.git("branch", "--list")).toBe("* main");
});
