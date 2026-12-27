import { aroundEach, expect, it } from "vitest";
import {
  recheckOutput,
  workerOutput,
} from "../../../src/interfaces/roles/correction.js";
import {
  mapRoleResult,
  prepareRoleRequest,
} from "../../../src/interfaces/roles/index.js";
import { findings } from "../../fixtures/roles/assignments.js";
import {
  reviewerAdmission,
  correctionAdmission,
  checkCorrectionAdmission,
} from "../../fixtures/roles/reviews.js";
import { runProtocol, settled } from "../../fixtures/roles/protocol.js";
import { freshReviewLedger } from "../../fixtures/roles/sqlite-review.js";
import { correctionLedger } from "../../fixtures/roles/sqlite-correction.js";
import { withRoleWorkspace } from "../../fixtures/roles/workspace.js";

aroundEach(withRoleWorkspace);

async function examinedCard() {
  const input = await reviewerAdmission("card");
  const prior = prepareRoleRequest(input);
  if (prior.kind !== "prepared") throw Error(JSON.stringify(prior));
  const observed = await runProtocol(prior, {
    kind: "review",
    findings: [findings["must-fix"], findings["should-fix"]],
  });
  using ledger = await freshReviewLedger(input, prior);
  const settlement = ledger.current(settled(prior, observed));
  const result = mapRoleResult(prior, settlement);
  if (result.kind !== "review-observed" || !observed.binding)
    throw Error(JSON.stringify(result));
  const recorded = await ledger.record(settlement, result.observation);
  const blocking = recorded.completion?.evidence.review;
  if (blocking?.kind !== "blocked") throw Error(JSON.stringify(blocking));
  return correctionAdmission(
    prior,
    blocking.findings.flatMap(({ reports }) => reports),
    observed.binding,
  );
}

const responses = [
  {
    id: "incorrect-refund",
    decision: "fixed",
    evidence: "Use the deducted amount.",
  },
  {
    id: "missing-deduction-test",
    decision: "fixed",
    evidence: "Exercise the deduction.",
  },
] as const;

async function positiveCorrection() {
  // given: two blocking findings from a prior independently checked review
  const flow = await examinedCard();
  const prepared = prepareRoleRequest(flow.input);
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  // when: the correction responds to both findings and independently stops
  const observed = await runProtocol(prepared, {
    kind: "correction",
    responses,
  });
  expect(observed.prompt).toMatchObject({
    role: "correction",
    task: {
      correction: {
        findings: [
          { id: "incorrect-refund", severity: "must-fix" },
          { id: "missing-deduction-test", severity: "should-fix" },
        ],
        requiredIds: ["incorrect-refund", "missing-deduction-test"],
      },
    },
  });
  using ledger = await correctionLedger(flow.input, prepared);
  const settlement = ledger.current(settled(prepared, observed));
  const result = mapRoleResult(prepared, settlement);
  if (result.kind !== "correction-observed" || !observed.binding)
    throw Error(JSON.stringify(result));
  const output = workerOutput.parse(result.output);
  const recorded = await ledger.record(settlement, result.observation, output);
  expect(recorded).toMatchObject({
    phase: "fixing",
    check: { kind: "reserved" },
  });
  if (!recorded.completion)
    throw Error("expected durable correction completion");
  const observation = recorded.completion.evidence.observation;
  if (observation.result.kind !== "candidate")
    throw Error("expected candidate");
  const input = await flow.recheck(
    {
      attemptId: prepared.request.assignment.attemptId,
      observationId: observation.observationId,
      worker: prepared.request.assignment.actor,
      tree: observation.result.tree,
      output,
    },
    observed.binding,
  );

  return { prepared, input, worker: recorded.completion, output };
}

it("sends both blocking findings through correction, fresh checks, and independent recheck", async () => {
  const { prepared, input } = await positiveCorrection();
  // then: the new review uses the distinct checked candidate and the complete required set
  const recheck = prepareRoleRequest(input);
  if (recheck.kind !== "prepared") throw Error(JSON.stringify(recheck));
  expect(recheck.request.outputMode).toEqual({
    kind: "review-and-recheck",
    correctionId: "recheck-B",
  });
  expect(recheck.request.assignment.sessionId).not.toBe(
    prepared.request.assignment.sessionId,
  );
  expect(recheck.request.assignment.input).not.toBe(
    prepared.correction?.reservation.originalTree,
  );
  const verdict = await runProtocol(recheck, {
    kind: "recheck",
    reviewFindings: [],
    findings: responses.map(({ id }) => ({
      id,
      decision: "resolved",
      evidence: "Verified on fresh tree.",
    })),
  });
  const recorded = settled(recheck, verdict);
  expect(mapRoleResult(recheck, recorded)).toMatchObject({
    kind: "review-observed",
    observation: { result: { kind: "review", submission: { findings: [] } } },
    output: { kind: "recheck", findings: expect.any(Array) },
  });
  // and: a reused checker receipt cannot authorize a recheck pass
  expect(
    prepareRoleRequest({
      ...input,
      correction: {
        ...input.correction!,
        previousChecks:
          recheck.approval.kind === "ordinary-review"
            ? recheck.approval.expected.proof.records
            : [],
      },
    }),
  ).toMatchObject({
    kind: "paused",
    reason: "correction-evidence-unavailable",
  });
});

it("records verified stop and incomplete correction output for inspection", async () => {
  const { input } = await examinedCard();
  const prepared = prepareRoleRequest(input);
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  using ledger = await correctionLedger(input, prepared);
  const observed = await runProtocol(prepared, {
    kind: "correction",
    responses: [responses[0]],
  });
  const result = mapRoleResult(
    prepared,
    ledger.current(settled(prepared, observed)),
  );
  if (result.kind !== "correction-observed")
    throw Error(JSON.stringify(result));
  expect(
    ledger.recordRejected(
      result.observation,
      workerOutput.parse(result.output),
    ),
  ).toMatchObject({
    phase: "paused",
    rejection: {
      observation: result.observation,
      rejection: {
        reason: "finding-ids-mismatch",
        output: { responses: [responses[0]] },
      },
    },
  });
});

it("maps a confirmed failing check to a correction with no review finding obligations", async () => {
  // given: the real decision issued a bounded correction on a failed card check
  const input = await checkCorrectionAdmission();
  const prepared = prepareRoleRequest(input);
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  // when: the SDK returns the scoped correction output
  const observed = await runProtocol(prepared, {
    kind: "correction",
    responses: [],
  });
  // then: the runner has a fresh candidate to check and no correction finding receipt
  expect(observed.prompt).toMatchObject({
    task: {
      correction: {
        checks: [{ passed: false }],
        findings: [],
        requiredIds: [],
      },
    },
  });
  expect(mapRoleResult(prepared, settled(prepared, observed))).toMatchObject({
    kind: "eligible",
    intent: { state: "candidate-pending" },
  });
});

it.each(["must-fix", "should-fix", "zero-findings", "reopened"] as const)(
  "persists one stopped dual-evidence reviewer with %s",
  async (kind) => {
    // given: an independently stopped correction with a fresh check and a reserved reviewer
    const { input, worker, output } = await positiveCorrection();
    const review = prepareRoleRequest(input);
    if (review.kind !== "prepared") throw Error(JSON.stringify(review));
    using ledger = await freshReviewLedger(input, review, worker, output);
    // when: one locked SDK turn reports all targeted dispositions and its ordinary findings
    const outcome = await runProtocol(review, {
      kind: "recheck",
      findings: responses.map(({ id }, index) => ({
        id,
        decision: kind === "reopened" && index === 0 ? "reopened" : "resolved",
        evidence: "confirmed",
      })),
      reviewFindings:
        kind === "must-fix" || kind === "should-fix"
          ? [{ ...findings[kind], id: "new-regression" }]
          : [],
    });
    expect(outcome.sdk.kind).toBe("completed");
    const submission = ledger.current(settled(review, outcome));
    const mapped = mapRoleResult(review, submission);
    expect(mapped.kind).toBe("review-observed");
    if (mapped.kind !== "review-observed") throw Error(JSON.stringify(mapped));
    // then: existing SQLite records both distinct gates from that same stopped observation
    const recorded = await ledger.record(
      submission,
      mapped.observation,
      recheckOutput.parse(mapped.output),
    );
    if (kind === "reopened") {
      expect(recorded.general.kind).toBe("passed");
      expect(recorded.recheck).toBeNull();
      expect(recorded.correctionOutcome).toMatchObject({
        outcome: { kind: "blocked" },
      });
      expect(recorded.codeReview).toBeNull();
      expect(recorded.phase).toBe("paused");
      return;
    }
    expect(recorded.recheck).toMatchObject({ outcome: "passed" });
    if (kind === "zero-findings") {
      expect(recorded.general.kind).toBe("passed");
      expect(recorded.codeReview).toMatchObject({
        outcome: "passed",
        review: { findings: [] },
      });
      expect(recorded.phase).toBe("reviewed");
    } else {
      expect(recorded.general.kind).toBe("blocked");
      expect(recorded.codeReview).toBeNull();
      expect(recorded.phase).toBe("paused");
    }
  },
);

it("retains each obligation once when the same original review triggers a later correction", async () => {
  // given: an independently checked candidate with a second correction from the same review source
  const { input } = await positiveCorrection();
  const current = input.correction!;
  const prior = {
    ...(current.reservation as object),
    attemptId: "earlier-correction",
    recheckId: "earlier-recheck",
  };
  // when: supplying the canonical catalog or repeated copies of the same evidence
  for (const sourceReviews of [
    current.sourceReviews,
    [...current.sourceReviews, ...current.sourceReviews],
  ]) {
    const prepared = prepareRoleRequest({
      ...input,
      correction: { ...current, earlier: [prior], sourceReviews },
    });
    // then: original source and required IDs retain their identity across attempts
    expect(prepared).toMatchObject({
      kind: "prepared",
      correction: { requiredIds: responses.map(({ id }) => id) },
    });
  }
});

it.each(["missing", "duplicate", "foreign", "absent-review"] as const)(
  "rejects %s dual-review evidence without creating a passing observation",
  async (kind) => {
    // given: two original finding obligations on the freshly checked correction
    const { input, worker, output } = await positiveCorrection();
    const prepared = prepareRoleRequest(input);
    if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
    using ledger = await freshReviewLedger(input, prepared, worker, output);
    const valid = responses.map(({ id }) => ({
      id,
      decision: "resolved",
      evidence: "confirmed",
    }));
    const first = valid[0]!;
    const second = valid[1]!;
    const findings =
      kind === "missing"
        ? [first]
        : kind === "duplicate"
          ? [first, first]
          : kind === "foreign"
            ? [first, { ...second, id: "foreign-finding" }]
            : valid;
    // when: the locked SDK streams incomplete or misbound evidence
    const observed = await runProtocol(prepared, {
      kind: "recheck",
      findings,
      ...(kind === "absent-review" ? {} : { reviewFindings: [] }),
    });
    const result = mapRoleResult(
      prepared,
      ledger.current(settled(prepared, observed)),
    );
    // then: targeted ID errors pause and an omitted ordinary array cannot decode
    if (kind === "absent-review") {
      expect(observed.sdk.kind).toBe("unknown");
      expect(result).not.toMatchObject({ kind: "review-observed" });
    } else {
      expect(observed.sdk.kind).toBe("completed");
      if (result.kind !== "review-observed")
        throw Error(JSON.stringify(result));
      expect(
        ledger.recordRejected(
          result.observation,
          recheckOutput.parse(result.output),
        ),
      ).toMatchObject({
        phase: "paused",
        rejection: {
          rejection: { reason: "finding-ids-mismatch", output: { findings } },
        },
      });
    }
  },
);

it.each(["card", "stage"] as const)(
  "persists a genuine first zero-finding %s review before deciding the receipt",
  async (scope) => {
    const input = await reviewerAdmission(scope);
    const review = prepareRoleRequest(input);
    if (review.kind !== "prepared") throw Error(JSON.stringify(review));
    using ledger = await freshReviewLedger(input, review);
    const success = await runProtocol(review, { kind: "review", findings: [] });
    const current = ledger.current(settled(review, success));
    expect(current.facts).not.toHaveProperty("review");
    const mapped = mapRoleResult(review, current);
    expect(mapped.kind).toBe("review-observed");
    if (mapped.kind !== "review-observed") throw Error(JSON.stringify(mapped));
    const outcome = await ledger.record(current, mapped.observation);
    expect(outcome.phase).toBe("reviewed");
    expect(outcome.codeReview).toMatchObject({
      outcome: "passed",
      review: { findings: [] },
    });
  },
);

it.each([
  ["card", "role-pause", null],
  ["stage", "role-pause", null],
  ["card", "role-pause", "must-fix"],
  ["card", "role-pause", "should-fix"],
  ["stage", "role-pause", "must-fix"],
  ["card", "owner-hold", null],
  ["stage", "changed-checks", null],
] as const)(
  "settles the late ordinary %s review with %s and finding %s",
  async (scope, hold, severity) => {
    // given: an independently checked candidate with an uncertain reviewer exit
    const input = await reviewerAdmission(scope);
    const review = prepareRoleRequest(input);
    if (review.kind !== "prepared") throw Error(JSON.stringify(review));
    using ledger = await freshReviewLedger(input, review);
    const finding = severity ? { ...findings[severity], scope } : null;
    const sdk = await runProtocol(review, {
      kind: "review",
      findings: finding ? [finding] : [],
    });
    const stopped = settled(review, sdk);
    const uncertain = ledger.current({
      ...stopped,
      sdk: {
        ...stopped.sdk,
        kind: "unknown",
        exit: "unknown",
        reason: "awaiting-stop",
      },
      command: {
        ...stopped.command,
        observationId: "uncertain-ordinary-observation",
        transitionId: "uncertain-ordinary-transition",
        eventId: "uncertain-ordinary-event",
      },
    });
    const unknown = mapRoleResult(review, uncertain);
    if (unknown.kind !== "eligible") throw Error(JSON.stringify(unknown));
    await ledger.recordUncertainty(
      uncertain,
      unknown.intent.evidence.observation,
    );
    const recovery = ledger.current(stopped);
    const mapped = mapRoleResult(review, recovery);
    if (
      mapped.kind !== "review-observed" ||
      mapped.observation.result.kind !== "review"
    )
      throw Error(JSON.stringify(mapped));
    // when: settling that same reservation after the late stop is verified
    if (hold === "owner-hold") ledger.holdForOwner();
    if (hold === "changed-checks") ledger.removeCurrentChecks();
    const outcome = await ledger.record(recovery, mapped.observation);
    const stageBlocked = scope === "stage" && severity !== null;
    // then: keep the exact stopped result linked to its original uncertain observation
    expect(outcome).toMatchObject({
      completion: {
        evidence: { observation: mapped.observation },
        state: stageBlocked
          ? "paused"
          : severity
            ? "correction-required"
            : "review-evidence",
        reconciles: {
          evidence: {
            observation: { observationId: uncertain.command.observationId },
          },
        },
      },
    });
    if (hold === "role-pause" && !stageBlocked) {
      expect(outcome.phaseAfterCompletion).toBe("checked");
      expect(outcome.phase).toBe(severity ? "fixing" : "reviewed");
      const kind = finding ? "blocked" : "passed";
      expect(outcome.general).toMatchObject({ kind });
      expect(outcome.recordedReview).toMatchObject({
        result: { kind },
        submission: mapped.observation.result.submission,
      });
      if (finding) {
        const assignment = review.request.assignment;
        expect(outcome.correctionTrigger).toMatchObject({
          evidence: {
            id: assignment.reviewId,
            attemptId: assignment.attemptId,
            candidate: assignment.input,
            findings: [{ id: finding.id, severity }],
          },
        });
        expect(outcome.codeReview).toBeNull();
      } else {
        expect(outcome.codeReview).toMatchObject({
          outcome: "passed",
          review: { findings: [] },
        });
        expect(outcome.correctionTrigger).toBeNull();
      }
    } else {
      expect(outcome.phaseAfterCompletion).toBe("paused");
      expect(outcome.phase).toBe("paused");
      expect(outcome.recordedReview).toBeNull();
      expect(outcome.correctionTrigger).toBeNull();
      expect(outcome.codeReview).toBeNull();
    }
  },
);

it.each([false, true])(
  "reconciles the independently stopped dual review with a separately verified start %s",
  async (verifyStart) => {
    // given: one reserved reviewer whose launch settled with uncertain exit
    const { input, worker, output } = await positiveCorrection();
    const review = prepareRoleRequest(input);
    if (review.kind !== "prepared") throw Error(JSON.stringify(review));
    using ledger = await freshReviewLedger(input, review, worker, output);
    const success = await runProtocol(review, {
      kind: "recheck",
      reviewFindings: [],
      findings: responses.map(({ id }) => ({
        id,
        decision: "resolved",
        evidence: "confirmed",
      })),
    });
    const stopped = settled(review, success);
    const uncertain = ledger.current({
      ...stopped,
      sdk: {
        ...stopped.sdk,
        kind: "unknown",
        exit: "unknown",
        reason: "awaiting-stop",
      },
      command: {
        ...stopped.command,
        observationId: "uncertain-observation",
        transitionId: "uncertain-transition",
        eventId: "uncertain-event",
      },
    });
    const unknown = mapRoleResult(review, uncertain);
    if (unknown.kind !== "eligible") throw Error(JSON.stringify(unknown));
    await ledger.recordUncertainty(
      uncertain,
      unknown.intent.evidence.observation,
    );

    // when: the same reserved attempt's stopped observation becomes available
    if (verifyStart) await ledger.observeStart();
    const recovery = ledger.current(stopped);
    expect(recovery.facts.previous).toMatchObject({ state: "uncertain" });
    expect(recovery.facts.role.state).toBe(
      verifyStart ? "observed" : "uncertain",
    );
    for (const change of [
      { observationId: uncertain.command.observationId },
      { eventId: uncertain.command.eventId },
      { transitionId: uncertain.command.transitionId },
    ]) {
      expect(
        mapRoleResult(review, {
          ...recovery,
          command: { ...recovery.command, ...change },
        }),
      ).toMatchObject({
        kind: "rejected",
        reason: "stale-role-response",
      });
    }
    const previous = recovery.facts.previous!;
    expect(
      mapRoleResult(review, {
        ...recovery,
        facts: {
          ...recovery.facts,
          previous: {
            ...previous,
            expected: {
              ...previous.expected,
              reservation: {
                ...previous.expected.reservation,
                id: "another-reservation",
              },
            },
          },
        },
      }),
    ).toMatchObject({ kind: "rejected", reason: "stale-role-response" });
    expect(
      mapRoleResult(review, {
        ...recovery,
        facts: {
          ...recovery.facts,
          previous: { ...previous, effect: "observed" },
        },
      }),
    ).toMatchObject({ kind: "rejected", reason: "stale-role-response" });
    expect(
      mapRoleResult(review, {
        ...recovery,
        ordinaryCheck: { ...recovery.ordinaryCheck!, gate: null },
      }),
    ).toMatchObject({ kind: "paused", reason: "checked-candidate-stale" });
    const recovered = mapRoleResult(review, recovery);
    expect(recovered.kind).toBe("review-observed");
    if (recovered.kind !== "review-observed")
      throw Error(JSON.stringify(recovered));
    // then: both gates settle from that original reserved review only once
    const outcome = await ledger.record(
      recovery,
      recovered.observation,
      recheckOutput.parse(recovered.output),
    );
    expect(outcome).toMatchObject({
      phase: "reviewed",
      recheck: { outcome: "passed" },
      completion: {
        reconciles: {
          evidence: {
            observation: { observationId: uncertain.command.observationId },
          },
        },
      },
    });
  },
);

it.each(["disputed", "fixed"] as const)(
  "persists %s F4 correction evidence before SQLite decides check admission",
  async (decision) => {
    // given: a correction launched through the real ledger from a retained blocking review
    const { input } = await examinedCard();
    const prepared = prepareRoleRequest(input);
    if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
    using ledger = await correctionLedger(input, prepared);
    // when: the locked SDK stops with exactly the reserved finding responses
    const entries = [{ ...responses[0], decision }, responses[1]];
    const observed = await runProtocol(prepared, {
      kind: "correction",
      responses: entries,
    });
    expect(observed.sdk.kind).toBe("completed");
    const candidateTree =
      decision === "disputed"
        ? prepared.correction?.reservation.originalTree
        : undefined;
    const settlement = ledger.current(
      settled(prepared, observed, candidateTree),
    );
    const mapped = mapRoleResult(prepared, settlement);
    expect(mapped).toMatchObject({
      kind: "correction-observed",
      observation: { exit: "stopped" },
      output: { responses: entries },
    });
    if (mapped.kind !== "correction-observed")
      throw Error(JSON.stringify(mapped));
    // then: only the trusted ledger decides whether a following check can start
    const verdict = await ledger.record(
      settlement,
      mapped.observation,
      workerOutput.parse(mapped.output),
    );
    if (decision === "disputed") {
      expect(verdict.phase).toBe("paused");
      expect(verdict.outcome).toMatchObject({
        outcome: { kind: "paused" },
        submission: { responses: entries },
      });
      expect(verdict.check).toMatchObject({ kind: "rejected" });
    } else {
      expect(verdict.phase).toBe("fixing");
      expect(verdict.outcome).toBeNull();
      expect(verdict.check).toMatchObject({ kind: "reserved" });
    }
  },
);

it.each(["reviewer", "correction"] as const)(
  "persists a genuine stopped %s blocker before recording the owner question",
  async (role) => {
    const input =
      role === "reviewer"
        ? await reviewerAdmission("card")
        : (await examinedCard()).input;
    const prepared = prepareRoleRequest(input);
    if (
      prepared.kind !== "prepared" ||
      prepared.request.assignment.scope.kind !== "card"
    )
      throw Error(JSON.stringify(prepared));
    using ledger =
      role === "reviewer"
        ? await freshReviewLedger(input, prepared)
        : await correctionLedger(input, prepared);
    const cardId = prepared.request.assignment.scope.cardId;
    const question = {
      id: "currency-question",
      generation: 1,
      text: "Which currency applies?",
      consequence: "The result changes.",
      recommendation: "Use settlement currency.",
      affectedIds: [cardId],
    };
    const observed = await runProtocol(prepared, { kind: "blocker", question });
    expect(observed.sdk).toMatchObject({ kind: "blocker", exit: "stopped" });
    const current = ledger.current(settled(prepared, observed));
    expect(current.facts).not.toHaveProperty("blocker");
    const result = mapRoleResult(prepared, current);
    expect(result.kind).toBe("blocker-observed");
    if (result.kind !== "blocker-observed") throw Error(JSON.stringify(result));
    expect(
      await ledger.recordQuestion(current, result.observation),
    ).toMatchObject({
      asked: { kind: "asked", questionId: question.id, affectedIds: [cardId] },
      pending: [
        { id: question.id, generation: 1, text: question.text, answer: null },
      ],
    });
  },
);

it.each([
  ["card", "duplicate-finding-id"],
  ["stage", "duplicate-finding-id"],
  ["dual", "duplicate-finding-id"],
  ["dual-with-missing-target", "duplicate-finding-id"],
  ["card", "finding-scope-mismatch"],
  ["card", "advisory-finding-severity"],
  ["card", "conflicting-finding-classification"],
] as const)(
  "retains and settles a stopped %s review with %s",
  async (kind, failure) => {
    const flow = kind.startsWith("dual") ? await positiveCorrection() : null;
    const input =
      flow?.input ??
      (await reviewerAdmission(kind === "stage" ? "stage" : "card"));
    const prepared = prepareRoleRequest(input);
    if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
    using ledger = await freshReviewLedger(
      input,
      prepared,
      flow?.worker,
      flow?.output,
    );
    const finding = {
      id: "f",
      duplicateKey: "d",
      origin: "o",
      scope: kind === "stage" ? "stage" : "card",
      location: "l",
      severity: "major",
      priority: "should-fix",
      rule: "r",
      trigger: "t",
      impact: "i",
      evidence: "e",
      reproduction: "p",
      resolution: "x",
    };
    const ordinary =
      failure === "duplicate-finding-id"
        ? [finding, finding]
        : failure === "finding-scope-mismatch"
          ? [{ ...finding, scope: "stage" }]
          : failure === "advisory-finding-severity"
            ? [{ ...finding, priority: "nice-to-have" }]
            : [finding, { ...finding, id: "second", priority: "must-fix" }];
    const targets = responses
      .slice(0, kind === "dual-with-missing-target" ? 1 : 2)
      .map(({ id }) => ({ id, decision: "resolved", evidence: "e" }));
    const observed = await runProtocol(
      prepared,
      flow
        ? { kind: "recheck", reviewFindings: ordinary, findings: targets }
        : { kind: "review", findings: ordinary },
    );
    expect(observed.sdk).toMatchObject({ kind: "completed", exit: "stopped" });
    const result = mapRoleResult(
      prepared,
      ledger.current(settled(prepared, observed)),
    );
    if (result.kind !== "review-observed") throw Error(JSON.stringify(result));
    const output = flow ? recheckOutput.parse(result.output) : undefined;
    const rejected = ledger.recordRejected(result.observation, output);
    expect(rejected).toMatchObject({
      phase: "paused",
      spentUsd: null,
      usage: [],
      effect: "observed",
      completion: null,
      codeReview: null,
      recheck: null,
      audit: expect.arrayContaining([
        expect.objectContaining({
          kind: "role-output-rejected",
          evidence: {
            observationId: result.observation.observationId,
            reason: "invalid-review-output",
            failure,
          },
        }),
      ]),
      rejection: {
        observation: result.observation,
        rejection: {
          reason: "invalid-review-output",
          failure,
          output: output ?? null,
        },
      },
    });
    if (kind === "card" && failure === "duplicate-finding-id") {
      expect(
        await ledger.replan({
          actor: input.launch.assignment.actor,
          proofId: "unverified-owner",
        }),
      ).toMatchObject({ kind: "rejected" });
      expect(ledger.state()).toMatchObject({
        phase: "paused",
        rejection: rejected.rejection,
      });
      expect(await ledger.replan()).toMatchObject({ kind: "recorded" });
      expect(ledger.state()).toMatchObject({
        phase: "planning",
        rejection: rejected.rejection,
      });
    }
  },
);

it("retains uncertainty until exact stopped malformed review evidence is available", async () => {
  // given: a genuine but invalid final response bound to the reserved ordinary reviewer
  const input = await reviewerAdmission("card");
  const prepared = prepareRoleRequest(input);
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  using ledger = await freshReviewLedger(input, prepared);
  const duplicate = findings["should-fix"];
  const sdk = await runProtocol(prepared, {
    kind: "review",
    findings: [duplicate, duplicate],
  });
  expect(sdk.sdk).toMatchObject({ kind: "completed", exit: "stopped" });
  const stopped = settled(prepared, sdk);
  const current = ledger.current(stopped);
  const candidate = mapRoleResult(prepared, current);
  if (
    candidate.kind !== "review-observed" ||
    candidate.observation.result.kind !== "review"
  )
    throw Error(JSON.stringify(candidate));
  // when: SQLite receives an unbound identity or has only an uncertain process observation
  expect(ledger.observe({ ...candidate.observation, exit: "unknown" })).toBe(
    "conflict",
  );
  expect(
    ledger.observe({
      ...candidate.observation,
      result: {
        kind: "review",
        submission: {
          ...(candidate.observation.result.submission as object),
          tree: "a".repeat(40),
        },
      },
    }),
  ).toBe("conflict");
  expect(ledger.state()).toMatchObject({
    phase: "checked",
    effect: "executing",
    rejection: null,
  });
  const uncertain = ledger.current({
    ...stopped,
    sdk: {
      ...stopped.sdk,
      kind: "unknown",
      exit: "unknown",
      reason: "unconfirmed-exit",
    },
    command: {
      ...stopped.command,
      observationId: "unknown-review-observation",
      transitionId: "unknown-review-transition",
      eventId: "unknown-review-event",
    },
  });
  const unknown = mapRoleResult(prepared, uncertain);
  if (unknown.kind !== "eligible") throw Error(JSON.stringify(unknown));
  await ledger.recordUncertainty(
    uncertain,
    unknown.intent.evidence.observation,
  );
  expect(ledger.state()).toMatchObject({
    phase: "paused",
    effect: "uncertain",
    completion: { state: "uncertain" },
    rejection: null,
    usage: [],
  });
  // then: only the later exact stop releases the effect while retaining the historical uncertainty
  const mapped = mapRoleResult(prepared, ledger.current(stopped));
  if (mapped.kind !== "review-observed") throw Error(JSON.stringify(mapped));
  expect(ledger.recordRejected(mapped.observation, undefined)).toMatchObject({
    phase: "paused",
    effect: "observed",
    completion: { state: "uncertain" },
    codeReview: null,
    rejection: {
      observation: mapped.observation,
      rejection: {
        reason: "invalid-review-output",
        failure: "duplicate-finding-id",
      },
    },
  });
});
