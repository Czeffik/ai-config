import { createHash } from "node:crypto";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import { validProfile } from "../../fixtures.js";

export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export const h0 = "a".repeat(40);
export const h1 = "b".repeat(40);
export function fixture(correctionLimit = 1) {
  const profile = validProfile();
  profile.limits.corrections = correctionLimit;
  const initial = {
    runId: "run",
    repository: "/fixture/repo",
    head: h0,
    owner: "operator-1",
    revision: 0,
    history: [],
    questions: [],
  };
  const saved = savePlan({
    state: initial,
    operator: "operator-1",
    digest,
    at: "2026-01-01T00:00:00Z",
    profile,
    plan: {
      author: "author",
      goal: "goal",
      constraints: [],
      acceptance: ["done"],
      cards: [
        {
          id: "card-1",
          outcome: "done",
          dependsOn: [],
          allowedFiles: ["src/**"],
        },
      ],
    },
  });
  if (saved.kind !== "saved") throw Error("save");
  const planRef = saved.state.history[0]!.ref;
  const common = {
    operator: "operator-1",
    digest,
    planRef,
    at: "2026-01-01T00:01:00Z",
  };
  const reviewed = reviewPlan({
    ...common,
    state: saved.state,
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "plan-review",
  });
  if (reviewed.kind !== "reviewed") throw Error("review");
  const approved = approvePlan({
    ...common,
    state: reviewed.state,
    approvalProofId: "approval",
  });
  if (approved.kind !== "approved") throw Error("approval");
  return {
    state: approved.state,
    planRef,
    digest,
    operator: "operator-1",
    authority: { actor: "operator-1", proofId: "session" },
    expectedVersion: 3,
    phase: "implementing",
    observedHead: h0,
    links: [],
    started: 0,
    spentUsd: "0",
    attemptId: "attempt",
    stepGeneration: 1,
    previousAttemptId: null,
    cardId: "card-1",
    uncertain: false,
    baseline: { kind: "none" },
    workerEffects: [],
    blockedCards: [],
    activeCards: [],
  };
}

export function workflowFixture(conflict = false) {
  const profile = validProfile();
  profile.limits.sessions = 8;
  profile.cards = ["A", "B", "C"].map((id) => ({
    id,
    allowedFiles: ["src/**"],
  }));
  const recipe = profile.checks[0]!;
  const stage = profile.checks[1]!;
  profile.checks = [
    ...["A", "B", "C"].map((id) => ({
      ...recipe,
      recipeId: `check-${id}`,
      scope: "card",
      cardId: id,
    })),
    stage,
  ];
  const initial = {
    runId: "run",
    repository: "/fixture/repo",
    head: h0,
    owner: "operator-1",
    revision: 0,
    history: [],
    questions: [],
  };
  const saved = savePlan({
    state: initial,
    operator: "operator-1",
    digest,
    at: "2026-01-01T00:00:00Z",
    profile,
    plan: {
      author: "author",
      goal: "goal",
      constraints: [],
      acceptance: ["done"],
      cards: ["A", "B", "C"].map((id) => ({
        id,
        outcome: "done",
        dependsOn: id === "B" ? ["A"] : [],
        ...(conflict && id === "C" ? { editConflicts: ["A"] } : {}),
        allowedFiles: ["src/**"],
      })),
    },
  });
  if (saved.kind !== "saved") throw Error("save");
  const planRef = saved.state.history[0]!.ref;
  const common = {
    operator: "operator-1",
    digest,
    planRef,
    at: "2026-01-01T00:01:00Z",
  };
  const reviewed = reviewPlan({
    ...common,
    state: saved.state,
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "plan-review",
  });
  if (reviewed.kind !== "reviewed") throw Error("review");
  const approved = approvePlan({
    ...common,
    state: reviewed.state,
    approvalProofId: "approval",
  });
  if (approved.kind !== "approved") throw Error("approval");
  const link = (cardId: string, parent: string, commit: string) => {
    const check = profile.checks.find((r) => r.cardId === cardId)!;
    const candidate = commit;
    return {
      id: `commit-${cardId}`,
      runId: "run",
      planRef,
      cardId,
      parent,
      commit,
      candidate,
      checkBindings: [
        { recipeId: check.recipeId, receiptId: `receipt-${cardId}` },
      ],
      attempts: { [check.recipeId]: `check-attempt-${cardId}` },
      checkReceipts: [
        {
          version: 1,
          kind: "check",
          id: `receipt-${cardId}`,
          runId: "run",
          planRef,
          recipeId: check.recipeId,
          attemptId: `check-attempt-${cardId}`,
          candidate,
          checkerDigest: profile.checker.digest,
          imageId: profile.checker.imageId,
          checkId: "npm-test",
          argv: check.argv,
          assertions: check.assertions,
          observedExitCode: 0,
          observedDigest: (check.assertions[1] as { digest: string }).digest,
          passed: true,
          scope: "card",
          cardId,
        },
      ],
      review: {
        version: 1,
        id: `review-${cardId}`,
        planRef,
        attemptId: `review-attempt-${cardId}`,
        candidate,
        reviewedRef: `candidate-${cardId}`,
        scope: "card",
        worker: `worker-${cardId}`,
        reviewer: `reviewer-${cardId}`,
        findings: [],
      },
    };
  };
  const hc = "c".repeat(40),
    ha = "d".repeat(40);
  const c = link("C", h0, hc),
    a = link("A", hc, ha);
  const input = {
    state: approved.state,
    planRef,
    digest,
    operator: "operator-1",
    authority: { actor: "operator-1", proofId: "session" },
    expectedVersion: 3,
    phase: "implementing",
    observedHead: ha,
    links: [c, a],
    started: 6,
    spentUsd: "0",
    attemptId: "attempt-B",
    stepGeneration: 1,
    previousAttemptId: null,
    cardId: "B",
    uncertain: false,
    baseline: { kind: "none" },
    workerEffects: [],
    blockedCards: [],
    activeCards: [],
  };
  return { profile, approved, planRef, input, c, a, hc, ha, link };
}

type Link = ReturnType<ReturnType<typeof workflowFixture>["link"]>;

export function codeReviewLookup(
  review: Link["review"],
  cardId: string | null,
  head: string,
  checkReceipts: readonly unknown[],
  workerAttemptId: string | null = cardId === null ? null : "impl-" + cardId,
) {
  const stored = {
    review,
    head,
    checkReceipts,
    workerAttemptId,
    workerGeneration: workerAttemptId ? 1 : null,
    kind: "code-review",
    runId: "run",
    cardId,
    outcome: "passed",
  };
  return (id: string) => (id === review.id ? stored : null);
}

export function integrationLookup(...links: Link[]) {
  return {
    integration: (id: string) => {
      const link = links.find((entry) => entry.id === id);
      if (!link) return null;
      const {
        runId,
        planRef,
        cardId,
        parent,
        candidate,
        commit,
        review,
        checkBindings,
        checkReceipts,
      } = link;
      return {
        link,
        observed: { commit, tree: candidate, parents: [parent], clean: true },
        correction: null,
        earlierCorrections: [],
        reservation: null,
        recheck: null,
        intent: {
          version: 1,
          runId,
          planRef,
          cardId,
          parent,
          commit,
          tree: candidate,
          reviewReceiptId: review.id,
          checkReceipts: checkBindings,
        },
        contributors: contributorLookup(planRef, [cardId])(),
        codeReview: codeReviewLookup(
          review,
          cardId,
          parent,
          checkReceipts,
        )(review.id)!,
      };
    },
  };
}

export function readyStep(
  generation = 1,
  previousAttemptId: string | null = null,
) {
  return (
    runId: string,
    planRef: string,
    role: "implementer" | "reviewer" | "correction",
    scope: "card" | "stage",
    cardId: string | null,
  ) => ({
    runId,
    planRef,
    role,
    scope,
    cardId,
    generation,
    status: "eligible",
    previousAttemptId,
    retryAuthorized: previousAttemptId !== null,
  });
}

export function contributorLookup(planRef: string, cards: readonly string[]) {
  return () =>
    cards.map((cardId) => ({
      runId: "run",
      planRef,
      cardId,
      attemptId: `impl-${cardId}`,
      actor: `worker-${cardId}`,
      role: "implementer",
    }));
}

export function scheduling(
  phase = "implementing",
  corrections: string[] = [],
  blockedCards: string[] = [],
  workerEffects: { cardId: string; status: string }[] = [],
  checkedCardId: string | null = null,
) {
  return { phase, corrections, blockedCards, workerEffects, checkedCardId };
}

export function authors(
  planRef: string,
  cardId: string,
  worker = "worker",
  attemptId = "impl",
) {
  return () => [
    {
      runId: "run",
      planRef,
      cardId,
      attemptId: "original-impl",
      actor: "original",
      role: "implementer",
    },
    {
      runId: "run",
      planRef,
      cardId,
      attemptId,
      actor: worker,
      role: "correction",
    },
  ];
}

export function workerRecord(
  planRef: string,
  cardId: string,
  attemptId: string,
  head: string,
  claimId = "claim-" + cardId,
  generation = 1,
  status = "registered",
  path = "/worker-" + cardId,
) {
  return {
    runId: "run",
    planRef,
    cardId,
    role: "implementer",
    step: "implementer",
    scope: "card",
    attemptId,
    claimId,
    generation,
    path,
    head,
    status,
  };
}

export function checked(
  request: {
    planRef: string;
    observedHead: string;
    candidate: string;
    candidateRef: string;
    worker: string;
    workerAttemptId: string | null;
    scope: { kind?: string; cardId?: string };
    checkReceipts: readonly unknown[];
  },
  generation = 1,
  corrected = false,
) {
  return {
    runId: "run",
    planRef: request.planRef,
    head: request.observedHead,
    cardId: request.scope.cardId ?? null,
    phase: "checked",
    candidate: request.candidate,
    ref: request.candidateRef,
    worker: request.worker,
    workerAttemptId: request.workerAttemptId,
    workerGeneration: request.workerAttemptId ? generation : null,
    correctionAttemptId: corrected ? request.workerAttemptId : null,
    checkReceipts: request.checkReceipts,
    reviewAttemptId: null,
    reviewId: null,
  };
}
export function reviewed(
  review: {
    planRef: string;
    id: string;
    attemptId: string;
    candidate: string;
    reviewedRef: string;
    worker: string;
  },
  cardId: string | null,
  head: string,
  checks: readonly unknown[],
  attempt = cardId ? "impl-" + cardId : null,
  corrected = false,
  generation = 1,
) {
  return {
    ...checked(
      {
        planRef: review.planRef,
        observedHead: head,
        candidate: review.candidate,
        candidateRef: review.reviewedRef,
        worker: review.worker,
        workerAttemptId: attempt,
        scope: cardId ? { cardId } : {},
        checkReceipts: checks,
      },
      generation,
      corrected,
    ),
    phase: "reviewed",
    reviewAttemptId: review.attemptId,
    reviewId: review.id,
  };
}
export function assigned(
  planRef: string,
  candidate: string,
  stage = false,
  correction = false,
  worker = "worker",
) {
  const profile = validProfile();
  const recipe = profile.checks.find(
    (entry) => entry.scope === (stage ? "stage" : "card"),
  )!;
  const receipt = {
    version: 1,
    kind: "check",
    id: "check",
    runId: "run",
    planRef,
    recipeId: recipe.recipeId,
    attemptId: "checker",
    candidate,
    checkerDigest: profile.checker.digest,
    imageId: profile.checker.imageId,
    checkId: "npm-test",
    argv: recipe.argv,
    assertions: recipe.assertions,
    observedExitCode: 0,
    observedDigest: (recipe.assertions[1] as { digest: string }).digest,
    passed: true,
    ...(stage ? { scope: "stage" } : { scope: "card", cardId: "card-1" }),
  };
  return {
    ...reviewed(
      {
        planRef,
        id: correction ? "c1" : "r1",
        attemptId: "attempt",
        candidate,
        reviewedRef: "ref",
        worker,
      },
      stage ? null : "card-1",
      h0,
      [receipt],
      stage ? null : correction ? "attempt" : "impl",
      !stage,
    ),
    phase: correction ? "fixing" : "checked",
  };
}

export function blockerFacts(
  planRef: string,
  claim: {
    id: string;
    generation: number;
    cardId: string;
    attemptId: string;
    head: string;
  },
  question: {
    id: string;
    generation: number;
    text: string;
    consequence: string;
    recommendation: string;
    affectedIds: string[];
  },
  attemptId = claim.attemptId,
  role = "implementer",
) {
  const reservation = {
    runId: "run",
    planRef,
    cardId: claim.cardId,
    head: claim.head,
    claimId: claim.id,
    claimGeneration: claim.generation,
    ownerAttemptId: claim.attemptId,
    ownerActor: "worker",
    actor: role === "reviewer" ? "reviewer" : "worker",
    attemptId,
    role,
  };
  return {
    contributors: [
      {
        runId: "run",
        planRef,
        cardId: claim.cardId,
        role: "implementer",
        attemptId: claim.attemptId,
        actor: "worker",
      },
      ...(role === "correction"
        ? [
            {
              runId: "run",
              planRef,
              cardId: claim.cardId,
              role,
              attemptId,
              actor: "worker",
            },
          ]
        : []),
    ],
    reservation,
    result: {
      ...reservation,
      kind: "blocker",
      questionId: question.id,
      generation: question.generation,
      questionText: question.text,
      consequence: question.consequence,
      recommendation: question.recommendation,
      affectedIds: question.affectedIds,
      output: "preserved output",
    },
    effect: { attemptId, status: "verified-stopped" },
  };
}

export function clarification(
  plan:
    ReturnType<typeof fixture> | ReturnType<typeof workflowFixture>["input"],
  cardId: string,
  generation: number,
) {
  return {
    state: plan.state,
    digest: plan.digest,
    planRef: plan.planRef,
    operator: plan.operator,
    authority: plan.authority,
    expectedVersion: plan.expectedVersion,
    eventId: "answer-event",
    observedHead: plan.observedHead,
    links: plan.links,
    workerEffects: plan.workerEffects,
    question: {
      id: "q",
      generation,
      affectedCards: [cardId],
      text: "Which behavior?",
      askedAt: "2026-01-01T00:01:00Z",
      answer: null,
    },
    generation,
    answer: "clarify",
    answerKind: "clarification",
    at: "2026-01-01T00:02:00Z",
  };
}
