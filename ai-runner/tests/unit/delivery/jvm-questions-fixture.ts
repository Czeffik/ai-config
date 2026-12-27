import { vi } from "vitest";
import type { ExecutionAnswerPort } from "../../../src/domain/delivery/answers.js";
import type { BlockerRecoveryPort } from "../../../src/domain/delivery/blocker-recovery.js";
import type { JvmCardProofQuery } from "../../../src/domain/delivery/links.js";
import type { AskPort } from "../../../src/domain/delivery/questions.js";
import { jvmPlanTime } from "../../fixtures/jvm-approval.js";
import { blockerFacts } from "./fixtures.js";
import { jvmClaimHistoryFixture } from "./jvm-claim-fixture.js";

export function jvmQuestionFixture() {
  const f = jvmClaimHistoryFixture();
  const {
    state,
    digest,
    planRef,
    operator,
    authority,
    links,
    expectedVersion,
  } = f.request;
  const { runId } = state;
  const { cardId, attemptId, claimId: id, generation, path } = f.registration;
  const claim = { id, generation, cardId, attemptId, path, head: f.task.head };
  const question = {
    id: "runner-question",
    generation: 2,
    text: "Which behavior should the endpoint retain?",
    consequence: "The endpoint change is blocked",
    recommendation: "Retain the existing response",
    affectedIds: [cardId],
  };
  const proof = blockerFacts(planRef, claim, question);
  const blocker = vi.fn(() => ({
    ...proof,
    contributors: proof.contributors.map((author) => ({ ...author, runId })),
    reservation: { ...proof.reservation, runId },
    result: { ...proof.result, runId },
  }));
  const base = {
    state,
    digest,
    planRef,
    operator,
    authority,
    expectedVersion,
    observedHead: f.task.head,
    links,
  };
  const lookup = {
    readCurrentApproval: f.reservePort.readCurrentApproval,
    jvmTaskHead: f.reservePort.jvmTaskHead,
    integration: f.integration,
    jvmCardProof: vi.fn((query: JvmCardProofQuery) =>
      query.kind === "historical" ? f.proof : null,
    ),
  };
  const ask = {
    ...base,
    eventId: "ask-event",
    attemptId,
    claimId: id,
    claimGeneration: generation,
    questionId: question.id,
    generation: question.generation,
    priorGeneration: question.generation - 1,
    affectedIds: question.affectedIds,
    questionText: question.text,
    consequence: question.consequence,
    recommendation: question.recommendation,
    existingOpen: false,
    at: jvmPlanTime(7),
  };
  const recovery = {
    ...base,
    eventId: "recovery-event",
    claim,
    observedClaim: claim,
    role: "implementer",
    workerStatus: "verified-stopped",
    question,
    questionRecorded: true,
    marker: {
      claimId: id,
      claimGeneration: generation,
      attemptId,
      questionId: question.id,
      questionGeneration: question.generation,
    },
  };
  const answer = {
    ...base,
    eventId: "answer-event",
    generation: question.generation,
    question: {
      id: question.id,
      generation: question.generation,
      text: question.text,
      affectedCards: question.affectedIds,
      askedAt: ask.at,
      answer: null,
    },
    workerEffects: [
      { cardId, status: "blocked-and-verified-stopped" as const },
    ],
    answer: "Retain the existing response",
    answerKind: "clarification",
    at: jvmPlanTime(8),
  };
  const currentQuestion = {
    version: expectedVersion,
    runId,
    planRef,
    question: structuredClone(answer.question),
    workerEffects: structuredClone(answer.workerEffects),
  };
  return {
    ...f,
    lookup,
    ask,
    recovery,
    answer,
    currentQuestion,
    askPort: {
      ...lookup,
      blocker,
      claim: vi.fn(() => ({
        id,
        generation,
        cardId,
        attemptId,
        head: claim.head,
        runId,
        planRef,
      })),
      apply: vi.fn<AskPort["apply"]>(async () => ({ kind: "recorded" })),
    },
    recoveryPort: {
      ...lookup,
      blocker,
      currentJvmWorkerReservation: vi.fn(() => ({
        version: expectedVersion,
        reservation: { ...f.reservation, status: "registered" },
      })),
      apply: vi.fn<BlockerRecoveryPort["apply"]>(async () => ({
        kind: "recorded",
      })),
    },
    answerPort: {
      ...lookup,
      recordedAnswer: vi.fn<ExecutionAnswerPort["recordedAnswer"]>(() => null),
      currentJvmExecutionQuestion: vi.fn(() => currentQuestion),
      apply: vi.fn<ExecutionAnswerPort["apply"]>(async () => ({
        kind: "recorded",
      })),
    },
  };
}
