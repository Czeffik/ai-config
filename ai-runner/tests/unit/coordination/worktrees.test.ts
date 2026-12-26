import {
  authors,
  codeReviewLookup,
  digest,
  h0,
  integrationLookup,
  reviewed,
  scheduling,
  workflowFixture,
} from "../delivery/fixtures.js";
import { expect, it } from "vitest";
import {
  decideWorktree,
  inspectGuardedCommit,
  pathsWithinScope,
} from "../../../src/domain/coordination/worktrees.js";

const owner = { runId: "run", planRef: "plan", repository: "/repo" };
const tree = {
  ...owner,
  id: "view",
  claimId: "claim",
  generation: 1,
  attemptId: "attempt",
  path: "/workers/run/view",
  ref: "refs/heads/codex/view",
  head: "a".repeat(40),
  access: "write" as const,
};
const inventory = {
  root: "/workers",
  gitCommonDirectory: "/repo/.git",
  taskRef: "refs/heads/task",
  worktrees: [],
  version: 2,
  reserved: tree,
  custody: { path: null, ref: null },
  effectSlot: null,
};
const snapshot = {
  kind: "linked" as const,
  worktree: tree,
  canonicalPath: tree.path,
  gitCommonDirectory: inventory.gitCommonDirectory,
  worker: "stopped" as const,
  dirtyPaths: [],
  unsafePaths: [],
};

it("honors exact files, segment globs and recursive scopes", () => {
  // given: approved paths and every endpoint of a proposed change
  const scope = ["README.md", "src/*.ts", "docs/**"];
  // when: checking the changed paths
  expect(
    pathsWithinScope(scope, ["README.md", "src/a.ts", "docs/one/two"]),
  ).toBe(true);
  // then: sibling trees, traversals and omitted scope cannot be written
  for (const path of [
    "README.md.bak",
    "src/nested/a.ts",
    "docs2/a",
    "docs/../other",
    ".git/config",
  ])
    expect(pathsWithinScope(scope, [path])).toBe(false);
});

it("materializes an exact reserved path and isolates each linked worktree", () => {
  // given: an independently observed unused path and a durable claim
  const command = {
    kind: "materialize" as const,
    owner,
    expectedVersion: 2,
    reservationId: "create",
    worktree: tree,
    observed: { kind: "absent" as const, canonicalPath: tree.path },
    proof: null,
  };
  // when: authorizing materialization
  expect(decideWorktree(command, inventory)).toMatchObject({
    kind: "eligible",
    reservation: {
      id: "create",
      target: { kind: "create-worktree", worktree: tree },
    },
  });
  // then: aliased paths and other owners' registered paths or refs are denied
  expect(
    decideWorktree(
      {
        ...command,
        observed: { ...command.observed, canonicalPath: "/other" },
      },
      inventory,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideWorktree(command, {
      ...inventory,
      worktrees: [{ ...tree, runId: "other" }],
    }),
  ).toMatchObject({ kind: "rejected" });
});

it("preserves uncertain, dirty, unrelated or unincorporated worktrees", () => {
  // given: a stopped worker in the exact registered worktree and a trusted release proof
  const proof = {
    kind: "integrated" as const,
    id: "receipt",
    worktree: tree,
    candidate: tree.head,
  };
  const command = {
    kind: "cleanup" as const,
    owner,
    expectedVersion: 2,
    reservationId: "remove",
    worktree: tree,
    observed: snapshot,
    proof,
  };
  const holder = {
    worktree: tree,
    gitCommonDirectory: inventory.gitCommonDirectory,
    state: "linked" as const,
  };
  const facts = {
    ...inventory,
    worktrees: [tree],
    release: proof,
    custody: { path: holder, ref: holder },
  };
  // when: cleaning up an incorporated and clean worktree
  expect(decideWorktree(command, facts)).toMatchObject({
    kind: "eligible",
    reservation: { target: { kind: "remove-worktree", worktree: tree } },
  });
  // then: missing exact receipt, running worker, dirty files or unsafe resolved paths cannot be removed
  expect(decideWorktree(command, { ...facts, release: null })).toMatchObject({
    kind: "preserved",
  });
  for (const observed of [
    { ...snapshot, worker: "unknown" as const },
    { ...snapshot, dirtyPaths: ["keep"] },
    { ...snapshot, unsafePaths: ["symlink"] },
    { ...snapshot, worktree: { ...tree, runId: "other" } },
  ])
    expect(decideWorktree({ ...command, observed }, facts)).toMatchObject({
      kind: "preserved",
    });
});

it("guards one exact card commit with the F3b review, parent, tree and worktree scope", () => {
  // given: a genuine checked and independently reviewed card on the current F3b chain
  const { approved, planRef, input, c, a, hc } = workflowFixture();
  const intent = {
    version: 1,
    runId: "run",
    planRef,
    cardId: "A",
    parent: hc,
    tree: a.candidate,
    commit: a.commit,
    checkReceipts: a.checkBindings,
    reviewReceiptId: a.review.id,
  };
  const command = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    phase: "reviewed",
    observedHead: hc,
    links: [c],
    workerEffects: [],
    integrationId: a.id,
    intent,
    checkReceipts: a.checkReceipts,
    attempts: a.attempts,
    review: a.review,
    correction: null,
    eventId: "event",
  };
  const port = {
    currentSubject: () => reviewed(a.review, "A", hc, a.checkReceipts, "impl"),
    activeEffects: () => [],
    schedule: () => scheduling("reviewed", [], [], [], "A"),
    codeReview: codeReviewLookup(a.review, "A", hc, a.checkReceipts, "impl"),
    contributors: () =>
      authors(planRef, "A", a.review.worker)().map((author) => ({
        ...author,
        role: "implementer",
      })),
    ...integrationLookup(c),
  };
  const worktree = {
    ...tree,
    repository: approved.state.repository,
    planRef,
    attemptId: "impl",
    head: hc,
    ref: a.review.reviewedRef,
  };
  const guard = {
    reservationId: "commit",
    effectSlot: null,
    expectedVersion: 4,
    taskRef: "refs/heads/task",
    taskHead: hc,
    resultTree: a.candidate,
    allowedPaths: ["src/**"],
    worktree,
    gitCommonDirectory: "/fixture/repo/.git",
    observation: {
      ...snapshot,
      worktree,
      canonicalPath: worktree.path,
      gitCommonDirectory: "/fixture/repo/.git",
      dirtyPaths: ["src/edit.ts"],
    },
  };
  // when: inspecting the exact scoped update
  expect(inspectGuardedCommit(command, guard, port)).toMatchObject({
    kind: "eligible",
    update: {
      ref: guard.taskRef,
      parents: [hc],
      tree: a.candidate,
      commit: a.commit,
      mainTip: null,
    },
  });
  const bareRef = a.review.reviewedRef.replace(/^refs\/heads\//, "");
  const review = { ...a.review, reviewedRef: bareRef };
  const fullWorktree = { ...worktree, ref: `refs/heads/${bareRef}` };
  const exactGuard = {
    ...guard,
    worktree: fullWorktree,
    observation: { ...guard.observation, worktree: fullWorktree },
  };
  const exactPort = {
    ...port,
    currentSubject: () => reviewed(review, "A", hc, a.checkReceipts, "impl"),
    codeReview: codeReviewLookup(review, "A", hc, a.checkReceipts, "impl"),
  };
  // and: the same branch can have the short review name and full custody ref
  expect(
    inspectGuardedCommit({ ...command, review }, exactGuard, exactPort),
  ).toMatchObject({
    kind: "eligible",
    guard: { worktree: { ref: fullWorktree.ref } },
  });
  const unrelated = { ...fullWorktree, ref: `refs/tags/${bareRef}` };
  expect(
    inspectGuardedCommit(
      { ...command, review },
      {
        ...exactGuard,
        worktree: unrelated,
        observation: { ...exactGuard.observation, worktree: unrelated },
      },
      exactPort,
    ),
  ).toMatchObject({ kind: "rejected" });
  // then: stale task refs, self review, foreign repositories and outside edits cannot reserve an effect
  expect(
    inspectGuardedCommit(command, { ...guard, taskHead: h0 }, port),
  ).toMatchObject({ kind: "rejected" });
  expect(
    inspectGuardedCommit(
      { ...command, review: { ...a.review, reviewer: a.review.worker } },
      guard,
      port,
    ),
  ).toMatchObject({ kind: "rejected" });
  for (const observed of [
    { ...guard.observation, dirtyPaths: ["elsewhere/f"] },
    { ...guard.observation, gitCommonDirectory: "/other/.git" },
  ])
    expect(
      inspectGuardedCommit(command, { ...guard, observation: observed }, port),
    ).toMatchObject({ kind: "rejected" });
});

it("rejects a file replacing the root of a recursive directory scope", () => {
  expect(pathsWithinScope(["docs/**"], ["docs"])).toBe(false);
});

it("a second creation cannot reserve an already reserved linked worktree", () => {
  const materialize = {
    kind: "materialize" as const,
    owner,
    expectedVersion: 2,
    reservationId: "first-create",
    worktree: tree,
    observed: { kind: "absent" as const, canonicalPath: tree.path },
    proof: null,
  };
  const first = decideWorktree(materialize, { ...inventory, effectSlot: null });
  if (first.kind !== "eligible") throw Error("first effect");
  expect(
    decideWorktree(
      { ...materialize, expectedVersion: 3, reservationId: "second-create" },
      {
        ...inventory,
        version: 3,
        effectSlot: { reservation: first.reservation, state: "reserved" },
      },
    ),
  ).toMatchObject({ kind: "rejected" });
  const next = {
    ...materialize,
    expectedVersion: 3,
    reservationId: "second-create",
    retryId: "retry",
  };
  const effectSlot = {
    reservation: first.reservation,
    state: "verified-absent" as const,
  };
  const retry = {
    id: "retry",
    previousReservationId: "first-create",
    nextReservationId: "second-create",
  };
  expect(
    decideWorktree(next, { ...inventory, version: 3, effectSlot }),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideWorktree(next, { ...inventory, version: 3, effectSlot, retry }),
  ).toMatchObject({ kind: "eligible" });
});

it("denies path and repo/ref aliases of a pending registration across owners and generations", () => {
  // given: another run already acquired both custody indexes while physical creation is pending
  const holder = {
    worktree: tree,
    gitCommonDirectory: inventory.gitCommonDirectory,
    state: "pending" as const,
  };
  const alias = {
    ...tree,
    runId: "other",
    id: "alias",
    claimId: "other-claim",
    generation: 2,
    attemptId: "other-attempt",
  };
  const request = {
    kind: "materialize" as const,
    owner: { ...owner, runId: alias.runId },
    expectedVersion: 2,
    reservationId: "create-alias",
    worktree: alias,
    observed: { kind: "absent" as const, canonicalPath: alias.path },
    proof: null,
  };
  // when: requesting either occupied resource independently
  for (const [w, custody] of [
    [
      { ...alias, ref: "refs/heads/codex/other" },
      { path: holder, ref: null },
    ],
    [
      { ...alias, path: "/workers/other/view" },
      { path: null, ref: holder },
    ],
  ] as const) {
    // then: an unstarted or uncertain external write still holds custody
    expect(
      decideWorktree(
        {
          ...request,
          worktree: w,
          observed: { ...request.observed, canonicalPath: w.path },
        },
        { ...inventory, reserved: w, custody },
      ),
    ).toMatchObject({ kind: "rejected" });
  }
  // and: both keys must be acquired atomically, on a globally resolved path and common Git directory
  const own = decideWorktree(request, {
    ...inventory,
    reserved: alias,
    custody: { path: null, ref: null },
  });
  expect(own).toMatchObject({
    kind: "eligible",
    custodyKeys: [
      ["worktree-path", alias.path],
      ["worktree-ref", inventory.gitCommonDirectory, alias.ref],
    ],
  });
  expect(
    decideWorktree(request, {
      ...inventory,
      reserved: alias,
      custody: { path: { ...holder, state: "uncertain" }, ref: holder },
    }),
  ).toMatchObject({ kind: "preserved" });
});
