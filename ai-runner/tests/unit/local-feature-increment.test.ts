import { describe, expect, it } from "vitest";
import {
  approveLocalFeaturePlan,
  confirmLocalFeatureCommit,
  intendLocalFeatureCommit,
  prepareLocalFeatureRevision,
  type LocalFeatureCandidate,
  type LocalFeatureCommitFacts,
  type LocalFeatureCommitObservation,
  type LocalFeaturePlanEvidence,
} from "../../src/domain/local-feature-increment.js";
import type { LocalFeatureReservation } from "../../src/domain/local-feature.js";
import type { Review } from "../../src/domain/local-feature-delivery.js";

const start = "a".repeat(40);
const tree = "b".repeat(40);
const commit = "c".repeat(40);
const digest = "d".repeat(64);
const paths = ["src/Counter.java", "test/CounterTest.java"];
const review: Review = { findings: [], risks: [] };
const reservation: LocalFeatureReservation = {
  taskId: "task-1",
  ownerUid: 501,
  repository: { root: "/project", commonDirectory: "/project/.git" },
  worktreePath: "/private/runner/trees/task-1",
  branch: {
    name: "ai-runner/feature/add-counter-amount",
    ref: "refs/heads/ai-runner/feature/add-counter-amount",
  },
  start,
  targetRef: "refs/heads/main",
  targetCommit: start,
  plan: "pending",
  recovery: "clear",
  integration: "pending",
};
const evidence: LocalFeaturePlanEvidence = {
  plan: {
    goal: "Add an amount to a counter",
    acceptanceCriteria: ["Adding 3 increases the value by 3"],
    solution: "Change Counter and add a test main",
    tasks: [
      {
        id: "counter",
        summary: "Change Counter and test it",
        files: paths,
        contextFiles: [],
        dependsOn: [],
      },
    ],
    tests: ["CounterTest verifies adding 3"],
  },
  digest,
  currentDigest: digest,
  decision: { ownerUid: 501, digest, kind: "accepted" },
  review,
  baselinePaths: ["src/Counter.java"],
  check: { recipe: "local-java", image: `sha256:${"e".repeat(64)}` },
  rationale: "Allow callers to add a supplied amount.",
};
const subject = {
  planDigest: digest,
  taskId: "counter",
  attempt: 1,
  parent: start,
  tree,
};
const candidate: LocalFeatureCandidate = {
  subject,
  paths,
  roleExited: true,
  exactSnapshot: true,
  check: {
    subject,
    ...evidence.check,
    result: { passed: true, output: "CounterTest passed" },
  },
  review: {
    subject,
    independent: true,
    result: { findings: [], risks: ["Only integer inputs were exercised."] },
  },
  correctionOf: null,
};
const fresh: LocalFeatureCommitFacts = {
  taskId: "task-1",
  featureRef: reservation.branch.ref,
  head: start,
  tree,
  paths,
  owned: true,
  exactSnapshot: true,
};
const observed: LocalFeatureCommitObservation = {
  taskId: "task-1",
  featureRef: reservation.branch.ref,
  head: commit,
  tree,
  parents: [start],
  owned: true,
  clean: true,
};
const fixingFinding = {
  priority: "should-fix",
  location: "test/CounterTest.java",
  issue: "Assertion does not cover the amount",
  fix: "Include the amount in the expected value",
} as const;

function approvedPlan() {
  const result = approveLocalFeaturePlan(reservation, evidence);
  if (result.kind !== "approved")
    throw new Error(`Expected approval: ${result.reason}`);
  return result.plan;
}
function verifiedRevision() {
  const result = prepareLocalFeatureRevision(approvedPlan(), candidate);
  if (result.kind !== "verified")
    throw new Error(`Expected verification: ${result.reason}`);
  return result.revision;
}

describe("approved single-task scope", () => {
  it("binds the exact reviewed digest, test scope and fixed check", () => {
    expect(approvedPlan()).toMatchObject({
      reservation,
      digest,
      task: { id: "counter", paths, rationale: evidence.rationale },
      check: evidence.check,
    });
  });

  it.each<Partial<LocalFeaturePlanEvidence>>([
    { decision: null },
    { decision: { ownerUid: 501, digest, kind: "declined" } },
    { decision: { ownerUid: 502, digest, kind: "accepted" } },
    { decision: { ownerUid: 501, digest: "f".repeat(64), kind: "accepted" } },
    { currentDigest: "f".repeat(64) },
  ])("requires the owner to accept the current reviewed digest", (changed) => {
    expect(
      approveLocalFeaturePlan(reservation, { ...evidence, ...changed }),
    ).toMatchObject({
      kind: "rejected",
      reason: "plan-approval-required",
    });
  });

  it.each([null, { findings: [fixingFinding], risks: [] }])(
    "requires a review with no unresolved mandatory findings",
    (planReview) => {
      expect(
        approveLocalFeaturePlan(reservation, {
          ...evidence,
          review: planReview,
        }),
      ).toMatchObject({
        kind: "rejected",
        reason: "plan-review-required",
      });
    },
  );

  it.each([
    ["src/Counter.java"],
    ["test/CounterTest.java"],
    ["src/Counter.java", "test/CounterChecks.java"],
    [...paths, "TASK.md"],
    [...paths, "src/counter.java"],
  ])(
    "requires production and test paths inside the supported scope",
    (...files) => {
      const plan = {
        ...evidence.plan,
        tasks: [{ ...evidence.plan.tasks[0]!, files }],
      };
      expect(
        approveLocalFeaturePlan(reservation, { ...evidence, plan }),
      ).toMatchObject({
        kind: "rejected",
        reason: "invalid-task-scope",
      });
    },
  );

  it("pins the existing local Java recipe and an exact image ID", () => {
    expect(
      approveLocalFeaturePlan(reservation, {
        ...evidence,
        check: { ...evidence.check, recipe: "unapproved-recipe" },
      }),
    ).toMatchObject({ kind: "rejected", reason: "invalid-check-recipe" });
  });

  it("rejects a split code and test plan", () => {
    const plan = {
      ...evidence.plan,
      tasks: [
        { ...evidence.plan.tasks[0]!, files: [paths[0]!] },
        {
          id: "test",
          files: [paths[1]!],
          summary: "Add test later",
          contextFiles: [],
          dependsOn: ["counter"],
        },
      ],
    };
    expect(
      approveLocalFeaturePlan(reservation, { ...evidence, plan }),
    ).toMatchObject({
      kind: "rejected",
      reason: "invalid-task-scope",
    });
  });
});

describe("verified candidate revision", () => {
  it("retains scoped checks and advisory review in an immutable revision without a commit", () => {
    const finding = { ...fixingFinding, priority: "nice-to-have" as const };
    const result = prepareLocalFeatureRevision(approvedPlan(), {
      ...candidate,
      review: {
        ...candidate.review!,
        result: { findings: [finding], risks: ["Edge case"] },
      },
    });
    expect(result).toMatchObject({
      kind: "verified",
      revision: {
        reservation,
        subject,
        paths,
        check: candidate.check,
        review: { result: { findings: [finding], risks: ["Edge case"] } },
        commit: null,
      },
    });
    if (result.kind !== "verified")
      throw new Error("Expected a verified revision");
    expect(Object.isFrozen(result.revision.review.result.findings[0])).toBe(
      true,
    );
    expect(Object.isFrozen(candidate.check)).toBe(false);
  });

  it.each<Partial<LocalFeatureCandidate>>([
    { roleExited: false },
    { exactSnapshot: false },
    { paths: [] },
    { paths: [paths[0]!] },
    { paths: [...paths, "src/Unexpected.java"] },
    { paths: [...paths, paths[0]!] },
    { paths: [paths[0]!.toLowerCase(), paths[1]!] },
    { subject: { ...subject, planDigest: "e".repeat(64) } },
    { subject: { ...subject, parent: "e".repeat(40) } },
    { subject: { ...subject, taskId: "unsanctioned" } },
    { subject: { ...subject, attempt: 4 }, correctionOf: 3 },
    { subject: { ...subject, attempt: 2 } },
  ])("rejects unsafe candidate identity, custody or paths", (changed) => {
    expect(
      prepareLocalFeatureRevision(approvedPlan(), { ...candidate, ...changed }),
    ).toMatchObject({
      kind: "rejected",
      reason: "invalid-candidate",
    });
  });

  it.each([
    null,
    { ...candidate.check!, recipe: "other-recipe" },
    { ...candidate.check!, image: `sha256:${"f".repeat(64)}` },
    { ...candidate.check!, result: { passed: false, output: "Test failed" } },
    { ...candidate.check!, subject: { ...subject, tree: "f".repeat(40) } },
  ])(
    "retains unverified work when the exact check is missing, failed or stale",
    (check) => {
      expect(
        prepareLocalFeatureRevision(approvedPlan(), { ...candidate, check }),
      ).toMatchObject({
        kind: "unverified",
        reason: "check-required",
        revision: { check, commit: null },
      });
    },
  );

  it.each([
    null,
    { ...candidate.review!, independent: false },
    { ...candidate.review!, subject: { ...subject, attempt: 2 } },
    { ...candidate.review!, result: { findings: [fixingFinding], risks: [] } },
    {
      ...candidate.review!,
      result: {
        findings: [{ ...fixingFinding, priority: "must-fix" as const }],
        risks: [],
      },
    },
  ])(
    "keeps missing, stale, self-reviewed or blocked revisions unverified",
    (candidateReview) => {
      expect(
        prepareLocalFeatureRevision(approvedPlan(), {
          ...candidate,
          review: candidateReview,
        }),
      ).toMatchObject({
        kind: "unverified",
        reason: "review-required",
        revision: { review: candidateReview, commit: null },
      });
    },
  );

  it("requires the first candidate to change the full approved path set", () => {
    const plan = {
      ...evidence.plan,
      tasks: [
        { ...evidence.plan.tasks[0]!, files: [...paths, "src/Support.java"] },
      ],
    };
    const approved = approveLocalFeaturePlan(reservation, {
      ...evidence,
      plan,
    });
    if (approved.kind !== "approved") throw new Error("Expected approval");
    expect(prepareLocalFeatureRevision(approved.plan, candidate)).toMatchObject(
      {
        kind: "rejected",
        reason: "invalid-candidate",
      },
    );
  });

  it("links a bounded correction and binds new evidence to the new attempt", () => {
    const corrected = { ...subject, attempt: 2 };
    expect(
      prepareLocalFeatureRevision(approvedPlan(), {
        ...candidate,
        subject: corrected,
        correctionOf: 1,
        check: { ...candidate.check!, subject: corrected },
        review: { ...candidate.review!, subject: corrected },
      }),
    ).toMatchObject({
      kind: "verified",
      revision: { subject: corrected, correctionOf: 1 },
    });
  });
});

describe("commit intent and observation", () => {
  const timestamp = 1_798_457_400;

  it("binds an exact commit and records only a clean direct child", () => {
    const revision = verifiedRevision();
    const result = intendLocalFeatureCommit(revision, fresh, commit, timestamp);
    expect(result).toMatchObject({
      kind: "intent",
      intent: {
        revision,
        commit,
        signature: {
          name: "ai-runner",
          email: "ai-runner@localhost",
          timestamp,
          message:
            "Add counter amount\n\nAllow callers to add a supplied amount.\n",
        },
      },
    });
    if (result.kind !== "intent") throw new Error("Expected intent");
    expect(confirmLocalFeatureCommit(result.intent, observed)).toMatchObject({
      kind: "recorded",
      revision: { ...revision, commit },
    });
    expect(revision.commit).toBeNull();
  });

  it.each<Partial<LocalFeatureCommitFacts>>([
    { taskId: "another" },
    { featureRef: "refs/heads/main" },
    { head: "f".repeat(40) },
    { tree: "f".repeat(40) },
    { paths: [paths[0]!] },
    { owned: false },
    { exactSnapshot: false },
  ])("rejects intent on stale candidate facts", (changed) => {
    expect(
      intendLocalFeatureCommit(
        verifiedRevision(),
        { ...fresh, ...changed },
        commit,
        timestamp,
      ),
    ).toMatchObject({
      kind: "rejected",
      reason: "stale-candidate",
    });
  });

  it.each<Partial<LocalFeatureCommitObservation>>([
    { taskId: "another" },
    { featureRef: "refs/heads/main" },
    { head: "f".repeat(40) },
    { tree: "f".repeat(40) },
    { parents: [start, "f".repeat(40)] },
    { parents: ["f".repeat(40)] },
    { owned: false },
    { clean: false },
  ])(
    "rejects observation on stale identity, divergent objects or missing custody",
    (changed) => {
      const result = intendLocalFeatureCommit(
        verifiedRevision(),
        fresh,
        commit,
        timestamp,
      );
      if (result.kind !== "intent") throw new Error("Expected intent");
      expect(
        confirmLocalFeatureCommit(result.intent, { ...observed, ...changed }),
      ).toMatchObject({
        kind: "rejected",
        reason: "unconfirmed-commit",
      });
    },
  );
});

const nextTask = {
  id: "minimum",
  summary: "Compare against a minimum and test it",
  files: ["src/Minimum.java", "test/MinimumTest.java"],
  contextFiles: [],
  dependsOn: ["counter"],
};
const orderedEvidence = {
  ...evidence,
  plan: { ...evidence.plan, tasks: [...evidence.plan.tasks, nextTask] },
};

describe("approval of ordered increments and recorded fixes", () => {
  it("selects a later task and binds its candidate to the supplied recorded parent", () => {
    // given: an approved sequence and a recorded first commit
    const result = approveLocalFeaturePlan(
      reservation,
      orderedEvidence,
      "minimum",
      commit,
    );
    expect(result).toMatchObject({
      kind: "approved",
      plan: {
        parent: commit,
        fixOf: null,
        task: { id: "minimum", paths: nextTask.files },
      },
    });
    if (result.kind !== "approved") throw new Error("Expected approval");
    const next = { ...subject, taskId: "minimum", parent: commit };
    const proposed = {
      ...candidate,
      subject: next,
      paths: nextTask.files,
      check: { ...candidate.check!, subject: next },
      review: { ...candidate.review!, subject: next },
    };

    // when: supplying fresh evidence for the next scoped candidate
    expect(prepareLocalFeatureRevision(result.plan, proposed)).toMatchObject({
      kind: "verified",
    });

    // then: a candidate claiming the original parent is refused
    expect(
      prepareLocalFeatureRevision(result.plan, {
        ...proposed,
        subject: { ...next, parent: start },
      }),
    ).toMatchObject({ kind: "rejected", reason: "invalid-candidate" });
  });

  it("validates all tasks even when the selected task is coherent", () => {
    // given: a first assignment separated from its test and a valid second assignment
    const first = { ...evidence.plan.tasks[0]!, files: [paths[0]!] };
    const changed = {
      ...orderedEvidence,
      plan: { ...orderedEvidence.plan, tasks: [first, nextTask] },
    };

    // when: selecting the second task
    const result = approveLocalFeaturePlan(
      reservation,
      changed,
      "minimum",
      commit,
    );

    // then: no task from that plan is authorized
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "invalid-task-scope",
    });
  });

  it("requires SubmissionTests in the first Wallet increment when absent", () => {
    // given: each task includes tests but the required submission main is deferred
    const walletSource = "src/main/java/example/Wallet.java";
    const publicChecks = "src/test/java/PublicChecks.java";
    const walletEvidence = {
      ...evidence,
      baselinePaths: [walletSource, publicChecks],
      plan: {
        ...evidence.plan,
        tasks: [
          {
            ...evidence.plan.tasks[0]!,
            files: [walletSource, "src/test/java/WalletTest.java"],
          },
          {
            ...nextTask,
            files: [walletSource, "src/test/java/SubmissionTests.java"],
          },
        ],
      },
    };

    // when: selecting the first increment
    const deferred = approveLocalFeaturePlan(reservation, walletEvidence);

    // then: only a complete first candidate can be approved
    expect(deferred).toMatchObject({
      kind: "rejected",
      reason: "invalid-task-scope",
    });
    const [first, second] = walletEvidence.plan.tasks;
    expect(
      approveLocalFeaturePlan(reservation, {
        ...walletEvidence,
        plan: {
          ...walletEvidence.plan,
          tasks: [
            {
              ...first!,
              files: [...first!.files, "src/test/java/SubmissionTests.java"],
            },
            second!,
          ],
        },
      }),
    ).toMatchObject({ kind: "approved" });
  });

  it("binds a test-only fix of recorded work to the original commit and current parent", () => {
    // given: the recorded first task and a later recorded tip
    const parent = "e".repeat(40);
    const result = approveLocalFeaturePlan(
      reservation,
      orderedEvidence,
      "counter",
      parent,
      commit,
    );
    expect(result).toMatchObject({
      kind: "approved",
      plan: { parent, fixOf: commit },
    });
    if (result.kind !== "approved") throw new Error("Expected approval");
    const subjectForFix = { ...subject, parent };
    const proposed = {
      ...candidate,
      subject: subjectForFix,
      paths: [paths[1]!],
      check: { ...candidate.check!, subject: subjectForFix },
      review: { ...candidate.review!, subject: subjectForFix },
    };

    // when: checking and reviewing a fresh child candidate in the recorded scope
    expect(prepareLocalFeatureRevision(result.plan, proposed)).toMatchObject({
      kind: "verified",
      revision: { subject: subjectForFix, fixOf: commit, paths: [paths[1]!] },
    });

    // then: a path belonging only to another assignment is refused
    expect(
      prepareLocalFeatureRevision(result.plan, {
        ...proposed,
        paths: [nextTask.files[0]!],
      }),
    ).toMatchObject({ kind: "rejected", reason: "invalid-candidate" });
  });
});
