import { expect, test } from "vitest";
import {
  evidenceRef,
  filesRef,
  reviewSubject,
  type ReviewAttempt,
} from "../../../src/domain/local-review-history.js";
import {
  assessReview,
  authorResponses,
  recordResponses,
  type Author,
  type ReleaseExclusion,
  type ReviewRound,
} from "../../../src/domain/local-review-policy.js";
import type { Snapshot } from "../../../src/domain/review/history/snapshots.js";
import { inspectReviewHistory } from "../../../src/infrastructure/review-history/store.js";
import {
  codeBaselineInput,
  observedSnapshot,
  timelineFixture,
} from "../../fixtures/review-history/timeline.js";
import {
  historyFixture,
  source,
} from "../../fixtures/review-history/workspace.js";

const emptyReview = {
  findings: [],
  risks: [],
  confirmations: [],
  rechecks: [],
};
const refusal = { kind: "refused", reason: "invalid-event" };

const missingCount = {
  id: "missing-count",
  duplicateKey: "exact-count",
  location: "plan.json",
  rule: "The agreed count is three",
  trigger: "The value is read",
  consequence: "The displayed count is wrong",
  evidence: "The result must be exactly three",
  issue: "Check the count shown to the user",
  fix: "Require the correct count",
  verification: "Verify the rendered count",
  kind: "observed-failure",
  severity: "major",
  priority: "must-fix",
  basis: "requirement",
  support: null,
  milestone: "inspection",
  milestoneReason: "The demo must display the true result",
} as const;

async function policyDraft(
  timeline: ReturnType<typeof timelineFixture>,
  findings: ReviewRound["review"]["findings"] = [],
  releaseOnly: readonly ReleaseExclusion[] = [],
) {
  const baseline = observedSnapshot(timeline.base);
  timeline.draft(baseline, 0);
  const candidate = observedSnapshot({
    ...timeline.base,
    baselineRef: baseline.ref,
    plan: {
      goal: "Return the agreed count",
      releaseOnly,
      demonstration: releaseOnly.length ? "Inspect the count locally" : null,
    },
  });
  timeline.draft(candidate, 1);
  const baselineRef = await filesRef(
    Object.fromEntries(
      baseline.files.map(({ path, content }) => [path, content]),
    ),
  );
  const attempt = timeline.attempt(
    "plan",
    1,
    candidate.ref,
    "planner-review",
    "planReviewer",
  );
  const subject = await reviewSubject(
    "plan",
    1,
    baselineRef,
    await evidenceRef("plan", candidate.plan),
    null,
    {
      attemptId: attempt.id,
      role: attempt.role,
      status: "completed",
      usageKnown: null,
    },
  );
  const evaluation = assessReview({
    prior: [],
    history: [],
    subject,
    review: { ...emptyReview, findings },
    authors: [],
    currentEvidence: {},
    mandatoryRules: [],
  });
  if (!evaluation) throw Error("Missing policy draft fixture");
  const review = {
    kind: "policy-review",
    phase: "plan",
    round: 1,
    candidateRef: candidate.ref,
    attemptId: attempt.id,
    evaluation,
  } as const;
  return { candidate, review };
}

test("recovers a policy draft, approval and separate evidence refs", async (context) => {
  // Given an exact plan snapshot and a completed independent reviewer
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const { candidate, review } = await policyDraft(timeline);
  const input = { phase: "plan", round: 1, planRef: candidate.ref } as const;
  expect(timeline.record({ ...input, kind: "approval-intent" })).toEqual(
    refusal,
  );

  // When the draft and the operator's decision are checkpointed
  expect(timeline.record({ ...review, attemptId: "unrelated" })).toEqual(
    refusal,
  );
  expect(
    timeline.record({
      ...review,
      evaluation: {
        ...review.evaluation,
        rawOutput: "Untrusted role payload",
      } as ReviewRound,
    }),
  ).toEqual({ kind: "refused", reason: "invalid-event" });
  timeline.save(review);
  timeline.save({ ...input, kind: "approval-intent" });
  const approved = timeline.save({
    ...input,
    kind: "approval-observed",
    decision: "approved",
  });

  // Then inspection retains the two references and the reviewed draft can parent code
  expect(
    approved.records.find(({ event }) => event.kind === "policy-review")?.event,
  ).toMatchObject(review);
  expect(review.evaluation.subject.candidateRef).not.toBe(candidate.ref);
  timeline.draft(observedSnapshot(codeBaselineInput(timeline, candidate)), 0);
  const read = timeline.read();
  if (read.kind !== "verified") throw Error(read.reason);
  expect(
    inspectReviewHistory(
      fixture.report,
      timeline.identity,
      read.checkpoint.cursor,
    ),
  ).toEqual(read);
});

test("retains an explicit contrary response and recheck when the plan is unchanged", async (context) => {
  // Given a reviewed draft that still needs a material obligation checked
  const timeline = timelineFixture(historyFixture(context));
  const { candidate, review } = await policyDraft(timeline, [missingCount]);
  timeline.save(review);
  const actor = timeline.attempt(
    "plan",
    2,
    candidate.ref,
    "planner.plan-2",
    "planner",
  );
  const response = {
    id: missingCount.id,
    decision: "declined",
    evidence: "The existing draft requires an exact count",
    verification: "The draft's result is checked against three",
  } as const;
  const author: Author = {
    attempt: {
      attemptId: actor.id,
      role: actor.role,
      status: "completed",
      usageKnown: null,
    },
    taskId: "plan-2",
    outputRef: await evidenceRef("author-output", response),
    planRef: review.evaluation.subject.candidateRef,
    written: [],
    responses: [response],
    criteria: [],
  };
  const explicit = {
    kind: "policy-responses",
    phase: "plan",
    round: 2,
    candidateRef: candidate.ref,
    attemptId: actor.id,
    responses: [response],
    summary: "Responded using the existing plan",
  } as const;
  expect(
    timeline.record({
      ...explicit,
      responses: [{ ...response, decision: "fixed" }],
    }),
  ).toEqual(refusal);
  timeline.save(explicit);
  const reviewer = timeline.attempt(
    "plan",
    2,
    candidate.ref,
    "planReviewer.plan-2",
    "planReviewer",
  );
  const subject = await reviewSubject(
    "plan",
    2,
    review.evaluation.subject.baselineRef,
    review.evaluation.subject.candidateRef,
    null,
    {
      attemptId: reviewer.id,
      role: reviewer.role,
      status: "completed",
      usageKnown: null,
    },
  );
  const recheck = {
    id: missingCount.id,
    decision: "resolved",
    evidence: "Confirmed that the existing draft checks the displayed value",
    verification: "Observe the assertion for exactly three",
  } as const;
  const evaluation = assessReview({
    prior: recordResponses(
      review.evaluation.comments,
      authorResponses(author, [response], subject.candidateRef),
      false,
    ),
    history: [review.evaluation],
    subject,
    review: { ...emptyReview, rechecks: [recheck] },
    authors: [author],
    currentEvidence: {},
    mandatoryRules: [],
    responseAttemptId: actor.id,
  });
  if (!evaluation) throw Error("Missing repeated plan evaluation");

  // When the next independent attempt reviews the same snapshot with the response
  const saved = timeline.save({
    ...review,
    round: 2,
    attemptId: reviewer.id,
    evaluation,
  });

  // Then the exact review and reply remain distinct and the draft is still eligible for approval
  expect(saved.snapshots).toHaveLength(2);
  expect(saved.records.at(-1)?.event).toMatchObject({
    evaluation: {
      comments: [
        {
          aliases: [missingCount.id],
          responses: [{ response }],
          rechecks: [{ result: recheck }],
          status: "resolved",
        },
      ],
    },
  });
  timeline.save({
    phase: "plan",
    round: 2,
    kind: "approval-intent",
    planRef: candidate.ref,
  });
});

test("binds every policy reviewer to its exact check and permits a no-edit follow-up", async (context) => {
  // Given the reviewed plan, two candidate versions and a checked current version
  const timeline = timelineFixture(historyFixture(context));
  const { candidate: plan, review: planning } = await policyDraft(timeline);
  timeline.save(planning);
  const approval = { phase: "plan", round: 1, planRef: plan.ref } as const;
  timeline.save({ ...approval, kind: "approval-intent" });
  timeline.save({
    ...approval,
    kind: "approval-observed",
    decision: "approved",
  });
  const code = codeBaselineInput(timeline, plan);
  const baseline = observedSnapshot(code);
  timeline.draft(baseline, 0);
  const first = observedSnapshot({ ...code, baselineRef: baseline.ref });
  timeline.draft(first, 1);
  const changedFiles = (count: number) =>
    code.files.map((file) => ({
      ...file,
      content:
        file.content === source
          ? source.replace("return 1", `return ${count}`)
          : file.content,
    }));
  const current = observedSnapshot({
    ...code,
    baselineRef: baseline.ref,
    files: changedFiles(2),
  });
  timeline.draft(current, 1);
  const check = { passed: false, output: "The agreed count is three" };
  function recordCheck(candidate: Snapshot, round: number, checkId: string) {
    const step = {
      phase: "code",
      round,
      checkId,
      candidateRef: candidate.ref,
    } as const;
    timeline.save({ ...step, kind: "check-started", recipe: candidate.recipe });
    timeline.save({ ...step, kind: "check-completed", ...check });
  }
  const candidateRef = await evidenceRef("candidate", current.ref);
  async function reviewEvent(
    round: number,
    reviewed: Snapshot,
    id: string,
    logicalRef = candidateRef,
    discussion: Pick<ReviewRound, "review" | "comments"> = {
      review: emptyReview,
      comments: [],
    },
  ) {
    const attempt = timeline.attempt(
      "code",
      round,
      reviewed.ref,
      id,
      "codeReviewer",
    );
    const reviewer: ReviewAttempt = {
      attemptId: attempt.id,
      role: attempt.role,
      status: "completed",
      usageKnown: null,
    };
    return {
      kind: "policy-review",
      phase: "code",
      round,
      candidateRef: reviewed.ref,
      attemptId: attempt.id,
      evaluation: {
        subject: await reviewSubject(
          "code",
          round,
          planning.evaluation.subject.baselineRef,
          logicalRef,
          check,
          reviewer,
        ),
        ...discussion,
      },
    } as const;
  }

  // When an old snapshot or a later completion is substituted into a report
  recordCheck(first, 1, "old-check");
  expect(timeline.record(await reviewEvent(1, first, "stale-review"))).toEqual(
    refusal,
  );
  recordCheck(current, 1, "current-check");
  const legacy = timeline.reviewRound({
    candidate: current,
    round: 1,
    earlier: [],
    findings: [],
    check: { ...check, candidateRef: current.ref },
  });
  expect(
    timeline.record({
      phase: "code",
      round: 1,
      kind: "review-recorded",
      review: legacy,
    }),
  ).toEqual(refusal);
  const firstEvent = await reviewEvent(1, current, "first-review");
  const firstReview = {
    ...firstEvent,
    evaluation: assessReview({
      prior: [],
      history: [],
      subject: firstEvent.evaluation.subject,
      review: {
        ...emptyReview,
        findings: [{ ...missingCount, location: "src/Counter.java" }],
      },
      authors: [],
      currentEvidence: {},
      mandatoryRules: [],
    }),
  };
  if (!firstReview.evaluation) throw Error("Missing first code evaluation");
  timeline.save({ ...firstReview, evaluation: firstReview.evaluation });
  const author = timeline.attempt(
    "code",
    2,
    current.ref,
    "corrector.correction-1",
    "corrector",
  );
  const response = {
    kind: "policy-responses",
    phase: "code",
    round: 2,
    attemptId: author.id,
    candidateRef: current.ref,
    responses: [
      {
        id: missingCount.id,
        decision: "declined",
        evidence: "The agreed count already has a check",
        verification: "Review the candidate's count assertion",
      },
    ],
  } as const;
  expect(timeline.record({ ...response, candidateRef: first.ref })).toEqual(
    refusal,
  );
  expect(
    timeline.record({ ...response, attemptId: firstReview.attemptId }),
  ).toEqual(refusal);
  timeline.save(response);
  expect(
    timeline.record({ ...response, summary: "A conflicting reply" }),
  ).toEqual(refusal);
  const followup = await reviewEvent(2, current, "same-candidate-review");
  const correction: Author = {
    attempt: {
      attemptId: author.id,
      role: author.role,
      status: "completed",
      usageKnown: null,
    },
    taskId: "correction-1",
    outputRef: await evidenceRef("author-output", response.responses),
    planRef: null,
    written: [],
    responses: response.responses,
    criteria: [],
  };
  const recheck = {
    id: missingCount.id,
    decision: "open",
    evidence: "The check still fails",
    verification: "Read the exact assertion output",
  } as const;
  const secondEvaluation = assessReview({
    prior: recordResponses(
      firstReview.evaluation.comments,
      authorResponses(correction, response.responses, candidateRef),
      false,
    ),
    history: [firstReview.evaluation],
    subject: followup.evaluation.subject,
    review: { ...emptyReview, rechecks: [recheck] },
    authors: [correction],
    currentEvidence: {},
    mandatoryRules: [],
    responseAttemptId: author.id,
  });
  if (!secondEvaluation) throw Error("Missing independent no-edit code review");
  const saved = timeline.save({ ...followup, evaluation: secondEvaluation });
  expect(saved.records.at(-1)?.event).toMatchObject({
    evaluation: { comments: [{ rechecks: [{ result: recheck }] }] },
  });

  // Then a revised snapshot uses that candidate as its parent and requires its own check
  const revised = observedSnapshot({
    ...code,
    baselineRef: baseline.ref,
    parentRef: current.ref,
    files: changedFiles(3),
  });
  timeline.draft(revised, 3);
  const revisedRef = await evidenceRef("candidate", revised.ref);
  const unchecked = await reviewEvent(
    3,
    revised,
    "unchecked-review",
    revisedRef,
  );
  recordCheck(revised, 3, "revised-check");
  expect(timeline.record(unchecked)).toEqual(refusal);
  const checked = await reviewEvent(3, revised, "checked-review", revisedRef);
  expect(timeline.record(checked)).toEqual(refusal);
  timeline.save({
    ...checked,
    evaluation: { ...checked.evaluation, comments: secondEvaluation.comments },
  });
});

test.for([
  {
    name: "explicit owner decision",
    asksOwner: true,
    excluded: true,
    accepted: true,
  },
  {
    name: "release deferral outside the exclusion",
    asksOwner: false,
    excluded: false,
    accepted: true,
  },
  {
    name: "release deferral covered by the exclusion",
    asksOwner: false,
    excluded: true,
    accepted: false,
  },
])(
  "validates withheld corrections for $name",
  async ({ asksOwner, excluded, accepted }, context) => {
    // Given a reviewed code snapshot with two material obligations
    const fixture = historyFixture(context);
    const timeline = timelineFixture(fixture);
    const releaseFinding = {
      ...missingCount,
      id: "release-proof",
      duplicateKey: "release-proof",
      rule: "Independent environment signoff",
      milestone: "release",
      milestoneReason:
        "The demonstration and release have separate environments",
    } as const;
    const exclusion = {
      duplicateKey: releaseFinding.duplicateKey,
      rule: releaseFinding.rule,
      reason: releaseFinding.milestoneReason,
    };
    const { candidate: plan, review: planning } = await policyDraft(
      timeline,
      [],
      excluded ? [exclusion] : [],
    );
    timeline.save(planning);
    const approval = { phase: "plan", round: 1, planRef: plan.ref } as const;
    timeline.save({ ...approval, kind: "approval-intent" });
    timeline.save({
      ...approval,
      kind: "approval-observed",
      decision: "approved",
    });
    const code = codeBaselineInput(timeline, plan);
    const baseline = observedSnapshot(code);
    timeline.draft(baseline, 0);
    const candidate = observedSnapshot({ ...code, baselineRef: baseline.ref });
    timeline.draft(candidate, 1);
    const step = {
      phase: "code",
      round: 1,
      candidateRef: candidate.ref,
    } as const;
    const check = { passed: false, output: "The count needs correction" };
    timeline.save({
      ...step,
      kind: "check-started",
      checkId: "initial-check",
      recipe: candidate.recipe,
    });
    timeline.save({
      ...step,
      kind: "check-completed",
      checkId: "initial-check",
      ...check,
    });
    const reviewer = timeline.attempt(
      "code",
      1,
      candidate.ref,
      "codeReviewer.candidate-1",
      "codeReviewer",
    );
    const subject = await reviewSubject(
      "code",
      1,
      planning.evaluation.subject.baselineRef,
      await evidenceRef("candidate", candidate.ref),
      check,
      {
        attemptId: reviewer.id,
        role: reviewer.role,
        status: "completed",
        usageKnown: null,
      },
    );
    const evaluation = assessReview({
      prior: [],
      history: [],
      subject,
      authors: [],
      currentEvidence: {},
      mandatoryRules: [],
      review: {
        ...emptyReview,
        findings: [
          { ...missingCount, location: fixture.production },
          releaseFinding,
        ],
      },
    });
    if (!evaluation) throw Error("Missing mixed material review fixture");
    timeline.save({
      ...step,
      kind: "policy-review",
      attemptId: reviewer.id,
      evaluation,
    });
    const author = timeline.attempt(
      "code",
      2,
      candidate.ref,
      "corrector.correction-1",
      "corrector",
    );

    // When the corrector proposes a fix alongside a decision that may interrupt the whole batch
    const response = {
      ...step,
      round: 2,
      kind: "policy-responses",
      attemptId: author.id,
      responses: [
        {
          id: missingCount.id,
          decision: "fixed",
          evidence: "Proposed the correct value",
          verification: "Check the proposed value",
        },
        asksOwner
          ? {
              id: releaseFinding.id,
              decision: "decision-requested" as const,
              question: "Can the independent environment be made available?",
              impact: "The release remains blocked",
            }
          : {
              id: releaseFinding.id,
              decision: "deferred" as const,
              risk: "Release coverage is unverified",
              trigger: "The independent environment becomes available",
            },
      ],
    } as const;
    expect(timeline.record(response)).toEqual(refusal);
    for (const withheldPaths of [
      [],
      [fixture.production, fixture.production],
      ["../outside.java"],
    ])
      expect(timeline.record({ ...response, withheldPaths })).toEqual(refusal);
    const withheld = { ...response, withheldPaths: [fixture.production] };
    const saved = timeline.record(withheld);

    // Then only a material owner decision permits retaining the withheld proposal
    if (!accepted) {
      expect(saved).toEqual(refusal);
      return;
    }
    if (saved.kind !== "saved")
      throw Error("Missing withheld correction checkpoint");
    expect(saved.checkpoint.records.at(-1)?.event).toMatchObject(withheld);
    expect(saved.checkpoint.pending).toEqual([]);
    expect(saved.checkpoint.snapshots.at(-1)).toEqual(candidate);
    expect(
      timeline.record({
        ...step,
        round: 2,
        kind: "edit-intent",
        editId: "withheld-edit",
        paths: withheld.withheldPaths,
      }),
    ).toEqual(refusal);
    expect(
      timeline.record({
        ...step,
        round: 2,
        kind: "attempt-started",
        attemptId: "unauthorized-review",
        role: "codeReviewer",
        taskId: "candidate-2",
        requested: null,
      }),
    ).toEqual(refusal);
    const stopped = timeline.save({
      phase: "code",
      round: 2,
      kind: "stopped",
      reason: "The corrector identified an owner decision.",
      possiblePaths: [],
    });
    expect(
      inspectReviewHistory(fixture.report, timeline.identity, stopped.cursor),
    ).toMatchObject({ kind: "verified", checkpoint: stopped });
  },
);
