import { expect, test } from "vitest";
import { localFeatureActions } from "../../src/domain/local-feature-progress.js";

const digest = "a".repeat(64);
const clear = {
  version: 3,
  observed: 3,
  plan: "accepted",
  digest,
  approved: digest,
  recovery: "clear",
  integration: "pending",
  verified: true,
} as const;
test("a current complete journal still requires separate integration consent", () => {
  // given: reviewed and owner-approved work at the observed version
  // when: evaluating owner actions
  const result = localFeatureActions(clear);
  // then: only integration remains pending
  expect(result).toEqual({ kind: "verified", pending: ["integration"] });
  expect(Object.isFrozen(result.pending)).toBe(true);
});
test.for([
  { plan: "pending" },
  { plan: "declined" },
  { plan: "reopened" },
  { plan: "unknown" },
  { approved: null },
  { approved: "b".repeat(64) },
  { observed: 2 },
  { recovery: "required" },
  { recovery: "unknown" },
  { integration: "unknown" },
  { verified: false },
])("blocks incomplete or contradictory actions %j", (changed) => {
  // given: a changed or unknown prerequisite
  // when: evaluating owner actions
  const result = localFeatureActions({ ...clear, ...changed });
  // then: never imply integration is available
  expect(result.kind).toBe("blocked");
  expect(result.pending.length).toBeGreaterThan(1);
});

test("the final review must describe the full verified chain", async () => {
  // given: two verified increments and the current cumulative review
  const { completeFeature } =
    await import("../../src/domain/local-feature-progress.js");
  const start = "a".repeat(40);
  const first = "b".repeat(40);
  const head = "c".repeat(40);
  const tree = "d".repeat(40);
  const reservation = {
    start,
    taskId: "one",
    branch: {
      name: "ai-runner/feature/add",
      ref: "refs/heads/ai-runner/feature/add",
    },
    ownerUid: 10,
    repository: { root: "/repo", commonDirectory: "/repo/.git" },
    worktreePath: "/trees/one",
    targetRef: "refs/heads/main",
    targetCommit: start,
    plan: "pending",
    recovery: "clear",
    integration: "pending",
  } as const;
  const result = { findings: [], risks: [] };
  const check = { recipe: "local-java", image: "sha256:" + "a".repeat(64) };
  const revision = (taskId: string, parent: string, commit: string) => {
    const subject = { taskId, parent, attempt: 1, planDigest: digest, tree };
    return {
      subject,
      reservation,
      commit,
      fixOf: null,
      paths: ["src/Counter.java", "test/CounterTest.java"],
      approvedCheck: check,
      rationale: "Check counter",
      correctionOf: null,
      check: { ...check, subject, result: { passed: true, output: "OK" } },
      review: { subject, independent: true, result },
    };
  };
  const attempts = [
    revision("one", start, first),
    revision("two", first, head),
  ];
  const reviews = [{ head, tree, digest, review: result }];
  const evidence = {
    digest,
    currentDigest: digest,
    decision: { ownerUid: 10, digest, kind: "accepted" as const },
    baselinePaths: attempts[0]!.paths,
    rationale: "Check counter",
    check,
    review: result,
    plan: {
      goal: "Counter",
      solution: "Add",
      tests: ["Run CounterTest"],
      acceptanceCriteria: ["Add"],
      tasks: ["one", "two"].map((id) => ({
        id,
        summary: "Change " + id,
        files: attempts[0]!.paths,
        contextFiles: [],
        dependsOn: [],
      })),
    },
  };
  const accepted = (change: object) =>
    completeFeature({ reservation, evidence, attempts, reviews, ...change });
  // when: one verified prerequisite changes
  // then: only the current, fully reviewed chain is complete
  expect(accepted({})).toBe(true);
  const retry = (
    prior: (typeof attempts)[number],
    attempt: number,
    passed: boolean,
  ) => {
    const subject = { ...prior.subject, attempt };
    return {
      ...prior,
      subject,
      correctionOf: attempt - 1 || null,
      commit: passed ? prior.commit : null,
      check: {
        ...prior.check,
        subject,
        result: { passed, output: "observed" },
      },
      review: { ...prior.review, subject },
    };
  };
  const [a, b] = [attempts[0]!, attempts[1]!];
  expect(accepted({ attempts: [retry(a, 3, true), b] })).toBe(false);
  expect(
    accepted({
      attempts: [{ ...a, reservation: { ...reservation, ownerUid: 11 } }, b],
    }),
  ).toBe(false);
  expect(accepted({ attempts: [retry(a, 1, false), a, b] })).toBe(false);
  expect(
    accepted({ attempts: [{ ...a, commit: null }, retry(a, 2, true), b] }),
  ).toBe(false);
  expect(
    accepted({ attempts: [retry(a, 1, false), retry(a, 2, true), b] }),
  ).toBe(true);
  expect(
    accepted({
      attempts: [
        retry(a, 1, false),
        retry(a, 2, false),
        retry(a, 3, true),
        retry(b, 1, false),
        retry(b, 2, true),
      ],
    }),
  ).toBe(false);
  expect(accepted({ reviews: [] })).toBe(false);
  expect(
    accepted({
      evidence: {
        ...evidence,
        decision: { ...evidence.decision, ownerUid: 11 },
      },
    }),
  ).toBe(false);
  expect(accepted({ evidence: { ...evidence, decision: null } })).toBe(false);
  expect(
    accepted({
      attempts: [attempts[0], { ...attempts[1], paths: ["other.java"] }],
    }),
  ).toBe(false);
  expect(
    accepted({
      attempts: [attempts[0], { ...attempts[1], fixOf: "f".repeat(40) }],
    }),
  ).toBe(false);
  expect(accepted({ reviews: [{ ...reviews[0], head: first }] })).toBe(false);
  expect(accepted({ attempts: [attempts[1]] })).toBe(false);
  expect(
    accepted({ attempts: [attempts[0], { ...attempts[1], check: null }] }),
  ).toBe(false);
  expect(
    accepted({ attempts: [attempts[0], { ...attempts[1], review: null }] }),
  ).toBe(false);
  expect(
    accepted({
      reviews: [
        {
          ...reviews[0],
          review: { findings: [{ priority: "must-fix" }], risks: [] },
        },
      ],
    }),
  ).toBe(false);
});

test("only settled integration clears the final pending action", () => {
  // given: a verified, current outcome from the integration observer
  const settled = { ...clear, integration: "integrated" };
  // when: evaluating the exact version and an outdated projection
  const done = localFeatureActions(settled);
  const stale = localFeatureActions({ ...settled, observed: 2 });
  // then: only the current projection is fully resolved
  expect(done).toEqual({ kind: "verified", pending: [] });
  expect(stale.kind).toBe("blocked");
  expect(stale.pending).toContain("inspect journal");
});
