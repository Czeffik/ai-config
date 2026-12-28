import { expect, test } from "vitest";
import {
  authorizeIntegration,
  confirmIntegration,
  previewIntegration,
  type IntegrationPair,
} from "../../src/domain/local-feature-integration.js";
import type { LocalFeatureProgress } from "../../src/domain/local-feature-progress.js";

const start = "a".repeat(40);
const head = "b".repeat(40);
const tree = "c".repeat(40);
const other = "d".repeat(40);
const digest = "e".repeat(64);
const image = "sha256:" + "f".repeat(64);
const check = { recipe: "local-java", image };
const review = {
  findings: [],
  risks: ["Other inputs were outside the review."],
};
const paths = ["src/Counter.java", "test/CounterTest.java"];
const subject = {
  planDigest: digest,
  taskId: "add",
  attempt: 1,
  parent: start,
  tree,
};
const reservation = {
  taskId: "task-1",
  ownerUid: 10,
  repository: { root: "/repo", commonDirectory: "/repo/.git" },
  branch: {
    name: "ai-runner/feature/add-2",
    ref: "refs/heads/ai-runner/feature/add-2",
  },
  worktreePath: "/trees/task-1",
  start,
  targetRef: "refs/heads/main",
  targetCommit: start,
  plan: "pending",
  recovery: "clear",
  integration: "pending",
} as const;
const evidence = {
  plan: {
    goal: "Extend Counter",
    solution: "Add a comparison",
    acceptanceCriteria: ["Return the comparison"],
    tests: ["Run CounterTest"],
    tasks: [
      {
        id: "add",
        summary: "Add a comparison",
        files: paths,
        contextFiles: [],
        dependsOn: [],
      },
    ],
  },
  digest,
  currentDigest: digest,
  decision: { ownerUid: 10, digest, kind: "accepted" as const },
  review,
  baselinePaths: paths,
  check,
  rationale: "Compare counter values",
};
const revision = {
  reservation,
  subject,
  paths,
  correctionOf: null,
  fixOf: null,
  approvedCheck: check,
  rationale: evidence.rationale,
  check: {
    ...check,
    subject,
    result: { passed: true, output: "Increment passed" },
  },
  review: { subject, independent: true, result: review },
  commit: head,
};
const progress = {
  reservation,
  evidence,
  attempts: [revision],
  reviews: [{ head, tree, digest, review }],
} satisfies LocalFeatureProgress;
const facts = {
  ownerUid: 10,
  version: 7,
  main: start,
  feature: head,
  tree,
  clean: true,
  custody: true,
  mainFree: true,
  descendant: true,
  pending: ["integration"],
  check: { passed: true, output: "Prospective tree passed" },
  image,
};
const unknownPending = ["integration"];
unknownPending.length = 2;
const pair: IntegrationPair = {
  taskId: "task-1",
  ownerUid: 10,
  version: 7,
  repository: "/repo",
  mainRef: "refs/heads/main",
  main: start,
  featureRef: "refs/heads/ai-runner/feature/add-2",
  feature: head,
  tree,
  digest,
};
const consent = { ownerUid: 10, exclusive: true, confirmed: pair };
const observation = {
  main: head,
  feature: head,
  tree,
  writerMatches: true,
  custody: true,
  mainFree: true,
};

test("a complete current journal and fresh passing check identify the exact preview", () => {
  // given: current custody, a clean verified feature, free main and a passing fresh check
  // when: previewing the integration
  const result = previewIntegration(progress, facts);
  // then: only the immutable preview is available
  expect(result).toEqual({ kind: "preview", pair });
  expect(Object.isFrozen(result)).toBe(true);
  if (result.kind === "preview")
    expect(Object.isFrozen(result.pair)).toBe(true);
});

test.for([
  ["non-owner", { ownerUid: 11 }, "unverified-custody"],
  ["unknown custody", { custody: false }, "unverified-custody"],
  ["invalid evidence version", { version: 0 }, "invalid-journal"],
  [
    "plan approval outstanding",
    { pending: ["plan approval", "integration"] },
    "pending-prerequisites",
  ],
  [
    "recovery outstanding",
    { pending: ["recovery", "integration"] },
    "pending-prerequisites",
  ],
  ["integration state unknown", { pending: [] }, "pending-prerequisites"],
  [
    "unknown pending action",
    { pending: unknownPending },
    "pending-prerequisites",
  ],
  ["main advanced", { main: other }, "main-moved"],
  [
    "main checked out or operation in progress",
    { mainFree: false },
    "main-in-use",
  ],
  ["feature has edits", { clean: false }, "unverified-feature"],
  ["feature tip changed", { feature: other }, "unverified-feature"],
  ["tree differs", { tree: other }, "unverified-feature"],
  ["feature diverged", { descendant: false }, "not-fast-forward"],
  ["fresh check missing", { check: null }, "fresh-check-required"],
  [
    "fresh check failed",
    { check: { passed: false, output: "Failed" } },
    "fresh-check-required",
  ],
  [
    "checker image changed",
    { image: "sha256:" + "a".repeat(64) },
    "fresh-check-required",
  ],
] as const)("blocks preview with %s", ([, change, reason]) => {
  // given: one missing or changed prerequisite
  // when: previewing integration
  const result = previewIntegration(progress, { ...facts, ...change });
  // then: no pair is available for confirmation
  expect(result).toEqual({ kind: "blocked", reason });
});

const finding = {
  location: "src/Counter.java",
  issue: "A comparison is off by one",
  fix: "Check the boundary",
};
test.for([
  ["missing plan evidence", { evidence: null }],
  [
    "stale approved digest",
    { evidence: { ...evidence, currentDigest: "a".repeat(64) } },
  ],
  ["missing increment check", { attempts: [{ ...revision, check: null }] }],
  ["missing increment review", { attempts: [{ ...revision, review: null }] }],
  [
    "non-independent increment review",
    {
      attempts: [
        { ...revision, review: { ...revision.review, independent: false } },
      ],
    },
  ],
  ["missing cumulative review", { reviews: [] }],
  [
    "stale cumulative review",
    { reviews: [{ ...progress.reviews[0]!, head: other }] },
  ],
  [
    "mandatory cumulative finding",
    {
      reviews: [
        {
          ...progress.reviews[0]!,
          review: {
            findings: [{ ...finding, priority: "must-fix" as const }],
            risks: [],
          },
        },
      ],
    },
  ],
  [
    "unresolved should-fix finding",
    {
      reviews: [
        {
          ...progress.reviews[0]!,
          review: {
            findings: [{ ...finding, priority: "should-fix" as const }],
            risks: [],
          },
        },
      ],
    },
  ],
] as const)("rejects an incomplete verified chain with %s", ([, change]) => {
  // given: passing observed facts and incomplete journal evidence
  // when: previewing integration
  const result = previewIntegration({ ...progress, ...change }, facts);
  // then: fresh observations cannot substitute for the complete history
  expect(result).toEqual({ kind: "blocked", reason: "unverified-feature" });
});

test("an integration reservation must pin the original main", () => {
  // given: the journal targets a revision other than the original main
  const changed = { ...reservation, targetCommit: other };
  // when: previewing with that target still current
  const result = previewIntegration(
    {
      ...progress,
      reservation: changed,
      attempts: [{ ...revision, reservation: changed }],
    },
    { ...facts, main: other },
  );
  // then: the runner has no authority to target that main
  expect(result).toEqual({ kind: "blocked", reason: "invalid-journal" });
});

test("a fresh owner confirmation authorizes only the pair that was previewed", () => {
  // given: a preview and a current observation of its exact pair
  const preview = previewIntegration(progress, facts);
  expect(preview.kind).toBe("preview");
  if (preview.kind !== "preview") return;
  // when: the owner confirms the pair with the exclusive window
  const result = authorizeIntegration(preview.pair, { ...pair }, consent);
  // then: the authorization binds the same immutable identities
  expect(result).toEqual({ kind: "authorized", pair });
  expect(Object.isFrozen(result)).toBe(true);
  if (result.kind === "authorized")
    expect(Object.isFrozen(result.pair)).toBe(true);
});

test.for([
  ["another operator", { ownerUid: 11 }, "owner-confirmation-required"],
  [
    "missing maintenance window",
    { exclusive: false },
    "exclusive-window-required",
  ],
  ["denial or EOF", { confirmed: null }, "pair-confirmation-required"],
  [
    "different confirmed pair",
    { confirmed: { ...pair, version: 8 } },
    "pair-confirmation-required",
  ],
] as const)("blocks authorization with %s", ([, change, reason]) => {
  // given: missing or mismatched owner consent
  // when: attempting to authorize the current preview
  const result = authorizeIntegration(pair, pair, { ...consent, ...change });
  // then: no write authorization is returned
  expect(result).toEqual({ kind: "blocked", reason });
});

test.for([
  { taskId: "task-2" },
  { ownerUid: 11 },
  { version: 8 },
  { repository: "/different-repo" },
  { mainRef: "refs/heads/other" },
  { main: other },
  { featureRef: "refs/heads/ai-runner/feature/other" },
  { feature: other },
  { tree: other },
  { digest: "a".repeat(64) },
])("blocks authorization after any preview field changes %j", (change) => {
  // given: the owner confirmed the earlier preview
  // when: a refreshed pair differs in one field
  const result = authorizeIntegration(pair, { ...pair, ...change }, consent);
  // then: the old preview cannot authorize the refreshed pair
  expect(result).toEqual({ kind: "blocked", reason: "stale-preview" });
});

test("equal malformed pairs cannot authorize a ref move", () => {
  // given: an invalid pair naming the same old main and feature tip
  const malformed = { ...pair, feature: pair.main };
  // when: both observations and the consent carry that malformed pair
  const result = authorizeIntegration(malformed, malformed, {
    ...consent,
    confirmed: malformed,
  });
  // then: there is no authorized fast-forward
  expect(result).toEqual({ kind: "blocked", reason: "invalid-pair" });
});

test("a matching observation settles the same intended effect during recovery", () => {
  // given: an intended fast-forward with independently matching writer evidence
  // when: confirming the effect, then re-evaluating the same durable inputs
  const first = confirmIntegration(pair, observation);
  const repeated = confirmIntegration(pair, observation);
  // then: each decision describes the same immutable settled integration
  expect(first).toEqual({ kind: "integrated", pair });
  expect(repeated).toEqual(first);
  expect(Object.isFrozen(first)).toBe(true);
  if (first.kind === "integrated")
    expect(Object.isFrozen(first.pair)).toBe(true);
});

test.for([
  ["main still at the original commit", { main: start }],
  ["main moved elsewhere", { main: other }],
  ["feature tip moved after the write", { feature: other }],
  ["resulting tree is different", { tree: other }],
  [
    "writer cannot be attributed even though refs match",
    { writerMatches: false },
  ],
  ["custody lost", { custody: false }],
  ["main became occupied", { mainFree: false }],
] as const)("holds the integration effect when %s", ([, change]) => {
  // given: one contradictory or missing observation
  // when: confirming the intended fast-forward
  const result = confirmIntegration(pair, { ...observation, ...change });
  // then: neither reconciliation nor a repeat write is authorized
  expect(result).toEqual({
    kind: "blocked",
    reason: "unconfirmed-integration",
  });
});

test("recovery holds a malformed durable pair", () => {
  // given: a durable intent missing its approved digest
  // when: examining otherwise matching observed refs and writer evidence
  const result = confirmIntegration({ ...pair, digest: "" }, observation);
  // then: the observation cannot settle an invalid intent
  expect(result).toEqual({ kind: "blocked", reason: "invalid-pair" });
});
