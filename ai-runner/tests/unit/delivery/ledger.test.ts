import { blockerFacts } from "./fixtures.js";
import { checked } from "./fixtures.js";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { reserveAuthorized } from "../../../src/domain/delivery/authorization.js";
import { registerClaim } from "../../../src/domain/delivery/claim.js";
import { askExecutionQuestion } from "../../../src/domain/delivery/questions.js";
import { answerAndReplan } from "../../../src/domain/delivery/answers.js";
import { recoverBlockedClaim } from "../../../src/domain/delivery/blocker-recovery.js";
import { reserveReview } from "../../../src/domain/delivery/review-reservation.js";
import { recordRoleReview } from "../../../src/domain/delivery/review-result.js";
import { prepareCardCommit } from "../../../src/domain/delivery/evidence.js";
import { recoverInterruptedCommit } from "../../../src/domain/delivery/recovery.js";
import { verifyStage } from "../../../src/domain/delivery/stage.js";
import { finishStage } from "../../../src/domain/delivery/finish.js";
import {
  digest,
  h0,
  workflowFixture,
  scheduling,
  workerRecord,
} from "./fixtures.js";

it.each(["before", "after"] as const)(
  "runs A, C, A, B and stage review with A recovered %s C commits",
  runLedger,
);
async function runLedger(timing: "before" | "after") {
  const { approved, profile, planRef, input, link } = workflowFixture();
  type Link = ReturnType<typeof link>;
  let version = 0,
    head = h0,
    questionOpen = false;
  const links: Link[] = [];
  let activeWorker: { cardId: string; status: "reserved" } | null = null;
  const integrations = new Map<string, unknown>();
  const integration = (id: string) => integrations.get(id);
  const workers = new Map<string, ReturnType<typeof workerRecord>>();
  const workerReservation = (attempt: string) => workers.get(attempt);
  const priorAttempts = new Map<string, unknown>();
  const steps = new Map<
    string,
    import("../../../src/domain/delivery/steps.js").StepSnapshot
  >();
  const stepKey = (role: string, scope: string, cardId: string | null) =>
    `${role}:${scope}:${cardId ?? "stage"}`;
  const step = (
    runId: string,
    ref: string,
    role: "implementer" | "reviewer",
    scope: "card" | "stage",
    cardId: string | null,
  ) =>
    steps.get(stepKey(role, scope, cardId)) ?? {
      runId,
      planRef: ref,
      role,
      scope,
      cardId,
      generation: 1,
      status: "eligible",
      previousAttemptId: null,
      retryAuthorized: false,
    };
  const transitionStep = (
    role: "implementer" | "reviewer",
    scope: "card" | "stage",
    cardId: string | null,
    status: "eligible" | "reserved" | "completed",
    previousAttemptId: string | null = null,
  ) => {
    const prior = step("run", planRef, role, scope, cardId);
    steps.set(stepKey(role, scope, cardId), {
      ...prior,
      status,
      ...(previousAttemptId
        ? {
            generation: prior.generation + 1,
            previousAttemptId,
            retryAuthorized: true,
          }
        : {}),
    });
  };

  const attempts = new Map<string, { role: string; card: string }>();
  const contributors = () =>
    [...attempts.entries()]
      .filter(([, attempt]) => attempt.role === "implementer")
      .map(([attemptId, attempt]) => ({
        runId: "run",
        planRef,
        cardId: attempt.card,
        attemptId,
        actor: `worker-${attempt.card}`,
        role: "implementer",
      }));
  const checkRecords = new Map<string, unknown>();
  const workerCompletions = new Map<string, unknown>();
  const reviewRecords = new Map<string, unknown>();
  const commits = new Set<string>();
  const claims = new Map<
    string,
    {
      id: string;
      generation: number;
      cardId: string;
      path: string;
      head: string;
      attemptId: string;
    }
  >();
  let preparedProof: unknown = null;
  let commitIntent: unknown = null;
  // The stopped assignment stays registered until its exact generation is released.
  const stopped = () =>
    questionOpen && claims.has("claim-A")
      ? [{ cardId: "A", status: "blocked-and-verified-stopped" }]
      : [];
  const effects = () =>
    activeWorker ? [...stopped(), activeWorker] : stopped();
  const rolePort = {
    schedule: () =>
      scheduling("implementing", [], questionOpen ? ["A"] : [], effects()),
    priorAttempt: (id: string) => priorAttempts.get(id),
    integration,
    step,
    activeEffects: effects,
    apply: async (
      intent: import("../../../src/domain/delivery/authorization.js").DeliveryReservationIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        !isDeepStrictEqual(
          intent.step,
          step("run", planRef, "implementer", "card", intent.cardId),
        ) ||
        intent.started !== attempts.size ||
        intent.observedHead !== head ||
        !isDeepStrictEqual(intent.links, links) ||
        attempts.has(intent.attemptId) ||
        intent.authority.proofId !== "session" ||
        !isDeepStrictEqual(intent.blockedCards, questionOpen ? ["A"] : [])
      )
        return { kind: "conflict" as const };
      attempts.set(intent.attemptId, {
        role: intent.role,
        card: intent.cardId,
      });
      workers.set(
        intent.attemptId,
        workerRecord(
          planRef,
          intent.cardId,
          intent.attemptId,
          head,
          "claim-" + intent.cardId,
          intent.step.generation,
          "pending",
        ),
      );
      activeWorker = { cardId: intent.cardId, status: "reserved" };
      transitionStep("implementer", "card", intent.cardId, "reserved");
      version++;
      return { kind: "recorded" as const };
    },
  };
  const reserve = async (cardId: string, attemptId: string) =>
    reserveAuthorized(
      {
        ...input,
        state: approved.state,
        expectedVersion: version,
        observedHead: head,
        links: [...links],
        cardId,
        attemptId,
        stepGeneration: step("run", planRef, "implementer", "card", cardId)
          .generation,
        previousAttemptId: step("run", planRef, "implementer", "card", cardId)
          .previousAttemptId,
        started: attempts.size,
        spentUsd: "0",
        blockedCards: questionOpen ? ["A"] : [],
        activeCards: stopped().map((row) => row.cardId),
        workerEffects: stopped(),
      },
      rolePort,
    );
  expect((await reserve("A", "impl-A1")).kind).toBe("reserved");
  expect((await reserve("A", "duplicate-start")).kind).not.toBe("reserved");
  const aClaim = {
    id: "claim-A",
    generation: 1,
    cardId: "A",
    path: "/worker-A",
    head,
    attemptId: "impl-A1",
  };
  const registration = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: version,
    observedHead: head,
    links: [...links],
    cardId: "A",
    attemptId: aClaim.attemptId,
    claimId: aClaim.id,
    generation: 1,
    observedGeneration: 1,
    path: aClaim.path,
    observedPath: aClaim.path,
    phase: "pending",
    uncertain: false,
  };
  const claimPort = {
    workerReservation,
    integration,
    apply: async (
      intent: import("../../../src/domain/delivery/claim.js").ClaimIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        attempts.get(intent.attemptId)?.card !== intent.cardId ||
        !isDeepStrictEqual(
          workerReservation(intent.attemptId),
          intent.reservation,
        ) ||
        claims.has(intent.claimId)
      )
        return { kind: "conflict" as const };
      workers.set(intent.attemptId, {
        ...intent.reservation,
        status: "registered",
      });
      claims.set(intent.claimId, {
        id: intent.claimId,
        attemptId: intent.attemptId,
        generation: intent.generation,
        cardId: intent.cardId,
        path: intent.path,
        head,
      });
      version++;
      return { kind: "recorded" as const };
    },
  };
  expect(
    (await registerClaim({ ...registration, observedGeneration: 2 }, claimPort))
      .kind,
  ).toBe("rejected");
  expect((await registerClaim(registration, claimPort)).kind).toBe(
    "registered",
  );
  const question = {
    id: "q",
    generation: 1,
    text: "Policy?",
    consequence: "A waits",
    recommendation: "clarify",
    affectedIds: ["A"],
  };
  const ask = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: version,
    observedHead: head,
    links: [...links],
    attemptId: aClaim.attemptId,
    claimId: aClaim.id,
    claimGeneration: 1,
    questionId: question.id,
    generation: 1,
    priorGeneration: 0,
    affectedIds: question.affectedIds,
    questionText: question.text,
    consequence: question.consequence,
    recommendation: question.recommendation,
    existingOpen: false,
    eventId: "ask",
    at: "2026-01-01T00:01:00Z",
  };
  expect(
    (
      await askExecutionQuestion(ask, {
        blocker: () => blockerFacts(planRef, aClaim, question),
        claim: (id) =>
          claims.has(id)
            ? {
                id,
                generation: aClaim.generation,
                head: aClaim.head,
                runId: "run",
                planRef,
                cardId: aClaim.cardId,
                attemptId: aClaim.attemptId,
              }
            : null,
        apply: async (intent) => {
          if (
            intent.expectedVersion !== version ||
            !claims.has(intent.claimId) ||
            questionOpen
          )
            return { kind: "conflict" };
          questionOpen = true;
          activeWorker = null;
          version++;
          return { kind: "recorded" };
        },
      })
    ).kind,
  ).toBe("asked");
  const blocked = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: version,
    observedHead: head,
    links: [...links],
    claim: aClaim,
    observedClaim: aClaim,
    role: "implementer",
    workerStatus: "verified-stopped",
    question,
    marker: {
      claimId: aClaim.id,
      claimGeneration: 1,
      attemptId: aClaim.attemptId,
      questionId: question.id,
      questionGeneration: 1,
    },
    questionRecorded: true,
    eventId: "recover-blocker",
  };
  const blockerPort = {
    blocker: () => blockerFacts(planRef, aClaim, question),
    integration,
    apply: async (
      intent: import("../../../src/domain/delivery/blocker-recovery.js").BlockerRecoveryIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        !isDeepStrictEqual(claims.get(intent.claim.id), aClaim) ||
        intent.observedHead !== head ||
        !isDeepStrictEqual(intent.links, links) ||
        !isDeepStrictEqual(intent.claim, aClaim) ||
        !questionOpen
      )
        return { kind: "conflict" as const };
      priorAttempts.set(intent.claim.attemptId, {
        runId: "run",
        planRef,
        cardId: "A",
        role: "implementer",
        scope: "card",
        attemptId: intent.claim.attemptId,
        generation: intent.claim.generation,
        status: "verified-stopped",
      });
      claims.delete(intent.claim.id);
      activeWorker = null;
      transitionStep("implementer", "card", "A", "completed");
      version++;
      return { kind: "recorded" as const };
    },
  };
  expect(
    (
      await recoverBlockedClaim(
        { ...blocked, observedClaim: { ...aClaim, generation: 2 } },
        blockerPort,
      )
    ).kind,
  ).toBe("paused");
  if (timing === "before")
    expect((await recoverBlockedClaim(blocked, blockerPort)).kind).toBe(
      "recovered",
    );

  const completeCard = async (cardId: string, commit: string) => {
    const implementation = `impl-${cardId}${cardId === "A" ? "2" : "1"}`;
    expect((await reserve(cardId, implementation)).kind).toBe("reserved");
    // Register the reserved generation before observing that worker's exit.
    const reserved = workers.get(implementation)!;
    expect(
      (
        await registerClaim(
          {
            ...registration,
            links: [...links],
            cardId,
            attemptId: implementation,
            claimId: reserved.claimId,
            generation: reserved.generation,
            observedGeneration: reserved.generation,
            path: reserved.path,
            observedPath: reserved.path,
            observedHead: head,
            expectedVersion: version,
          },
          claimPort,
        )
      ).kind,
    ).toBe("registered");
    activeWorker = null;
    transitionStep("implementer", "card", cardId, "completed");
    const entry = link(cardId, head, commit);
    expect(
      (await reserve(cardId, `duplicate-completed-${cardId}`)).kind,
    ).not.toBe("reserved");
    workerCompletions.set(implementation, {
      kind: "role-completion",
      claimId: reserved.claimId,
      generation: reserved.generation,
      ref: entry.review.reviewedRef,
      runId: "run",
      planRef,
      cardId,
      attemptId: implementation,
      candidate: entry.candidate,
      worker: entry.review.worker,
      outcome: "completed",
    });
    const check = entry.checkReceipts[0]!;
    checkRecords.set(check.id, structuredClone(check));
    const reviewAttempt = entry.review.attemptId;
    const request = {
      state: approved.state,
      digest,
      planRef,
      operator: "operator-1",
      authority: input.authority,
      expectedVersion: version,
      phase: "checked",
      observedHead: head,
      links: [...links],
      scope: { kind: "card", cardId },
      candidate: entry.candidate,
      candidateRef: entry.review.reviewedRef,
      observedRef: entry.review.reviewedRef,
      observedTree: entry.candidate,
      checkBindings: entry.checkBindings,
      checkReceipts: entry.checkReceipts,
      attempts: entry.attempts,
      worker: entry.review.worker,
      workerAttemptId: implementation,
      reviewer: entry.review.reviewer,
      assignmentId: `assignment-${cardId}`,
      attemptId: reviewAttempt,
      stepGeneration: 1,
      previousAttemptId: null,
      eventId: `reserve-review-${cardId}`,
      workerExited: true,
      workerEffects: stopped(),
      started: attempts.size,
      spentUsd: "0",
      uncertain: false,
    };
    const subject = checked(request, reserved.generation);
    const reviewReservationPort = {
      currentSubject: () => subject,
      schedule: () =>
        scheduling("checked", [], questionOpen ? ["A"] : [], stopped(), cardId),
      workerReservation,
      contributors,
      integration,
      step,
      activeEffects: effects,
      workerCompletion: (id: string) => workerCompletions.get(id),
      apply: async (
        intent: import("../../../src/domain/delivery/review-reservation.js").ReviewReservationIntent,
      ) => {
        if (
          intent.expectedVersion !== version ||
          !isDeepStrictEqual(
            intent.step,
            step("run", planRef, "reviewer", "card", cardId),
          ) ||
          intent.started !== attempts.size ||
          attempts.has(intent.attemptId) ||
          attempts.get(implementation)?.role !== "implementer" ||
          intent.checkReceipts.length !== 1 ||
          intent.checkReceipts.some(
            (receipt) =>
              !isDeepStrictEqual(checkRecords.get(receipt.id), receipt) ||
              intent.attempts[receipt.recipeId] !== receipt.attemptId,
          ) ||
          !isDeepStrictEqual(intent.links, links)
        )
          return { kind: "conflict" as const };
        attempts.set(intent.attemptId, { role: intent.role, card: cardId });
        transitionStep("reviewer", "card", cardId, "reserved");
        version++;
        return { kind: "recorded" as const };
      },
    };
    const forgedCheck = { ...check, attemptId: "invented-attempt" };
    expect(
      (
        await reserveReview(
          {
            ...request,
            checkReceipts: [forgedCheck],
            attempts: { [check.recipeId]: "invented-attempt" },
          },
          reviewReservationPort,
        )
      ).kind,
    ).toBe("rejected");
    expect((await reserveReview(request, reviewReservationPort)).kind).toBe(
      "reserved",
    );
    expect(
      (
        await reserveReview(
          {
            ...request,
            expectedVersion: version,
            started: attempts.size,
            attemptId: `duplicate-review-${cardId}`,
            eventId: `duplicate-event-${cardId}`,
          },
          reviewReservationPort,
        )
      ).kind,
    ).not.toBe("reserved");
    const submission = {
      reviewId: entry.review.id,
      reviewer: entry.review.reviewer,
      ref: entry.review.reviewedRef,
      tree: entry.candidate,
      findings: [],
    };
    const assignment = {
      subject: {
        ...subject,
        reviewAttemptId: reviewAttempt,
        reviewId: entry.review.id,
      },
      kind: "review-assignment",
      runId: "run",
      planRef,
      scope: "card",
      cardId,
      candidate: entry.candidate,
      ref: entry.review.reviewedRef,
      attemptId: reviewAttempt,
      submissionId: entry.review.id,
      worker: entry.review.worker,
      reviewer: entry.review.reviewer,
    };
    const facts: import("../../../src/domain/review/contract.js").ReviewFacts =
      {
        reviewSubmissionBound: (id, value) =>
          id === submission.reviewId && isDeepStrictEqual(value, submission),
        correctionSubmissionBound: () => false,
        reviewAssignment: () => ({
          worker: assignment.worker,
          reviewer: assignment.reviewer,
          ref: assignment.ref,
          tree: assignment.candidate,
          scope: "card",
        }),
        reviewRecorded: () => reviewRecords.has(submission.reviewId),
        correctionAssignment: () => null,
        correctionRecorded: () => false,
        requirementChanged: () => false,
      };
    const reviewResultPort = {
      currentSubject: () => assignment.subject,
      contributors,
      assignment: (id: string) =>
        attempts.get(id)?.role === "reviewer" &&
        attempts.get(id)?.card === cardId
          ? assignment
          : null,
      apply: async (
        intent: import("../../../src/domain/delivery/review-result.js").ReviewResultIntent,
      ) => {
        if (
          intent.expectedVersion !== version ||
          intent.attemptId !== reviewAttempt ||
          !isDeepStrictEqual(intent.submission, submission) ||
          intent.result.kind !== "passed" ||
          reviewRecords.has(submission.reviewId)
        )
          return { kind: "conflict" as const };
        transitionStep("reviewer", "card", cardId, "completed");
        reviewRecords.set(submission.reviewId, {
          kind: "code-review",
          runId: "run",
          cardId,
          head,
          review: entry.review,
          workerAttemptId: implementation,
          workerGeneration: reserved.generation,
          checkReceipts: [checkRecords.get(check.id)],
          outcome: "passed",
        });
        version++;
        return { kind: "recorded" as const };
      },
    };
    const result = {
      state: approved.state,
      digest,
      planRef,
      operator: "operator-1",
      authority: input.authority,
      expectedVersion: version,
      phase: "checked",
      attemptId: reviewAttempt,
      eventId: `review-result-${cardId}`,
      kind: "review",
      submission,
    };
    expect(
      (
        await recordRoleReview(
          { ...result, attemptId: "foreign" },
          facts,
          reviewResultPort,
        )
      ).kind,
    ).toBe("rejected");
    expect((await recordRoleReview(result, facts, reviewResultPort)).kind).toBe(
      "passed",
    );
    const intent = {
      version: 1,
      runId: "run",
      planRef,
      cardId,
      parent: head,
      tree: entry.candidate,
      commit: entry.commit,
      checkReceipts: entry.checkBindings,
      reviewReceiptId: submission.reviewId,
    };
    const prepare = {
      integrationId: entry.id,
      state: approved.state,
      digest,
      planRef,
      operator: "operator-1",
      authority: input.authority,
      expectedVersion: version,
      phase: "reviewed",
      observedHead: head,
      links: [...links],
      workerEffects: stopped(),
      intent,
      checkReceipts: entry.checkReceipts,
      attempts: entry.attempts,
      review: entry.review,
      correction: null,
      eventId: `intent-${cardId}`,
    };
    const commitPort = {
      currentSubject: () => ({ ...assignment.subject, phase: "reviewed" }),
      activeEffects: effects,
      schedule: () =>
        scheduling(
          "reviewed",
          [],
          questionOpen ? ["A"] : [],
          stopped(),
          cardId,
        ),
      contributors,
      integration,
      codeReview: (id: string) => reviewRecords.get(id),
      apply: async (
        value: import("../../../src/domain/delivery/evidence.js").CardCommitIntent,
      ) => {
        if (
          value.expectedVersion !== version ||
          !isDeepStrictEqual(value.links, links) ||
          value.checkReceipts.length !== 1 ||
          value.checkReceipts.some(
            (receipt) =>
              !isDeepStrictEqual(checkRecords.get(receipt.id), receipt) ||
              value.attempts[receipt.recipeId] !== receipt.attemptId,
          ) ||
          !reviewRecords.has(value.review.id) ||
          commitIntent !== null
        )
          return { kind: "conflict" as const };
        commitIntent = value.intent;
        preparedProof = value.proof;
        version++;
        return { kind: "recorded" as const };
      },
    };
    expect(
      (
        await prepareCardCommit(
          { ...prepare, review: { ...entry.review, attemptId: "foreign" } },
          commitPort,
        )
      ).kind,
    ).toBe("rejected");
    expect(
      (
        await prepareCardCommit(
          {
            ...prepare,
            checkReceipts: [forgedCheck],
            attempts: { [check.recipeId]: "invented-attempt" },
          },
          commitPort,
        )
      ).kind,
    ).toBe("rejected");
    expect((await prepareCardCommit(prepare, commitPort)).kind).toBe(
      "prepared",
    );
    const recovery = {
      state: approved.state,
      digest,
      planRef,
      operator: "operator-1",
      authority: input.authority,
      expectedVersion: version,
      links: [...links],
      intent,
      observed: {
        commit: entry.commit,
        parents: [head],
        tree: entry.candidate,
        clean: true,
      },
      eventId: `commit-${cardId}`,
    };
    const recoveryPort = {
      pendingCommit: () => preparedProof,
      integration,
      apply: async (
        value: import("../../../src/domain/delivery/recovery.js").RecoveryIntent,
      ) => {
        if (
          value.expectedVersion !== version ||
          !isDeepStrictEqual(value.intent, commitIntent) ||
          commits.has(value.intent.commit) ||
          value.observed.parents[0] !== head
        )
          return { kind: "conflict" as const };
        commits.add(value.intent.commit);
        head = value.intent.commit;
        integrations.set(entry.id, {
          ...value.proof,
          observed: value.observed,
        });
        preparedProof = null;
        links.push(entry);
        commitIntent = null;
        version++;
        return { kind: "recorded" as const };
      },
    };
    expect(
      (
        await recoverInterruptedCommit(
          {
            ...recovery,
            observed: { ...recovery.observed, parents: ["f".repeat(40)] },
          },
          recoveryPort,
        )
      ).kind,
    ).toBe("paused");
    expect((await recoverInterruptedCommit(recovery, recoveryPort)).kind).toBe(
      "recorded",
    );
  };
  await completeCard("C", "c".repeat(40));
  if (timing === "after") {
    // given: A stopped at h0, while a checked and reviewed C advanced the current chain
    const atC = {
      ...blocked,
      observedHead: head,
      links: [...links],
      expectedVersion: version,
    };
    // when: a stale recovery supplies the original chain or a replacement generation
    expect(
      (
        await recoverBlockedClaim(
          { ...blocked, expectedVersion: version },
          blockerPort,
        )
      ).kind,
    ).toBe("paused");
    expect(
      (
        await recoverBlockedClaim(
          { ...atC, observedClaim: { ...aClaim, generation: 2 } },
          blockerPort,
        )
      ).kind,
    ).toBe("paused");
    expect(claims.get(aClaim.id)).toEqual(aClaim);
    // then: only the current chain can release the exact stopped claim without answering
    expect((await recoverBlockedClaim(atC, blockerPort)).kind).toBe(
      "recovered",
    );
    expect(claims.has(aClaim.id)).toBe(false);
    expect(questionOpen).toBe(true);
    expect(head).toBe(links[0]!.commit);
    expect((await recoverBlockedClaim(atC, blockerPort)).kind).toBe("paused");
  }
  expect((await reserve("A", "premature-1")).kind).not.toBe("reserved");
  expect((await reserve("B", "premature-2")).kind).toBe("rejected");
  expect(attempts.size).toBe(3);
  const answerQuestion = {
    id: "q",
    generation: 1,
    affectedCards: ["A"],
    text: "Policy?",
    askedAt: "2026-01-01T00:01:00Z",
    answer: null,
  };
  const answer = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: version,
    observedHead: head,
    links: [...links],
    workerEffects: [],
    eventId: "answer",
    question: answerQuestion,
    generation: 1,
    answer: "Yes",
    answerKind: "clarification",
    at: "2026-01-01T00:02:00Z",
  };
  const answerPort = {
    recordedAnswer: () => null,
    integration,
    apply: async (
      intent: import("../../../src/domain/delivery/answers.js").ExecutionAnswerIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        !questionOpen ||
        intent.question.id !== question.id ||
        intent.question.generation !== question.generation
      )
        return { kind: "conflict" as const };
      questionOpen = false;
      transitionStep("implementer", "card", "A", "eligible", "impl-A1");
      version++;
      return { kind: "recorded" as const };
    },
  };
  expect(
    (await answerAndReplan({ ...answer, generation: 2 }, answerPort)).kind,
  ).toBe("rejected");
  expect((await answerAndReplan(answer, answerPort)).kind).toBe("answered");
  expect((await reserve("B", "before-A")).kind).toBe("rejected");
  await completeCard("A", "d".repeat(40));
  await completeCard("B", "e".repeat(40));
  expect(attempts.size).toBe(7);
  expect([...commits]).toEqual([
    "c".repeat(40),
    "d".repeat(40),
    "e".repeat(40),
  ]);
  expect(head).toBe("e".repeat(40));
  const stageRecipe = profile.checks.find(
    (recipe) => recipe.scope === "stage",
  )!;
  const stageCheck = {
    version: 1,
    kind: "check",
    id: "stage-check",
    runId: "run",
    planRef,
    recipeId: stageRecipe.recipeId,
    attemptId: "stage-check-attempt",
    candidate: head,
    checkerDigest: profile.checker.digest,
    imageId: profile.checker.imageId,
    checkId: "npm-test",
    argv: stageRecipe.argv,
    assertions: stageRecipe.assertions,
    observedExitCode: 0,
    observedDigest: (stageRecipe.assertions[1] as { digest: string }).digest,
    passed: true,
    scope: "stage",
  };
  checkRecords.set(stageCheck.id, structuredClone(stageCheck));
  const stageRequest = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: version,
    phase: "checked",
    observedHead: head,
    links: [...links],
    scope: { kind: "stage" },
    candidate: head,
    candidateRef: "task",
    observedRef: "task",
    observedTree: head,
    checkBindings: [
      { recipeId: stageRecipe.recipeId, receiptId: stageCheck.id },
    ],
    checkReceipts: [stageCheck],
    attempts: { [stageRecipe.recipeId]: stageCheck.attemptId },
    worker: "stage-worker",
    workerAttemptId: null,
    reviewer: "stage-reviewer",
    assignmentId: "stage-assignment",
    attemptId: "stage-review-attempt",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "stage-reserved",
    workerExited: true,
    workerEffects: [],
    started: attempts.size,
    spentUsd: "0",
    uncertain: false,
  };
  const stageReservation = {
    currentSubject: () => checked(stageRequest),
    schedule: () => scheduling("checked"),
    integration,
    step,
    contributors,
    activeEffects: effects,
    apply: async (
      intent: import("../../../src/domain/delivery/review-reservation.js").ReviewReservationIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        intent.started !== attempts.size ||
        attempts.has(intent.attemptId) ||
        !isDeepStrictEqual(
          intent.step,
          step("run", planRef, "reviewer", "stage", null),
        ) ||
        !isDeepStrictEqual(intent.links, links) ||
        intent.checkReceipts.length !== 1 ||
        intent.checkReceipts.some(
          (receipt) =>
            !isDeepStrictEqual(checkRecords.get(receipt.id), receipt) ||
            intent.attempts[receipt.recipeId] !== receipt.attemptId,
        )
      )
        return { kind: "conflict" as const };
      attempts.set(intent.attemptId, { role: intent.role, card: "stage" });
      transitionStep("reviewer", "stage", null, "reserved");
      version++;
      return { kind: "recorded" as const };
    },
  };
  expect(
    (
      await reserveReview(
        { ...stageRequest, observedTree: h0 },
        stageReservation,
      )
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await reserveReview(
        { ...stageRequest, reviewer: "worker-A" },
        stageReservation,
      )
    ).kind,
  ).toBe("rejected");
  const blockedEffects = [
    { cardId: "A", status: "blocked-and-verified-stopped" },
  ];
  expect(
    (
      await reserveReview(
        { ...stageRequest, workerEffects: blockedEffects },
        { ...stageReservation, activeEffects: () => blockedEffects },
      )
    ).kind,
  ).toBe("paused");
  expect((await reserveReview(stageRequest, stageReservation)).kind).toBe(
    "reserved",
  );
  expect(
    (
      await reserveReview(
        {
          ...stageRequest,
          expectedVersion: version,
          started: attempts.size,
          attemptId: "duplicate-stage",
          eventId: "duplicate-stage-event",
        },
        stageReservation,
      )
    ).kind,
  ).not.toBe("reserved");
  const stageSubmission = {
    reviewId: "stage-review",
    reviewer: "stage-reviewer",
    ref: "task",
    tree: head,
    findings: [],
  };
  const stageAssignment = {
    subject: {
      ...checked(stageRequest),
      reviewAttemptId: stageRequest.attemptId,
      reviewId: stageSubmission.reviewId,
    },
    kind: "review-assignment",
    runId: "run",
    planRef,
    scope: "stage",
    cardId: null,
    candidate: head,
    ref: "task",
    attemptId: "stage-review-attempt",
    submissionId: "stage-review",
    worker: "stage-worker",
    reviewer: "stage-reviewer",
  };
  const stageFacts: import("../../../src/domain/review/contract.js").ReviewFacts =
    {
      reviewSubmissionBound: (id, value) =>
        id === stageSubmission.reviewId &&
        isDeepStrictEqual(value, stageSubmission),
      correctionSubmissionBound: () => false,
      reviewAssignment: () => ({
        worker: stageAssignment.worker,
        reviewer: stageAssignment.reviewer,
        ref: stageAssignment.ref,
        tree: stageAssignment.candidate,
        scope: "stage",
      }),
      reviewRecorded: () => reviewRecords.has(stageSubmission.reviewId),
      correctionAssignment: () => null,
      correctionRecorded: () => false,
      requirementChanged: () => false,
    };
  const stageReview = {
    version: 1,
    id: stageSubmission.reviewId,
    planRef,
    attemptId: stageAssignment.attemptId,
    candidate: head,
    reviewedRef: "task",
    scope: "stage",
    worker: stageAssignment.worker,
    reviewer: stageAssignment.reviewer,
    findings: [],
  };
  const stageResultPort = {
    currentSubject: () => stageAssignment.subject,
    contributors,
    assignment: (id: string) =>
      attempts.get(id)?.card === "stage" ? stageAssignment : null,
    apply: async (
      intent: import("../../../src/domain/delivery/review-result.js").ReviewResultIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        intent.attemptId !== stageAssignment.attemptId ||
        intent.result.kind !== "passed" ||
        !isDeepStrictEqual(intent.submission, stageSubmission) ||
        reviewRecords.has(stageSubmission.reviewId)
      )
        return { kind: "conflict" as const };
      reviewRecords.set(stageSubmission.reviewId, {
        kind: "code-review",
        runId: "run",
        cardId: null,
        head,
        review: stageReview,
        workerAttemptId: null,
        workerGeneration: null,
        checkReceipts: [checkRecords.get(stageCheck.id)],
        outcome: "passed",
      });
      version++;
      return { kind: "recorded" as const };
    },
  };
  expect(
    (
      await recordRoleReview(
        {
          state: approved.state,
          digest,
          planRef,
          operator: "operator-1",
          authority: input.authority,
          expectedVersion: version,
          phase: "checked",
          attemptId: stageAssignment.attemptId,
          eventId: "stage-result",
          kind: "review",
          submission: stageSubmission,
        },
        stageFacts,
        stageResultPort,
      )
    ).kind,
  ).toBe("passed");
  const verify = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: version,
    phase: "reviewed",
    observedHead: head,
    observedTree: head,
    observedRef: "task",
    clean: true,
    candidate: head,
    links: [...links],
    workerEffects: [],
    checkBindings: stageRequest.checkBindings,
    checkReceipts: [stageCheck],
    attempts: stageRequest.attempts,
    review: stageReview,
    verificationId: "verification",
    eventId: "verify",
  };
  let verifiedStage:
      | import("../../../src/domain/delivery/stage.js").StageVerificationIntent
      | null = null,
    ready = false,
    accepted = false;
  const stagePort = {
    schedule: () => scheduling("reviewed"),
    activeEffects: () => [],
    currentSubject: () => ({ ...stageAssignment.subject, phase: "reviewed" }),
    integration,
    contributors,
    codeReview: (id: string) => reviewRecords.get(id),
    apply: async (
      intent: import("../../../src/domain/delivery/stage.js").StageVerificationIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        verifiedStage !== null ||
        !isDeepStrictEqual(intent.links, links) ||
        intent.checkReceipts.length !== 1 ||
        intent.checkReceipts.some(
          (receipt) =>
            !isDeepStrictEqual(checkRecords.get(receipt.id), receipt) ||
            intent.attempts[receipt.recipeId] !== receipt.attemptId,
        )
      )
        return { kind: "conflict" as const };
      verifiedStage = structuredClone(intent);
      version++;
      return { kind: "recorded" as const };
    },
  };
  expect(
    (await verifyStage({ ...verify, observedTree: h0 }, stagePort)).kind,
  ).toBe("rejected");
  expect((await verifyStage(verify, stagePort)).kind).toBe("verified");
  const finishPort = {
    verification: () =>
      verifiedStage && {
        id: verifiedStage.verificationId,
        runId: verifiedStage.state.runId,
        planRef: verifiedStage.planRef,
        head: verifiedStage.observedHead,
        candidate: verifiedStage.candidate,
      },
    apply: async (
      intent: import("../../../src/domain/delivery/finish.js").FinishIntent,
    ) => {
      if (
        intent.expectedVersion !== version ||
        !verifiedStage ||
        !isDeepStrictEqual(intent.verification, {
          id: verifiedStage.verificationId,
          runId: verifiedStage.state.runId,
          planRef: verifiedStage.planRef,
          head: verifiedStage.observedHead,
          candidate: verifiedStage.candidate,
        }) ||
        intent.observedTree !== verifiedStage.observedTree ||
        intent.observedRef !== verifiedStage.observedRef ||
        intent.verification.head !== head ||
        (intent.action === "accept" &&
          (!ready || intent.acceptance?.id !== "human-proof"))
      )
        return { kind: "conflict" as const };
      if (intent.action === "ready") ready = true;
      else accepted = true;
      version++;
      return { kind: "recorded" as const };
    },
  };
  const finish = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: version,
    observedHead: head,
    observedTree: head,
    observedRef: "task",
    clean: true,
    action: "ready",
    phase: "verified",
    verification: {
      id: "verification",
      runId: "run",
      planRef,
      head,
      candidate: head,
    },
    acceptance: null,
    eventId: "ready",
  };
  expect(
    (
      await finishStage(
        {
          ...finish,
          verification: { ...finish.verification, id: "fabricated" },
        },
        finishPort,
      )
    ).kind,
  ).toBe("rejected");
  const foreignTree = "f".repeat(40);
  expect(
    (
      await finishStage(
        {
          ...finish,
          observedTree: foreignTree,
          verification: { ...finish.verification, candidate: foreignTree },
        },
        finishPort,
      )
    ).kind,
  ).toBe("rejected");
  expect((await finishStage(finish, finishPort)).kind).toBe("ready");
  expect(accepted).toBe(false);
  expect(
    (
      await finishStage(
        {
          ...finish,
          expectedVersion: version,
          action: "accept",
          phase: "ready",
          eventId: "accept",
          acceptance: {
            version: 1,
            kind: "acceptance",
            id: "human-proof",
            planRef,
            operator: "operator-1",
            head,
            verificationReceiptId: "verification",
          },
        },
        finishPort,
      )
    ).kind,
  ).toBe("accepted");
  expect(accepted).toBe(true);
  expect(attempts.size).toBe(8);
}
