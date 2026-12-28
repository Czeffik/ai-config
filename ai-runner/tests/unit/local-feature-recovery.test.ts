import { expect, test } from "vitest";
import {
  decideLocalFeatureRecovery,
  resumeLocalBranch,
  type LocalFeatureRecoveryFacts,
  type LocalFeatureRecoveryState,
} from "../../src/domain/local-feature-recovery.js";
import {
  localFeatureSignature,
  type LocalFeatureVerifiedRevision,
} from "../../src/domain/local-feature-increment.js";
import type { Review } from "../../src/domain/local-feature-delivery.js";
import {
  blockingReview,
  cleanReview,
  failing,
  implementation,
  initialFiles,
  localFixture,
  newTest,
  passing,
  plan,
  requirement,
  source,
} from "./local-branch-fixture.js";

const start = "a".repeat(40);
const first = "b".repeat(40);
const second = "c".repeat(40);
const tree = "d".repeat(40);
const digest = "e".repeat(64);
const nextSource = "src/LookupResult.java";
const nextTest = "test/LookupResultTest.java";
const reviewedPlan = {
  ...plan,
  tasks: [
    { ...plan.tasks[0]!, files: [source, newTest] },
    {
      id: "result",
      summary: "Describe the lookup result and test it",
      files: [nextSource, nextTest],
      contextFiles: [],
      dependsOn: ["lookup"],
    },
  ],
};
const reservation = {
  taskId: "task-1",
  ownerUid: 10,
  repository: { root: "/repo", commonDirectory: "/repo/.git" },
  worktreePath: "/trees/task-1",
  branch: {
    name: "ai-runner/feature/add-lookup-2",
    ref: "refs/heads/ai-runner/feature/add-lookup-2",
  },
  start,
  targetRef: "refs/heads/main",
  targetCommit: start,
  plan: "pending",
  recovery: "clear",
  integration: "pending",
} as const;
const check = { recipe: "local-java", image: "sha256:" + digest };
const rationale = "Test lookup and its result independently.";
const evidence = {
  plan: reviewedPlan,
  review: cleanReview,
  digest,
  currentDigest: digest,
  decision: { ownerUid: reservation.ownerUid, digest, kind: "accepted" },
  check,
  rationale,
  baselinePaths: Object.keys(initialFiles),
} as const;

function revision(
  task = reviewedPlan.tasks[0]!,
  parent = start,
  attempt = 1,
  result = passing,
): LocalFeatureVerifiedRevision {
  const subject = {
    planDigest: digest,
    taskId: task.id,
    attempt,
    parent,
    tree,
  };
  return {
    subject,
    reservation,
    approvedCheck: check,
    rationale,
    commit: null,
    paths: task.files,
    fixOf: null,
    correctionOf: attempt === 1 ? null : attempt - 1,
    check: { ...check, subject, result },
    review: { subject, independent: true, result: cleanReview },
  };
}

const candidate = revision();
const intent = {
  revision: candidate,
  commit: first,
  signature: localFeatureSignature(candidate, 1),
};
const empty = {
  reservation,
  evidence: null,
  active: false,
  assignment: null,
  attempts: [],
  reviews: [],
  pending: null,
  reopened: false,
} satisfies LocalFeatureRecoveryState;
const checked = {
  ...empty,
  evidence,
  assignment: { taskId: candidate.subject.taskId, fixOf: null },
  attempts: [{ ...candidate, review: null }],
  pending: intent,
} satisfies LocalFeatureRecoveryState;
const bound = {
  ownerUid: reservation.ownerUid,
  writer: "stopped",
  custody: true,
  allocation: "bound",
  observation: {
    taskId: reservation.taskId,
    featureRef: reservation.branch.ref,
    head: start,
    tree,
    parents: [],
    owned: true,
    clean: true,
    signatureMatches: false,
  },
} satisfies LocalFeatureRecoveryFacts;
const observed = {
  ...bound,
  observation: {
    ...bound.observation,
    head: first,
    parents: [start],
    signatureMatches: true,
  },
};

test("recovers a bound allocation using its reserved numbered branch", () => {
  // given: a clean worktree and exact recorded physical binding before planning
  // when: the owner inspects the task after the writer stops
  const result = decideLocalFeatureRecovery(empty, bound);
  // then: recovery reports the existing allocation
  expect(result.kind).toBe("allocated");
});

test("distinguishes an absent allocation from partial creation", () => {
  // given: the task was reserved and the repository was inspected after interruption
  const facts = { ...bound, observation: null };
  // when: no allocation effect is found
  expect(
    decideLocalFeatureRecovery(empty, { ...facts, allocation: "absent" }).kind,
  ).toBe("absent");
  // then: an unbound resource or a contradictory record is held
  expect(
    decideLocalFeatureRecovery(empty, { ...facts, allocation: "partial" }).kind,
  ).toBe("held");
  expect(
    decideLocalFeatureRecovery(checked, { ...facts, allocation: "absent" })
      .kind,
  ).toBe("held");
});

test("reconciles an exact intended child once", () => {
  // given: a verified intent plus exact Git evidence after the ref changed
  // when: recovery records the interrupted effect
  const result = decideLocalFeatureRecovery(checked, observed);
  // then: only the intended candidate advances progress
  expect(result).toEqual({
    kind: "recorded",
    revision: { ...candidate, commit: first },
  });
  expect(Object.isFrozen(result)).toBe(true);
  if (result.kind !== "recorded") throw new Error("Missing observation");
  // when: owner recovery is repeated against the settled journal
  const settled = {
    ...checked,
    attempts: [result.revision],
    pending: null,
    assignment: null,
  };
  // then: the new decision requires no progress write
  expect(decideLocalFeatureRecovery(settled, observed)).toEqual({
    kind: "settled",
    complete: false,
  });
});

test.for([
  { writer: "active" },
  { writer: "unknown" },
  { ownerUid: reservation.ownerUid + 1 },
  { custody: false },
  { allocation: "unknown" },
] as const)(
  "holds when ownership or stopped writer is unproven %j",
  (change) => {
    // given: an exact Git observation with a missing prerequisite
    // when: deciding recovery
    const result = decideLocalFeatureRecovery(checked, {
      ...observed,
      ...change,
    });
    // then: the intended commit stays unrecorded
    expect(result.kind).toBe("held");
  },
);

test.for([
  { clean: false },
  { owned: false },
  { parents: [start, second] },
  { parents: [second] },
  { head: second },
  { tree: second },
  { signatureMatches: false },
  { featureRef: "refs/heads/foreign" },
  { taskId: "different-task" },
])("rejects a dirty or nonmatching child %j", (changed) => {
  // given: a conflicting Git observation
  // when: deciding recovery
  const result = decideLocalFeatureRecovery(checked, {
    ...observed,
    observation: { ...observed.observation, ...changed },
  });
  // then: Git cannot complete this intent
  expect(result.kind).toBe("held");
});

test.for([
  { active: true },
  { reopened: true },
  { assignment: { taskId: "result", fixOf: null } },
  { evidence: { ...evidence, currentDigest: "f".repeat(64) } },
  { attempts: [] },
  { attempts: [{ ...candidate, review: null, rationale: "Unrelated." }] },
  { pending: { ...intent, signature: { ...intent.signature, name: "Other" } } },
])("holds ambiguous or corrupt commit history %j", (changed) => {
  // given: an exact child with a changed journal prerequisite
  // when: deciding recovery
  const result = decideLocalFeatureRecovery(
    { ...checked, ...changed },
    observed,
  );
  // then: recovery does not commit the observation
  expect(result.kind).toBe("held");
});

test("holds an interrupted role or unfinished assignment even at a clean tip", () => {
  // given: a stopped writer at a clean allocation but no durably settled call
  const state = { ...empty, evidence };
  // when: inspecting an active review or an unfinished assignment
  // then: recovery cannot repeat or authorize the uncertain role
  expect(
    decideLocalFeatureRecovery({ ...state, active: true }, bound).kind,
  ).toBe("held");
  expect(
    decideLocalFeatureRecovery(
      { ...state, assignment: checked.assignment },
      bound,
    ).kind,
  ).toBe("held");
});

const tried = revision(reviewedPlan.tasks[0], start, 1, failing);
const recordedFirst = {
  ...revision(reviewedPlan.tasks[0], start, 2),
  commit: first,
};
const recordedSecond = {
  ...revision(reviewedPlan.tasks[1], first),
  commit: second,
};
const checkpoint = {
  ...empty,
  evidence,
  attempts: [tried, recordedFirst],
  executionAuthorized: true,
  original: initialFiles,
};
const resultEdits = {
  summary: "Describe lookup results",
  edits: [
    { path: nextSource, content: "class LookupResult {}" },
    { path: nextTest, content: "class LookupResultTest {}" },
  ],
};

function resumeFixture(steps: readonly unknown[]) {
  const files = {
    ...initialFiles,
    [source]: implementation.edits[0]!.content,
    [newTest]: "class OrdersLookupTest {}",
  };
  const fixture = localFixture(steps, { files });
  return {
    ...fixture,
    ports: {
      ...fixture.ports,
      branch: {
        begin: (id: string, fixOf: string | null) =>
          fixture.effects.push(`begin ${id} ${fixOf ?? "original"}`),
        rationale: () => rationale,
        reviewed: () => fixture.effects.push("reviewed"),
        cumulative: () => ({ diff: "Committed changes", check: passing }),
        final: () => fixture.effects.push("final"),
        reopen: () => fixture.effects.push("reopen"),
      },
    },
  };
}

test("resumes only remaining tasks using the reviewed plan and verified prefix", async () => {
  // given: the first increment is recorded after a retry
  const f = resumeFixture([resultEdits, cleanReview, cleanReview]);
  // when: the owner authorizes remaining work
  const outcome = await resumeLocalBranch(requirement, checkpoint, f.ports);
  // then: planning, approval and the committed task are skipped
  expect(outcome).toMatchObject({ kind: "ready", plan: reviewedPlan });
  expect(f.requests.map(({ taskId }) => taskId)).toEqual([
    "result",
    "candidate-3",
    "cumulative-4",
  ]);
  expect(f.effects).toEqual([
    "begin result original",
    "implementer",
    "apply",
    "check",
    "codeReviewer",
    "reviewed",
    "codeReviewer",
    "final",
  ]);
});

test("a previously consumed shared correction remains counted on resume", async () => {
  // given: a completed prefix which consumed a correction, plus a blocked cumulative review
  const prior = {
    head: second,
    tree,
    digest,
    review: blockingReview as Review,
  };
  const f = resumeFixture([
    {
      summary: "Fix lookup",
      edits: [
        {
          path: source,
          content: "class Orders { int lookup() { return 2; } }",
        },
      ],
    },
    cleanReview,
    blockingReview,
  ]);
  // when: continuing from the durable blocked review
  const outcome = await resumeLocalBranch(
    requirement,
    {
      ...checkpoint,
      attempts: [...checkpoint.attempts, recordedSecond],
      reviews: [prior],
    },
    f.ports,
  );
  // then: only the remaining correction is launched, and the previous review is reused
  expect(outcome.summary).toContain("after two corrections");
  expect(f.requests.map(({ taskId }) => taskId)).toEqual([
    "correction-2",
    "candidate-4",
    "cumulative-6",
  ]);
  expect(f.effects.filter((effect) => effect === "final")).toHaveLength(1);
});

test("a complete checkpoint returns ready without another check or review", async () => {
  // given: the current committed tip already has a passing full review
  const f = resumeFixture([]);
  const outcome = await resumeLocalBranch(
    requirement,
    {
      ...checkpoint,
      attempts: [...checkpoint.attempts, recordedSecond],
      reviews: [{ head: second, tree, digest, review: cleanReview }],
    },
    f.ports,
  );
  // then: resume is idempotent while repeat recovery reports settled completion
  expect(outcome.kind).toBe("ready");
  expect(f.effects).toEqual([]);
  expect(
    decideLocalFeatureRecovery(
      {
        ...empty,
        evidence,
        attempts: [...checkpoint.attempts, recordedSecond],
        reviews: [{ head: second, tree, digest, review: cleanReview }],
      },
      {
        ...observed,
        observation: {
          ...observed.observation,
          head: second,
          parents: [first],
        },
      },
    ),
  ).toEqual({ kind: "settled", complete: true });
});

test.for([
  { executionAuthorized: false },
  { evidence: null },
  { original: { [source]: initialFiles[source]! } },
  { attempts: [tried] },
  { attempts: [recordedFirst] },
  {
    attempts: [
      tried,
      {
        ...recordedFirst,
        subject: { ...recordedFirst.subject, parent: second },
      },
    ],
  },
  {
    attempts: [
      tried,
      {
        ...recordedFirst,
        review: { ...recordedFirst.review, independent: false },
      },
    ],
  },
  { attempts: [tried, { ...recordedFirst, fixOf: first }] },
  { reviews: [{ head: first, tree, digest, review: cleanReview }] },
])(
  "rejects unapproved or contradictory resume evidence %j",
  async (changed) => {
    // given: an unsupported checkpoint and a port that records calls
    const f = resumeFixture([]);
    // when: attempting to resume
    const outcome = await resumeLocalBranch(
      requirement,
      { ...checkpoint, ...changed },
      f.ports,
    );
    // then: no role, check, approval or edit starts
    expect(outcome.kind).toBe("stopped");
    expect(f.effects).toEqual([]);
  },
);

test("holds declined authority and a dirty bound allocation", () => {
  // given: a branch at its reserved start and a retained rejection
  // when: requesting recovery
  const refused = decideLocalFeatureRecovery(
    {
      ...empty,
      evidence: {
        ...evidence,
        decision: { ...evidence.decision, kind: "declined" },
      },
    },
    bound,
  );
  // then: recovery does not create fresh plan authority
  expect(refused).toEqual({ kind: "held", reason: "plan-approval-required" });
  expect(
    decideLocalFeatureRecovery(empty, {
      ...bound,
      observation: { ...bound.observation, clean: false },
    }).kind,
  ).toBe("held");
});

test("resumes cumulative review after a recorded child fix", async () => {
  // given: two initial increments and a blocked cumulative review resolved by a checked child
  const child = "f".repeat(40);
  const repaired = {
    ...revision(reviewedPlan.tasks[0], second),
    fixOf: first,
    paths: [source],
    commit: child,
  };
  const repairs = {
    ...checkpoint,
    attempts: [...checkpoint.attempts, recordedSecond, repaired],
    reviews: [{ head: second, tree, digest, review: blockingReview as Review }],
  };
  const f = resumeFixture([cleanReview]);
  // when: resuming from the recorded child
  const outcome = await resumeLocalBranch(requirement, repairs, f.ports);
  // then: only the new cumulative review is launched
  expect(outcome.kind).toBe("ready");
  expect(f.requests.map(({ taskId }) => taskId)).toEqual(["cumulative-6"]);
  expect(f.effects).toEqual(["codeReviewer", "final"]);

  // when: the same child is paired with an unrelated review
  const unrelated = resumeFixture([]);
  const refused = await resumeLocalBranch(
    requirement,
    { ...repairs, reviews: [{ ...repairs.reviews[0]!, head: first }] },
    unrelated.ports,
  );
  // then: the child cannot be used as a safe restart point
  expect(refused.kind).toBe("stopped");
  expect(unrelated.effects).toEqual([]);
});
