import { vi } from "vitest";
import {
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
  type OrdinaryCheckSubject,
} from "../../../src/domain/coordination/ordinary-checks.js";
import type {
  OrdinaryReviewReservation,
  OrdinaryVerificationPort,
  OrdinaryVerificationRecord,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import {
  reviewResultEvidence,
  type ReviewResultIntent,
} from "../../../src/domain/delivery/review-result.js";
import {
  machineReceipt,
  type JvmBuildFacts,
} from "../../../src/domain/evidence.js";
import type { ReviewFacts } from "../../../src/domain/review/contract.js";
import { jvmReceiptFixture } from "../../fixtures/jvm-contracts.js";
import { jvmChainFixture } from "../delivery/jvm-links-fixture.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";

async function checkFixture(scope: "card" | "stage") {
  const f = jvmOrdinaryChecks();
  const { link, historical, proof: history } = jvmChainFixture();
  const stage = scope === "stage";
  const subject: OrdinaryCheckSubject = stage
    ? {
        ...f.subject,
        phase: "ordinary-stage",
        origin: null,
        clean: true,
        sourceId: "committed-stage",
        head: link.commit,
        ref: f.profile.target.branch,
      }
    : f.subject;
  const facts: JvmBuildFacts = stage
    ? {
        ...f.facts,
        phase: subject.phase,
        sourceId: subject.sourceId,
        head: subject.head,
        source: {
          kind: "verified-commit",
          revision: subject.head,
          abbreviatedRevision: "ccccccc",
          revisionCount: 21,
        },
      }
    : f.facts;
  if (stage) {
    const mainTip = f.profile.target.mainTip;
    f.updateRun({
      subject,
      links: [link],
      phase: "checking",
      target: {
        owner: f.owner,
        pin: null,
        observedVersion: f.run().version,
        branches: {
          repository: f.owner.repository,
          taskRef: `refs/heads/${subject.ref}`,
          taskHead: subject.head,
          mainRef: "refs/heads/main",
          mainTip,
        },
        ancestors: { taskHead: subject.head, mainTip, base: mainTip },
      },
    });
    f.port.ordinaryJvmBuildFacts.mockReturnValue(facts);
  }
  const checks = { ...f.port, ...(stage ? historical : {}) };
  const recipe = f.profile.checks.find((entry) => entry.scope === scope)!;
  const request = { ...f.request(), subject, recipeId: recipe.recipeId };
  if (
    (await reserveOrdinaryCheck(request, f.digest, checks)).kind !== "reserved"
  )
    throw Error("No checker reservation");
  const observation = f.observe();
  if (stage) {
    const { cardId: _card, ...base } = jvmReceiptFixture();
    f.updateExecution({
      subject,
      receipt: machineReceipt.parse({
        ...base,
        id: "stage-check-receipt",
        attemptId: observation.attemptId,
        runId: f.owner.runId,
        planRef: f.owner.planRef,
        scope,
        recipeId: recipe.recipeId,
        candidate: subject.head,
        candidateKind: "head",
        source: facts.source,
        artifact: { ...base.artifact, applicationVersion: "1.21.ccccccc" },
      }),
    });
  }
  if (
    (await recordOrdinaryCheck(observation, checks, f.digest)).kind !==
    "recorded"
  )
    throw Error("No checker settlement");
  const checked = ordinaryCheckProof(
    f.owner,
    f.run().version,
    f.digest,
    checks,
  );
  return {
    f,
    subject,
    facts,
    checks,
    contributors: history.contributors,
    checked,
  };
}

export async function jvmOrdinaryReviewFixture(scope: "card" | "stage") {
  const { f, subject, facts, checks, contributors, checked } =
    await checkFixture(scope);
  const check = f.record()!.execution.receipt;
  const origin = subject.origin;
  const cardId = origin?.cardId ?? null;
  const worker = origin?.worker ?? "stage-worker";
  const reviewer = "independent-reviewer";
  const attemptId = "new-review-attempt";
  const reviewId = "new-review-id";
  const review = {
    version: 1 as const,
    id: reviewId,
    attemptId,
    planRef: f.owner.planRef,
    candidate: subject.tree,
    reviewedRef: subject.ref,
    scope,
    worker,
    reviewer,
    findings: [],
  };
  const common = () => ({
    state: f.run().state,
    digest: f.digest,
    planRef: f.owner.planRef,
    operator: f.run().state.owner,
    authority: f.request().authority,
    expectedVersion: f.run().version,
  });
  const checkedCommand = () => ({
    ...common(),
    observedHead: subject.head,
    observedTree: subject.tree,
    observedRef: subject.ref,
    candidate: subject.tree,
    links: f.run().links,
    checkBindings: [{ recipeId: check.recipeId, receiptId: check.id }],
    checkReceipts: [check],
    attempts: { [check.recipeId]: check.attemptId },
    workerEffects: [],
  });
  const reserveRequest = () => ({
    ...checkedCommand(),
    phase: "checked",
    scope: cardId ? { kind: "card", cardId } : { kind: "stage" },
    candidateRef: subject.ref,
    worker,
    workerAttemptId: origin?.attemptId ?? null,
    reviewer,
    attemptId,
    assignmentId: "review-assignment",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "review-reserved",
    workerExited: true,
    started: 1,
    spentUsd: "0",
    uncertain: false,
  });
  const f7aAssignment = {
    worker,
    reviewer,
    scope,
    ref: subject.ref,
    tree: subject.tree,
  };
  const resultRequest = (findings: unknown[] = []) => ({
    ...common(),
    phase: "checked",
    kind: "review",
    attemptId,
    eventId: "review-recorded",
    submission: {
      reviewId,
      reviewer,
      ref: subject.ref,
      tree: subject.tree,
      findings,
    },
  });
  const stageRequest = () => ({
    ...checkedCommand(),
    phase: "reviewed",
    clean: true,
    review: codeReview?.review ?? review,
    verificationId: "verified-stage",
    eventId: "stage-verified",
  });
  let current = {
    runId: f.owner.runId,
    planRef: f.owner.planRef,
    phase: "checked",
    cardId,
    head: subject.head,
    candidate: subject.tree,
    ref: subject.ref,
    worker,
    workerAttemptId: origin?.attemptId ?? null,
    workerGeneration: origin?.generation ?? null,
    correctionAttemptId: null,
    checkReceipts: [check],
    jvmBuild: checked?.proof.jvmBuild,
    reviewAttemptId: null as string | null,
    reviewId: null as string | null,
  };
  let reservation: OrdinaryReviewReservation | null = null;
  let settlement: {
    intent: ReviewResultIntent;
    expected: OrdinaryReviewReservation["expected"];
    recordedVersion: number;
  } | null = null;
  let codeReview: OrdinaryVerificationRecord["review"] | null = null;
  let verification: OrdinaryVerificationRecord | null = null;
  function updateRun(phase: "checked" | "reviewed" | "paused" | "verified") {
    f.updateRun({ phase, version: f.run().version + 1 });
  }
  const reviewFacts: ReviewFacts = {
    reviewAssignment: () => f7aAssignment,
    reviewSubmissionBound: () => true,
    reviewRecorded: () => settlement !== null,
    correctionAssignment: () => null,
    correctionSubmissionBound: () => false,
    correctionRecorded: () => false,
    requirementChanged: () => false,
  };
  const port = {
    ...checks,
    currentSubject: vi.fn(() => current),
    contributors: vi.fn((): unknown =>
      origin
        ? [
            {
              runId: f.owner.runId,
              planRef: f.owner.planRef,
              cardId,
              attemptId: origin.attemptId,
              actor: worker,
              role: "implementer",
            },
          ]
        : contributors,
    ),
    activeEffects: () => [],
    schedule: () => ({
      phase: f.run().phase,
      checkedCardId: cardId,
      corrections: [],
      blockedCards: [],
      workerEffects: [],
    }),
    step: () => ({
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      scope,
      cardId,
      role: "reviewer",
      generation: 1,
      status: "eligible",
      previousAttemptId: null,
      retryAuthorized: false,
    }),
    ordinaryReview: vi.fn((id: string) =>
      reservation?.intent.attemptId === id ? reservation : null,
    ),
    ordinaryReviewSettlement: vi.fn((id: string) =>
      settlement?.intent.attemptId === id ? settlement : null,
    ),
    assignment: () =>
      reservation && {
        subject: current,
        kind: "review-assignment",
        runId: f.owner.runId,
        planRef: f.owner.planRef,
        scope,
        cardId,
        candidate: subject.tree,
        ref: subject.ref,
        attemptId,
        submissionId: reviewId,
        worker,
        reviewer,
      },
    codeReview: vi.fn(() => codeReview),
    ordinaryVerification: vi.fn((id: string) =>
      verification?.verification.id === id ? verification : null,
    ),
    verificationPosition: () => ({
      currentId: verification?.verification.id ?? null,
      readyId: null,
    }),
    reserveReview: vi.fn(async (value: OrdinaryReviewReservation) => {
      if (f.run().version !== value.intent.expectedVersion)
        return { kind: "conflict" as const };
      reservation = value;
      current = { ...current, reviewAttemptId: attemptId, reviewId };
      updateRun("checked");
      return { kind: "recorded" as const };
    }),
    recordReview: vi.fn(
      async (
        intent: ReviewResultIntent,
        expected: OrdinaryReviewReservation["expected"],
      ) => {
        if (f.run().version !== intent.expectedVersion)
          return { kind: "conflict" as const };
        const evidence = reviewResultEvidence(intent);
        if (intent.result.kind === "passed" && !evidence)
          return { kind: "conflict" as const };
        updateRun(intent.result.kind === "passed" ? "reviewed" : "paused");
        settlement = { intent, expected, recordedVersion: f.run().version };
        if (intent.result.kind === "passed" && evidence) {
          current = { ...current, phase: "reviewed" };
          codeReview = {
            kind: "code-review",
            runId: f.owner.runId,
            cardId,
            head: subject.head,
            workerAttemptId: current.workerAttemptId,
            workerGeneration: current.workerGeneration,
            review: evidence,
            checkReceipts: intent.subject.checkReceipts,
            outcome: "passed",
          };
        }
        return { kind: "recorded" as const };
      },
    ),
    recordVerification: vi.fn<OrdinaryVerificationPort["recordVerification"]>(
      async ({ intent, record }) => {
        if (f.run().version !== intent.expectedVersion)
          return { kind: "conflict" as const };
        verification = record;
        updateRun("verified");
        return { kind: "recorded" as const };
      },
    ),
  };
  return {
    f,
    port,
    facts,
    subject,
    contributors,
    reserveRequest,
    resultRequest,
    stageRequest,
    reviewFacts,
    current: () => current,
    settled: () => settlement,
    verification: () => verification,
  };
}
