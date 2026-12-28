import { expect, test } from "vitest";
import type { AuthorObservation } from "../../../src/domain/review/history/observations.js";
import { verifiedHunks } from "../../../src/domain/review/history/hunks.js";
import { compareSnapshots } from "../../../src/domain/review/history/snapshots.js";
import { reviewDiff } from "../../../src/infrastructure/review-history/diff.js";
import { inspectReviewHistory } from "../../../src/infrastructure/review-history/store.js";
import {
  codeBaselineInput,
  observedSnapshot,
  seedReviewedPlan,
  timelineFixture,
} from "../../fixtures/review-history/timeline.js";
import {
  historyFixture,
  source,
} from "../../fixtures/review-history/workspace.js";

test("recovers code checks, actual correction paths, replies and independent rechecks", (context) => {
  // Given the exact reviewed plan and a code baseline in a disposable Git repository
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const plan = seedReviewedPlan(timeline);
  const code = codeBaselineInput(timeline, plan);
  const baseline = observedSnapshot(code);
  timeline.draft(baseline, 0);
  const path = fixture.production;
  const phase = "code";

  // When two actual worktree edits are recorded around an independent review
  timeline.save({
    phase,
    round: 1,
    kind: "edit-intent",
    editId: "first-edit",
    candidateRef: baseline.ref,
    paths: [path],
  });
  fixture.workspace.apply([
    { path, content: source.replace("return 1", "return 2") },
  ]);
  const firstWorkspace = fixture.workspace.historyObservation();
  if (firstWorkspace.kind !== "observed") throw Error(firstWorkspace.reason);
  const first = observedSnapshot({
    ...code,
    baselineRef: baseline.ref,
    files: firstWorkspace.files,
  });
  timeline.save(
    {
      phase,
      round: 1,
      kind: "edit-observed",
      editId: "first-edit",
      candidateRef: first.ref,
      paths: [path],
    },
    first,
  );
  const check = {
    candidateRef: first.ref,
    passed: true,
    output: "First check completed",
  };
  timeline.save({
    phase,
    round: 1,
    kind: "check-started",
    checkId: "first-check",
    candidateRef: first.ref,
    recipe: code.recipe,
  });
  timeline.save({
    phase,
    round: 1,
    kind: "check-completed",
    checkId: "first-check",
    ...check,
  });
  const review = timeline.reviewed({
    candidate: first,
    round: 1,
    earlier: [],
    check,
    findings: [
      {
        id: "count",
        priority: "must-fix",
        location: `${path}:2`,
        issue: "The agreed count is three",
        fix: "Return three",
      },
    ],
  });
  const attempt = timeline.attempt(
    phase,
    2,
    first.ref,
    "correction",
    "corrector",
  );
  timeline.save({
    phase,
    round: 2,
    kind: "edit-intent",
    editId: "correction",
    candidateRef: first.ref,
    paths: [path],
  });
  fixture.workspace.apply([
    { path, content: source.replace("return 1", "return 3") },
  ]);
  const finalWorkspace = fixture.workspace.historyObservation();
  if (finalWorkspace.kind !== "observed") throw Error(finalWorkspace.reason);
  const final = observedSnapshot({
    ...code,
    baselineRef: baseline.ref,
    parentRef: first.ref,
    files: finalWorkspace.files,
  });
  const edit = {
    phase,
    round: 2,
    kind: "edit-observed",
    editId: "correction",
    candidateRef: final.ref,
  } as const;
  expect(timeline.record({ ...edit, paths: [] }, final)).toEqual({
    kind: "refused",
    reason: "invalid-event",
  });
  timeline.save({ ...edit, paths: [path] }, final);
  const author = {
    candidateRef: final.ref,
    attempt,
    summary: "Changed the return value",
    responses: [
      {
        id: "count",
        decision: "fixed" as const,
        evidence: "Adjusted the return line",
      },
    ],
  };
  const savedAuthor = timeline.save({
    phase,
    round: 2,
    kind: "author-response",
    author,
  });
  expect(savedAuthor.records.at(-1)?.event).toMatchObject({
    kind: "author-response",
    author,
  });
  const finalCheck = {
    candidateRef: final.ref,
    passed: true,
    output: "Final check completed",
  };
  timeline.save({
    phase,
    round: 2,
    kind: "check-started",
    checkId: "final-check",
    candidateRef: final.ref,
    recipe: code.recipe,
  });
  expect(
    timeline.record({
      phase,
      round: 2,
      kind: "check-completed",
      checkId: "final-check",
      ...check,
    }),
  ).toEqual({ kind: "refused", reason: "invalid-event" });
  timeline.save({
    phase,
    round: 2,
    kind: "check-completed",
    checkId: "final-check",
    ...finalCheck,
  });
  const finalReview = timeline.reviewRound({
    candidate: final,
    round: 2,
    earlier: [review],
    check: finalCheck,
    author,
    findings: [],
    rechecks: [
      {
        id: "count",
        decision: "resolved",
        reason: "The method now returns three",
        evidence: { path, excerpt: "  int value() { return 3; }" },
      },
    ],
  });

  const finalEvent = {
    phase,
    round: 2,
    kind: "review-recorded",
    review: finalReview,
  } as const;
  const reviewer = finalReview.attempts.at(-1)!;
  for (const mismatch of [
    { usageKnown: true },
    { requested: null },
    { observed: reviewer.requested ?? null },
  ]) {
    const review = {
      ...finalReview,
      attempts: [attempt, { ...reviewer, ...mismatch }],
    };
    expect(timeline.record({ ...finalEvent, review })).toEqual({
      kind: "refused",
      reason: "invalid-event",
    });
  }
  timeline.save(finalEvent);

  // Then exact snapshots, current check and separate dispositions survive inspection
  const read = timeline.read();
  if (read.kind !== "verified") throw Error(read.reason);
  const reopened = inspectReviewHistory(
    fixture.report,
    timeline.identity,
    read.checkpoint.cursor,
  );
  expect(reopened).toEqual(read);
  expect(read.checkpoint.pending).toEqual([]);
  expect(read.checkpoint.records.at(-1)?.event).toMatchObject({
    kind: "review-recorded",
    review: finalReview,
  });
  expect(
    read.checkpoint.records.some(
      ({ event }) => event.kind === "approval-observed",
    ),
  ).toBe(false);
  const comparison = compareSnapshots({
    baseline,
    previous: first,
    current: final,
  });
  expect(comparison.kind).toBe("compared");
  if (comparison.kind !== "compared") return;
  expect(verifiedHunks(comparison.delta.files, reviewDiff)).toMatchObject([
    {
      path,
      before: expect.stringContaining("return 2"),
      after: expect.stringContaining("return 3"),
    },
  ]);
  expect(fixture.workspace.diff()).toContain("-  int value() { return 1; }");
  expect(fixture.git("diff", "--cached")).toBe("");
});

test("retains the exact declined plan reference and refuses subsequent code history", (context) => {
  // Given an independently reviewed plan
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const baseline = observedSnapshot(timeline.base);
  timeline.draft(baseline, 0);
  const reviewed = observedSnapshot({
    ...timeline.base,
    baselineRef: baseline.ref,
    plan: { goal: "Counter" },
  });
  timeline.draft(reviewed, 1);
  timeline.reviewed({
    candidate: reviewed,
    round: 1,
    earlier: [],
    check: null,
    findings: [],
  });
  const plan = { phase: "plan" as const, round: 1, planRef: reviewed.ref };

  // When the exact plan is identified at the declined decision boundary
  timeline.save({ ...plan, kind: "approval-intent" });
  const decline = timeline.save({
    ...plan,
    kind: "approval-observed",
    decision: "declined",
  });
  const code = observedSnapshot({
    ...timeline.base,
    scope: { ...timeline.base.scope, artifact: "code" },
    approvedPlanRef: reviewed.ref,
  });

  // Then inspection retains the reference and the store refuses code observations
  expect(decline.pending).toEqual([]);
  expect(decline.records.at(-1)?.event).toMatchObject({
    ...plan,
    kind: "approval-observed",
    decision: "declined",
  });
  expect(
    timeline.record(
      { phase: "code", round: 0, kind: "snapshot", candidateRef: code.ref },
      code,
    ),
  ).toEqual({ kind: "refused", reason: "invalid-event" });
  expect(fixture.workspace.changed()).toEqual([]);
});

test("makes a previously saved snapshot current after an actual edit reverts to it", (context) => {
  // Given a pinned code baseline and two changes in the first round
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const code = codeBaselineInput(timeline, seedReviewedPlan(timeline));
  const baseline = observedSnapshot(code);
  timeline.draft(baseline, 0);
  const step = { phase: "code", round: 1 } as const;
  const path = fixture.production;
  function edit(
    candidateRef: string,
    value: number,
    editId: string,
    retainSnapshot = true,
  ) {
    timeline.save({
      ...step,
      kind: "edit-intent",
      editId,
      candidateRef,
      paths: [path],
    });
    fixture.workspace.apply([
      { path, content: source.replace("return 1", `return ${value}`) },
    ]);
    const observation = fixture.workspace.historyObservation();
    if (observation.kind !== "observed") throw Error(observation.reason);
    const next = observedSnapshot({
      ...code,
      baselineRef: baseline.ref,
      files: observation.files,
    });
    timeline.save(
      {
        ...step,
        kind: "edit-observed",
        editId,
        candidateRef: next.ref,
        paths: [path],
      },
      retainSnapshot ? next : undefined,
    );
    return next;
  }
  const second = edit(baseline.ref, 2, "to-two");
  const third = edit(second.ref, 3, "to-three");

  // When the next actual write restores the exact earlier candidate
  const reverted = edit(third.ref, 2, "back-to-two", false);

  // Then a new intent can reference the restored candidate and the superseded one is refused
  expect(reverted.ref).toBe(second.ref);
  expect(
    timeline.record({
      ...step,
      kind: "edit-intent",
      editId: "stale-three",
      candidateRef: third.ref,
      paths: [path],
    }),
  ).toEqual({ kind: "refused", reason: "invalid-event" });
  const fourth = edit(reverted.ref, 4, "to-four");
  const read = timeline.read();
  if (read.kind !== "verified") throw Error(read.reason);
  expect(
    read.checkpoint.snapshots.filter(({ ref }) => ref === second.ref),
  ).toHaveLength(1);
  expect(read.checkpoint.records.at(-1)?.event).toMatchObject({
    kind: "edit-observed",
    candidateRef: fourth.ref,
  });
  expect(fixture.git("diff", "--cached")).toBe("");

  // When the same contents return after an intervening review, the earlier ancestry is stale
  const check = {
    candidateRef: fourth.ref,
    passed: true,
    output: "Fourth version checked",
  };
  timeline.save({
    ...step,
    kind: "check-started",
    checkId: "fourth-check",
    candidateRef: fourth.ref,
    recipe: code.recipe,
  });
  timeline.save({
    ...step,
    kind: "check-completed",
    checkId: "fourth-check",
    ...check,
  });
  timeline.reviewed({
    candidate: fourth,
    round: 1,
    check,
    earlier: [],
    findings: [],
  });
  const correction = {
    phase: "code",
    round: 2,
    editId: "new-parent",
    paths: [path],
  } as const;
  timeline.save({
    ...correction,
    kind: "edit-intent",
    candidateRef: fourth.ref,
  });
  fixture.workspace.apply([
    { path, content: source.replace("return 1", "return 2") },
  ]);
  const current = fixture.workspace.historyObservation();
  if (current.kind !== "observed") throw Error(current.reason);
  expect(
    timeline.record({
      ...correction,
      kind: "edit-observed",
      candidateRef: second.ref,
    }),
  ).toEqual({ kind: "refused", reason: "invalid-event" });

  // Then the same content under the current review parent gets its own verified snapshot
  const corrected = observedSnapshot({
    ...code,
    baselineRef: baseline.ref,
    parentRef: fourth.ref,
    files: current.files,
  });
  expect(corrected.ref).not.toBe(second.ref);
  timeline.save(
    { ...correction, kind: "edit-observed", candidateRef: corrected.ref },
    corrected,
  );
});

test("immediately reopens a normalized legacy dispute with all supported fields", (context) => {
  // Given a previous reviewed plan and a completed revision attempt
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const original = observedSnapshot(timeline.base);
  const plan = seedReviewedPlan(timeline);
  const revised = observedSnapshot({
    ...timeline.base,
    baselineRef: original.ref,
    parentRef: plan.ref,
    plan: { goal: "Return the agreed count once" },
  });
  const attempt = timeline.attempt(
    "plan",
    2,
    plan.ref,
    "plan-revision",
    "planner",
  );
  timeline.draft(revised, 2);

  // When an untyped legacy payload enters the same recording boundary
  const raw = {
    candidateRef: revised.ref,
    attempt,
    responses: [
      {
        id: "one",
        decision: "disputed",
        evidence: "Grounds",
        risk: "risk",
        trigger: "trigger",
      },
    ],
  };
  const saved = timeline.save({
    phase: "plan",
    round: 2,
    kind: "author-response",
    author: raw as unknown as AuthorObservation,
  });

  // Then both read paths recover the same cursor and normalized disposition
  const expected = { kind: "verified", checkpoint: saved };
  expect(timeline.read()).toEqual(expected);
  expect(
    inspectReviewHistory(fixture.report, timeline.identity, saved.cursor),
  ).toEqual(expected);
  expect(saved.records.at(-1)?.event).toMatchObject({
    kind: "author-response",
    author: {
      responses: [
        {
          id: "one",
          decision: "declined",
          disputed: true,
          legacyDecision: "disputed",
          evidence: "Grounds",
          risk: "risk",
          trigger: "trigger",
        },
      ],
    },
  });
});

test.for(["no earlier check", "different output", "identical output"] as const)(
  "refuses a later check substituted into a reviewer attempt with %s",
  (earlier, context) => {
    // Given a saved candidate and a role attempt that may have seen an earlier result
    const timeline = timelineFixture(historyFixture(context));
    const code = codeBaselineInput(timeline, seedReviewedPlan(timeline));
    const baseline = observedSnapshot(code);
    timeline.draft(baseline, 0);
    const candidate = observedSnapshot({ ...code, baselineRef: baseline.ref });
    timeline.draft(candidate, 1);
    const step = { phase: "code", round: 1 } as const;
    function recordCheck(checkId: string, output: string) {
      const check = { candidateRef: candidate.ref, passed: true, output };
      timeline.save({
        ...step,
        kind: "check-started",
        checkId,
        candidateRef: candidate.ref,
        recipe: code.recipe,
      });
      timeline.save({ ...step, kind: "check-completed", checkId, ...check });
      return check;
    }
    if (earlier !== "no earlier check")
      recordCheck("earlier", "First check completed");
    const reviewAttempt = timeline.attempt(
      step.phase,
      step.round,
      candidate.ref,
      "reviewed-before-check",
      "codeReviewer",
    );

    // When a later check result is substituted into that existing review attempt
    const check = recordCheck(
      "later",
      earlier === "identical output"
        ? "First check completed"
        : "Later check completed",
    );
    const review = timeline.reviewRound({
      candidate,
      round: 1,
      check,
      earlier: [],
      findings: [],
      reviewAttempt,
    });

    // Then the timeline refuses to record a review bound to future evidence
    expect(
      timeline.record({ ...step, kind: "review-recorded", review }),
    ).toEqual({ kind: "refused", reason: "invalid-event" });
    const read = timeline.read();
    if (read.kind !== "verified") throw Error(read.reason);
    expect(read.checkpoint.records.at(-1)?.event).toMatchObject({
      kind: "check-completed",
      checkId: "later",
    });
  },
);
