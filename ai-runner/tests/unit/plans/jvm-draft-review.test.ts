import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  approveDraftPlan,
  approvePlan,
  answerQuestion,
  askQuestion,
  attachDraftReview,
  draftReviewDigests,
  draftReviewQuestionsDigest,
  replan,
  reviewPlan,
  savePlan,
  type PlanState,
} from "../../../src/domain/plans/lifecycle.js";
import { authorizeRecordedPlan } from "../../../src/domain/plans/transition.js";
import { draftReviewVector } from "../../fixtures/draft-review.js";
import { jvmProfile } from "../../fixtures/jvm-profile.js";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const time = (seconds: number) =>
  `2026-12-27T12:00:${String(seconds).padStart(2, "0")}Z`;

function draft(previous?: PlanState) {
  const profile = jvmProfile();
  const operator = profile.identity.operator;
  const repository = profile.target.repository;
  const head = profile.target.mainTip;
  const saved = savePlan({
    operator,
    digest,
    at: time(previous ? 10 : 0),
    profile,
    state: previous ?? {
      runId: "run-1",
      repository,
      head,
      owner: operator,
      revision: 0,
      history: [],
      questions: [],
    },
    plan: {
      author: "planner-1",
      goal: "Upgrade the application",
      constraints: [],
      acceptance: ["The container serves the health endpoint"],
      cards: profile.cards.map((card) => ({
        ...card,
        outcome: "Upgrade the application",
        dependsOn: [],
      })),
    },
  });
  if (saved.kind !== "saved") throw Error("No saved JVM plan");
  return saved.state;
}

function reviewScenario(state = draft(), previouslyUsedThread?: string) {
  const vector = draftReviewVector();
  const plan = state.history.at(-1)!;
  if (plan.profile.version !== 2) throw Error("Expected a JVM profile");
  const { runtime, policyVersion } = plan.profile;
  const { revision } = plan;
  const start = revision === 1 ? 0 : 10;
  const expectedStateVersion = revision === 1 ? 5 : 10;
  const request = {
    ...vector.request,
    accountId: runtime.billingPolicy.pricingSource.accountId,
    repository: state.repository,
    baseline: state.head,
    revision,
    expectedVersion: expectedStateVersion - 2,
    ownerId: state.owner,
    assignmentId: `assignment-${revision}`,
    attemptId: `attempt-${revision}`,
    reservationId: `reservation-${revision}`,
    policyVersion,
    issuerId: runtime.issuerId,
    packageDigest: runtime.packageDigest,
    reservedAt: time(start + 1),
    scope: {
      ...vector.request.scope,
      planRef: plan.ref,
      profileDigest: draftReviewDigests(plan.profile, digest).profileDigest,
      questionsDigest: draftReviewQuestionsDigest(state.questions, digest),
    },
    budgetPolicyDigest: draftReviewDigests(plan.profile, digest)
      .budgetPolicyDigest,
  };
  const observedAttempt = {
    threadId: previouslyUsedThread ?? `review-thread-${revision}`,
    invocationId: `invocation-${revision}`,
    attemptId: request.attemptId,
  };
  const provenance = {
    ...vector.provenance,
    threadId: observedAttempt.threadId,
    invocationId: observedAttempt.invocationId,
    request,
    ledgerEntryId: `review-ledger-${revision}`,
    launchedAt: time(start + 2),
    recordedAt: time(start + 5),
    stop: {
      ...vector.provenance.stop,
      ...observedAttempt,
      observedAt: time(start + 3),
    },
    charge: {
      ...vector.provenance.charge,
      ...observedAttempt,
      accountId: request.accountId,
      reservationId: request.reservationId,
      observedAt: time(start + 4),
    },
  };
  const result = {
    ...vector.result,
    scope: request.scope,
    findings: [vector.finding, { ...vector.finding, id: "finding-2" }],
  };
  const receipt = {
    ...vector.receipt,
    id: `receipt-${revision}`,
    provenance,
    result,
  };
  const command = {
    state,
    operator: state.owner,
    digest,
    planRef: plan.ref,
    at: time(start + 6),
    expectedStateVersion,
    receipt,
  };
  const facts = {
    stateVersion: expectedStateVersion,
    repository: state.repository,
    baseline: state.head,
    settlement: {
      currentRequest: request,
      receiptId: receipt.id,
      verifiedProvenance: provenance,
      verifiedResult: result,
    },
    freshThread: observedAttempt,
  };
  return { command, facts, receipt };
}

function approvalScenario(state?: PlanState) {
  const { command, facts, receipt } = reviewScenario(state);
  const reviewed = attachDraftReview(command, facts);
  if (reviewed.kind !== "reviewed") throw Error("No attached draft review");
  const { receipt: _receipt, ...planCommand } = command;
  const approvalProofId = "human-approval";
  return {
    command: {
      ...planCommand,
      state: structuredClone(reviewed.state),
      at: time(7),
      expectedStateVersion: 6,
      approvalProofId,
    },
    facts: {
      review: { ...facts, stateVersion: 6 },
      authority: {
        operator: command.operator,
        proofId: approvalProofId,
        planRef: command.planRef,
        reviewReceiptId: receipt.id,
      },
    },
    receipt,
  };
}

it("attaches a verified independent pass with every unchanged advisory finding", () => {
  // given: a saved draft, a stopped receipt and independent settlement and custody
  const { command, facts, receipt } = reviewScenario();
  const before = structuredClone(command.state);
  // when: the owner attaches the receipt for the exact saved revision
  const reviewed = attachDraftReview(command, facts);
  // then: the full receipt stays with the revision and callers keep their original inputs
  expect(reviewed).toMatchObject({
    kind: "reviewed",
    state: {
      history: [
        {
          status: "reviewed",
          review: {
            reviewer: receipt.provenance.request.reviewerId,
            receiptId: receipt.id,
            at: command.at,
            draftReceipt: receipt,
          },
          approval: null,
        },
      ],
    },
  });
  if (reviewed.kind !== "reviewed") throw Error("No attached draft review");
  expect(
    Object.isFrozen(
      reviewed.state.history[0]!.review?.draftReceipt?.result.findings[0],
    ),
  ).toBe(true);
  expect(Object.isFrozen(receipt.result.findings[0])).toBe(false);
  expect(command.state).toEqual(before);
});

it.each([
  ["run", { runId: "other-run" }],
  ["revision", { revision: 2 }],
  ["repository", { repository: "/other/repo" }],
  ["baseline", { baseline: "c".repeat(40) }],
  ["owner", { ownerId: "other-owner" }],
  ["author", { authorId: "other-author" }],
  ["issuer", { issuerId: "other-issuer" }],
  ["package", { packageDigest: `sha256:${"c".repeat(64)}` }],
  ["budget policy", { budgetPolicyDigest: `sha256:${"c".repeat(64)}` }],
  ["review policy", { policyVersion: "1" }],
  ["future reservation version", { expectedVersion: 6 }],
] as const)(
  "rejects a matching settlement for the wrong %s",
  (_label, change) => {
    // given: a receipt and independent settlement that agree with each other
    const { command, facts, receipt } = reviewScenario();
    const request = { ...facts.settlement.currentRequest, ...change };
    const provenance = { ...receipt.provenance, request };
    // when: both observations point to a different plan or runtime fact
    const result = attachDraftReview(
      { ...command, receipt: { ...receipt, provenance } },
      {
        ...facts,
        settlement: {
          ...facts.settlement,
          currentRequest: request,
          verifiedProvenance: provenance,
        },
      },
    );
    // then: agreement between receipt and settlement cannot substitute for current binding
    expect(result.kind).toBe("rejected");
  },
);

it.each(["planRef", "profileDigest"] as const)(
  "rejects a fully matching receipt bound to a different %s",
  (field) => {
    // given: independently verified scope for a different plan or profile
    const { command, facts, receipt } = reviewScenario();
    const scope = {
      ...receipt.result.scope,
      [field]: `sha256:${"c".repeat(64)}`,
    };
    const request = { ...facts.settlement.currentRequest, scope };
    const provenance = { ...receipt.provenance, request };
    const result = { ...receipt.result, scope };
    // when: the owner tries to reuse it for the current plan
    const decision = attachDraftReview(
      { ...command, receipt: { ...receipt, provenance, result } },
      {
        ...facts,
        settlement: {
          ...facts.settlement,
          currentRequest: request,
          verifiedProvenance: provenance,
          verifiedResult: result,
        },
      },
    );
    // then: the current canonical plan and profile bindings take precedence
    expect(decision.kind).toBe("rejected");
  },
);

it("requires current custody, state version, baseline and complete provenance", () => {
  // given: several independently missing or stale observations for the same draft
  const { command, facts, receipt } = reviewScenario();
  const { freshThread: _freshThread, ...noFreshThread } = facts;
  // when: the owner attempts to attach with an incomplete or stale observation
  // then: every attempt fails before producing a reviewed state
  for (const observed of [
    null,
    noFreshThread,
    {
      ...facts,
      freshThread: { ...facts.freshThread, invocationId: "prior-invocation" },
    },
    { ...facts, stateVersion: 6 },
    { ...facts, baseline: "c".repeat(40) },
    { ...facts, settlement: { ...facts.settlement, verifiedResult: null } },
    { ...facts, settlement: { ...facts.settlement, receiptId: "another" } },
  ])
    expect(attachDraftReview(command, observed).kind).toBe("rejected");
  for (const candidate of [
    { ...command, operator: "somebody-else" },
    { ...command, at: time(4) },
    { ...command, receipt: { passed: true } },
    { ...command, receipt: { ...receipt, version: 1 } },
    {
      ...command,
      receipt: { ...receipt, result: { ...receipt.result, findings: [] } },
    },
  ])
    expect(attachDraftReview(candidate, facts).kind).toBe("rejected");
});

it.each([
  ["self review", { reviewerId: "planner-1" }],
  ["author thread", { authorThreadId: "review-thread-1" }],
  ["review outside the saved draft", { reservedAt: "2026-12-27T11:59:59Z" }],
  ["different billing account", { accountId: "another-account" }],
] as const)("rejects %s even with corroborating input", (_label, change) => {
  // given: an ineligible request and accompanying observation
  const { command, facts, receipt } = reviewScenario();
  const request = { ...facts.settlement.currentRequest, ...change };
  const provenance = {
    ...receipt.provenance,
    request,
    charge: { ...receipt.provenance.charge, accountId: request.accountId },
  };
  // when: the issuer facts and receipt both report the same ineligible request
  const decision = attachDraftReview(
    { ...command, receipt: { ...receipt, provenance } },
    {
      ...facts,
      settlement: {
        ...facts.settlement,
        currentRequest: request,
        verifiedProvenance: provenance,
      },
    },
  );
  // then: the decision refuses to attach
  expect(decision.kind).toBe("rejected");
});

it.each([
  ["disputed", "nice-to-have"],
  ["changes-required", "must-fix"],
  ["changes-required", "should-fix"],
  ["pass", "must-fix"],
] as const)("rejects a %s verdict reporting %s", (verdict, priority) => {
  // given: the review has an unresolved or contradictory finding
  const { command, facts, receipt } = reviewScenario();
  const result = {
    ...receipt.result,
    verdict,
    findings: [{ ...receipt.result.findings[0], priority }],
  };
  // when: the owner supplies it as a pass with independent observations
  const decision = attachDraftReview(
    { ...command, receipt: { ...receipt, result } },
    { ...facts, settlement: { ...facts.settlement, verifiedResult: result } },
  );
  // then: unresolved work never becomes approval evidence
  expect(decision.kind).toBe("rejected");
});

it("replays only identical, currently verified attachment evidence", () => {
  // given: an already attached receipt and a later observation of the same state
  const { command, facts, receipt } = reviewScenario();
  const reviewed = attachDraftReview(command, facts);
  if (reviewed.kind !== "reviewed") throw Error("No attached draft review");
  const replay = {
    ...command,
    state: reviewed.state,
    expectedStateVersion: 6,
    at: time(7),
  };
  const current = { ...facts, stateVersion: 6 };
  // when: the same pass or a replacement for the same revision is attached again
  const replacement = { ...receipt, id: "replacement-receipt" };
  // then: only the verified original replays, with no timestamp or finding rewrite
  expect(attachDraftReview(replay, current)).toEqual({
    kind: "replayed",
    state: reviewed.state,
  });
  expect(attachDraftReview(replay, facts).kind).toBe("rejected");
  expect(attachDraftReview(replay, null).kind).toBe("rejected");
  expect(
    attachDraftReview(
      { ...replay, receipt: replacement },
      {
        ...current,
        settlement: { ...current.settlement, receiptId: replacement.id },
      },
    ).kind,
  ).toBe("rejected");
});

it("retains invalidated review evidence and refuses to reuse its thread for a new revision", () => {
  // given: an attached review followed by a replacement plan
  const { command, facts } = reviewScenario();
  const reviewed = attachDraftReview(command, facts);
  if (reviewed.kind !== "reviewed") throw Error("No attached draft review");
  const {
    receipt: _receipt,
    expectedStateVersion: _version,
    ...prior
  } = command;
  const invalidated = replan({
    ...prior,
    state: reviewed.state,
    at: time(8),
    reason: "Changed requirement",
  });
  if (invalidated.kind !== "replanned") throw Error("No invalidated draft");
  const replacement = draft(invalidated.state);
  // when: reissued evidence names the new revision but still uses the former thread
  const reused = reviewScenario(
    replacement,
    command.receipt.provenance.threadId,
  );
  // then: a repeated thread is refused
  expect(attachDraftReview(reused.command, reused.facts).kind).toBe("rejected");
  // when: another attempt uses a new thread
  const fresh = reviewScenario(replacement);
  const attached = attachDraftReview(fresh.command, fresh.facts);
  // then: the prior revision and receipt survive the new attachment
  expect(attached.kind).toBe("reviewed");
  if (attached.kind !== "reviewed") throw Error("No new attached review");
  expect(attached.state.history[0]).toEqual(invalidated.state.history[0]);
});

it.each([1, 4])(
  "rejects a pass when a new question was resolved at second %i",
  (second) => {
    // given: a saved draft and an outstanding planning question
    const { command, facts } = reviewScenario();
    const { state, operator } = command;
    const asked = askQuestion({
      state,
      operator,
      digest,
      at: time(1),
      questionId: "scope",
      consequence: "Health response",
      recommendation: "Keep current status",
    });
    if (asked.kind !== "asked") throw Error("No planning question");
    // when: the owner tries to attach a pass reserved before the question was answered
    const answered = answerQuestion({
      state: asked.state,
      operator,
      digest,
      at: time(second),
      questionId: "scope",
      generation: 1,
      answer: "Keep current status",
      answerKind: "clarification",
    });
    if (answered.kind !== "answered") throw Error("No planning answer");
    // then: both the unanswered and subsequently clarified plans require review
    const expectedStateVersion = command.expectedStateVersion + 2;
    expect(
      attachDraftReview(
        { ...command, state: asked.state, expectedStateVersion },
        { ...facts, stateVersion: expectedStateVersion },
      ).kind,
    ).toBe("rejected");
    expect(
      attachDraftReview(
        { ...command, state: answered.state, expectedStateVersion },
        { ...facts, stateVersion: expectedStateVersion },
      ).kind,
    ).toBe("rejected");
  },
);

it.each([
  ["0.1000000000000000001", "rejected"],
  ["0.1000000000000000000", "reviewed"],
  ["0.0999999999999999999", "reviewed"],
] as const)(
  "decides a settled draft charge of %s against the exact cap",
  (amountUsd, expected) => {
    // given: a verified settlement for a profile with a draft allocation of 0.1 USD
    const { command, facts, receipt } = reviewScenario();
    const provenance = {
      ...receipt.provenance,
      charge: { ...receipt.provenance.charge, amountUsd },
    };
    // when: the owner attaches the receipt with the independently verified amount
    const decision = attachDraftReview(
      { ...command, receipt: { ...receipt, provenance } },
      {
        ...facts,
        settlement: { ...facts.settlement, verifiedProvenance: provenance },
      },
    );
    // then: values over the approved allocation reject even if settlement verified them
    expect(decision.kind).toBe(expected);
  },
);

it("keeps review valid after a version advance without a planning change", () => {
  // given: a verified review whose reservation predates a noncontent update
  const { command, facts } = reviewScenario();
  const expectedStateVersion = command.expectedStateVersion + 2;
  // when: the owner attaches it with a current storage version and the same planning content
  const decision = attachDraftReview(
    { ...command, expectedStateVersion },
    { ...facts, stateVersion: expectedStateVersion },
  );
  // then: the storage version advance alone leaves the review eligible
  expect(decision.kind).toBe("reviewed");
});

it("rechecks the exact answered planning content at approval", () => {
  // given: an attached review that covers a resolved question
  const question = {
    id: "scope",
    generation: 1,
    askedAt: time(1),
    consequence: "Health response",
    recommendation: "Keep current status",
    answer: { text: "Keep current status", kind: "clarification", at: time(1) },
  } as const;
  const { command, facts } = approvalScenario({
    ...draft(),
    questions: [question],
  });
  // when: the current state has a different answer under the same plan reference and timestamps
  const altered = {
    ...question,
    answer: { ...question.answer, text: "Change health status" },
  };
  // then: only the answer covered by the attached review can be approved
  expect(approveDraftPlan(command, facts).kind).toBe("approved");
  expect(
    approveDraftPlan(
      { ...command, state: { ...command.state, questions: [altered] } },
      facts,
    ).kind,
  ).toBe("rejected");
});

it("revalidates approval and its replay without granting execution authority", async () => {
  // given: the owner has a reviewed plan, current trusted evidence and a human proof
  const { command, facts, receipt } = approvalScenario();
  const { expectedStateVersion: _version, ...legacy } = command;
  // when: the owner approves through the JVM decision
  const approved = approveDraftPlan(command, facts);
  // then: approval carries the exact reviewed receipt but grants no execution authority
  if (approved.kind !== "approved") throw Error("No approved JVM plan");
  expect(approved.state.history[0]).toMatchObject({
    status: "approved",
    review: { draftReceipt: receipt },
    approval: { operator: command.operator, proofId: command.approvalProofId },
  });
  expect(approvePlan(legacy).kind).toBe("rejected");
  const { approvalProofId: _proof, ...reviewCommand } = legacy;
  expect(
    reviewPlan({
      ...reviewCommand,
      state: draft(),
      author: "planner-1",
      reviewer: "reviewer-1",
      findings: [],
      reviewReceiptId: receipt.id,
    }).kind,
  ).toBe("rejected");
  const verify = vi.fn(async () => ({ kind: "verified" as const }));
  const authorization = await authorizeRecordedPlan(
    {
      command: {
        state: approved.state,
        digest,
        operator: command.operator,
        planRef: command.planRef,
        repository: command.state.repository,
        head: command.state.head,
      },
      expectedStateVersion: 7,
      authority: { actor: command.operator, proofId: command.approvalProofId },
    },
    { verify },
  );
  expect(authorization.kind).toBe("rejected");
  expect(verify).not.toHaveBeenCalled();
  // when: approval is requested again on the current state
  const replay = {
    ...command,
    state: approved.state,
    expectedStateVersion: 7,
    at: time(8),
  };
  const current = { ...facts, review: { ...facts.review, stateVersion: 7 } };
  // then: only identical approval evidence and current facts return the original result
  expect(approveDraftPlan(replay, current)).toEqual({
    kind: "replayed",
    state: approved.state,
  });
  expect(approveDraftPlan(replay, null).kind).toBe("rejected");
  expect(
    approveDraftPlan(
      { ...replay, approvalProofId: "other-proof" },
      {
        ...current,
        authority: { ...current.authority, proofId: "other-proof" },
      },
    ).kind,
  ).toBe("rejected");
});

it("refuses approval with missing, stale or substituted review linkage", () => {
  // given: a valid reviewed plan with proof for its exact receipt and version
  const { command, facts, receipt } = approvalScenario();
  const plan = command.state.history[0]!;
  const review = plan.review!;
  // when: the linkage or independently verified evidence is changed
  // then: none of the attempts produces an approval
  for (const changed of [
    null,
    {
      ...facts,
      review: { ...facts.review, stateVersion: 7 },
    },
    {
      ...facts,
      review: { ...facts.review, baseline: "c".repeat(40) },
    },
    {
      ...facts,
      review: {
        ...facts.review,
        settlement: {
          ...facts.review.settlement,
          verifiedResult: { ...receipt.result, findings: [] },
        },
      },
    },
  ])
    expect(approveDraftPlan(command, changed).kind).toBe("rejected");
  for (const changed of [
    { reviewer: review.reviewer, at: review.at, receiptId: review.receiptId },
    { ...review, receiptId: "different-receipt" },
    {
      ...review,
      draftReceipt: { ...receipt, result: { ...receipt.result, findings: [] } },
    },
  ])
    expect(
      approveDraftPlan(
        {
          ...command,
          state: { ...command.state, history: [{ ...plan, review: changed }] },
        },
        facts,
      ).kind,
    ).toBe("rejected");
});

it("requires a human approval proof for the current operator, plan and review", () => {
  // given: current trusted review evidence and an otherwise valid approval command
  const { command, facts } = approvalScenario();
  // when: the authority is missing or belongs to a different proof or scope
  // then: matching review facts alone never produce approval
  expect(approveDraftPlan(command, { review: facts.review }).kind).toBe(
    "rejected",
  );
  for (const change of [
    { operator: "other-owner" },
    { proofId: "other-proof" },
    { planRef: `sha256:${"c".repeat(64)}` },
    { reviewReceiptId: "other-review" },
  ])
    expect(
      approveDraftPlan(command, {
        ...facts,
        authority: { ...facts.authority, ...change },
      }).kind,
    ).toBe("rejected");
});
