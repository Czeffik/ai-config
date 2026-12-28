import { describe, expect, it } from "vitest";
import {
  allocateLocalFeatureBranch,
  decideLocalFeatureAdmission,
  validateLocalFeatureName,
  type LocalFeatureCheckout,
  type LocalFeatureNamespace,
} from "../../src/domain/local-feature.js";

const requested = { type: "feature", description: "add-order-lookup" };
const name = "ai-runner/feature/add-order-lookup";
const ref = `refs/heads/${name}`;
const start = "a".repeat(40);
const worktreePath = "/private/runner/trees/task-1";
const checkout: LocalFeatureCheckout = {
  ownerUid: 501,
  repository: { root: "/project", commonDirectory: "/project/.git" },
  objectFormat: "sha1",
  primary: true,
  safe: true,
  clean: true,
  headRef: "refs/heads/main",
  head: start,
  main: { direct: true, commit: start },
};
const namespace: LocalFeatureNamespace = {
  refs: ["refs/heads/main"],
  paths: ["/project"],
  ambiguous: false,
};
const request = {
  ...requested,
  taskId: "task-1",
  ownerUid: 501,
  worktreePath,
  gitAuthorized: true,
};

describe("local feature branch allocation", () => {
  it.each(["feature", "bugfix", "security", "migration", "refactor", "docs2"])(
    "constructs an exact name and local ref for %s",
    (type) => {
      const expected = `ai-runner/${type}/counter-v2`;
      expect(
        validateLocalFeatureName({ type, description: "counter-v2" }),
      ).toEqual({
        kind: "valid",
        branch: { name: expected, ref: `refs/heads/${expected}` },
      });
    },
  );

  it.each([
    { type: "", description: "add-method" },
    { type: "feat/ure", description: "add-method" },
    { type: "Security", description: "add-method" },
    { type: "2feature", description: "add-method" },
    { type: "feature", description: "valid\n" },
    { type: "feature", description: "a--b" },
    { type: "feature", description: "a-" },
    { type: "feature", description: "add_method" },
    { type: "feature", description: "i̇ssue" },
    { type: "feature", description: "sk-abcdefghijklmnop" },
    { type: "a".repeat(101), description: "add-method" },
    { type: "feature", description: "a".repeat(101) },
  ])("rejects malformed or credential-bearing names", (input) => {
    expect(validateLocalFeatureName(input)).toEqual({
      kind: "rejected",
      reason: "invalid-branch-name",
    });
  });

  it("uses the first free suffix across ref and reservation case aliases", () => {
    expect(
      allocateLocalFeatureBranch(requested, {
        ...namespace,
        refs: [ref.toUpperCase(), `${ref}-2`, `${ref}-4`],
      }),
    ).toMatchObject({
      kind: "allocated",
      branch: { name: `${name}-3`, ref: `${ref}-3` },
    });
  });

  it.each([
    "refs/heads/ai-runner",
    "refs/heads/AI-RUNNER/FEATURE",
    `${ref}/child`,
  ])("rejects a conflicting ref hierarchy for %s", (existing) => {
    expect(
      allocateLocalFeatureBranch(requested, { ...namespace, refs: [existing] }),
    ).toMatchObject({ kind: "rejected", reason: "branch-prefix-conflict" });
  });

  it("rejects ambiguous ownership of the namespace", () => {
    expect(
      allocateLocalFeatureBranch(requested, { ...namespace, ambiguous: true }),
    ).toMatchObject({ kind: "rejected", reason: "ambiguous-namespace" });
  });
});

describe("local feature admission", () => {
  it("pins a clean primary main and returns immutable pending decision states", () => {
    const result = decideLocalFeatureAdmission(request, checkout, namespace);
    expect(result).toEqual({
      kind: "admitted",
      reservation: {
        taskId: "task-1",
        ownerUid: 501,
        repository: checkout.repository,
        worktreePath,
        branch: { name, ref },
        start,
        targetRef: "refs/heads/main",
        targetCommit: start,
        plan: "pending",
        recovery: "clear",
        integration: "pending",
      },
    });
    if (result.kind !== "admitted") throw new Error("Expected admission");
    expect(Object.isFrozen(result.reservation.repository)).toBe(true);
    expect(Object.isFrozen(checkout.repository)).toBe(false);
  });

  it.each([
    [false, 501],
    [true, 502],
  ] as const)(
    "requires local Git authority and the owner UID",
    (gitAuthorized, ownerUid) => {
      expect(
        decideLocalFeatureAdmission(
          { ...request, gitAuthorized, ownerUid },
          checkout,
          namespace,
        ),
      ).toMatchObject({
        kind: "rejected",
        reason: "git-authorization-required",
      });
    },
  );

  it.each<Partial<LocalFeatureCheckout>>([
    { primary: false },
    { objectFormat: "sha256" },
    { clean: false },
    { safe: false },
    { head: null },
    { headRef: null },
    { headRef: "refs/heads/other" },
    { main: null },
    { main: { direct: false, commit: start } },
    { main: { direct: true, commit: "b".repeat(40) } },
  ])("rejects a checkout without a clean direct primary main", (changed) => {
    expect(
      decideLocalFeatureAdmission(
        request,
        { ...checkout, ...changed },
        namespace,
      ),
    ).toMatchObject({ kind: "rejected", reason: "unsafe-checkout" });
  });

  it.each([
    worktreePath,
    worktreePath.toUpperCase(),
    `${worktreePath}/nested`,
    "/private/runner/trees",
  ])("rejects worktree path conflicts at %s", (path) => {
    expect(
      decideLocalFeatureAdmission(request, checkout, {
        ...namespace,
        paths: [...namespace.paths, path],
      }),
    ).toMatchObject({ kind: "rejected", reason: "worktree-path-conflict" });
  });
});
