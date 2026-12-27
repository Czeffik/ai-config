import { describe, expect, it } from "vitest";
import { recoverBlockedClaim } from "../../../src/domain/delivery/blocker-recovery.js";
import { registerClaim } from "../../../src/domain/delivery/claim.js";
import {
  answerExecutionQuestion,
  askExecutionQuestion,
  type AskPort,
} from "../../../src/domain/delivery/questions.js";
import {
  evaluatePlanAuthorization,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import { jvmPlanTime } from "../../fixtures/jvm-approval.js";
import { jvmQuestionFixture } from "./jvm-questions-fixture.js";

const invalidState = { kind: "rejected", reason: "invalid-state" };
const unresolved = { kind: "paused", reason: "blocker-unresolved" };
const otherHead = "d".repeat(40);

describe("JVM execution questions", () => {
  it("records the stopped report and recovers its exact claim using the verified task and chain", async () => {
    // given: a stopped worker at the verified direct child of an already integrated card
    const f = jvmQuestionFixture();
    const { ask, recovery, askPort, recoveryPort } = f;

    // when: the report is recorded and that exact claim is recovered
    expect(await askExecutionQuestion(ask, askPort)).toMatchObject({
      kind: "asked",
      questionId: ask.questionId,
      generation: ask.generation,
      eventId: ask.eventId,
    });
    expect(await recoverBlockedClaim(recovery, recoveryPort)).toMatchObject({
      kind: "recovered",
      claimId: recovery.claim.id,
      generation: recovery.claim.generation,
      eventId: recovery.eventId,
    });

    // then: each intent carries the same independently verified authorization and effect facts
    expect(f.lookup.readCurrentApproval).toHaveBeenCalledTimes(2);
    expect(f.lookup.jvmTaskHead).toHaveBeenCalledTimes(2);
    expect(f.lookup.jvmCardProof).toHaveBeenCalledTimes(2);
    for (const writes of [
      askPort.apply.mock.calls,
      recoveryPort.apply.mock.calls,
    ]) {
      expect(writes).toEqual([
        [
          expect.objectContaining({
            authority: ask.authority,
            state: ask.state,
            expectedVersion: ask.expectedVersion,
            observedHead: ask.observedHead,
            links: ask.links,
            planReviewId: f.approval.receipt.id,
            approvalProofId: f.active.approval?.proofId,
          }),
        ],
      ]);
      expect(Object.isFrozen(writes[0]![0])).toBe(true);
    }
    expect(
      recoveryPort.currentJvmWorkerReservation,
    ).toHaveBeenCalledExactlyOnceWith(
      recovery.state.runId,
      recovery.planRef,
      recovery.claim.cardId,
    );
    expect(recoveryPort.apply.mock.calls[0]![0]).toMatchObject({
      jvmReservation: { ...f.reservation, status: "registered" },
    });
  });

  it("uses one current worker reader for pending registration and registered recovery", async () => {
    // given: both commands use the same verified snapshot and current worker reader
    const f = jvmQuestionFixture();
    const { recovery, recoveryPort, reservation } = f;
    const version = recovery.expectedVersion;
    const registration = { ...f.registration, expectedVersion: version };
    const currentJvmWorkerReservation =
      recoveryPort.currentJvmWorkerReservation;
    const claimPort = {
      ...f.claimPort,
      ...f.lookup,
      currentJvmWorkerReservation,
    };
    currentJvmWorkerReservation.mockReturnValue({ version, reservation });

    // when: both decisions read the pending slot
    expect(await recoverBlockedClaim(recovery, recoveryPort)).toEqual(
      unresolved,
    );
    expect(recoveryPort.apply).not.toHaveBeenCalled();
    expect(await registerClaim(registration, claimPort)).toMatchObject({
      kind: "registered",
    });

    // when: the reader observes the registered slot with the same claim identity
    currentJvmWorkerReservation.mockReturnValue({
      version,
      reservation: { ...reservation, status: "registered" },
    });
    expect(await registerClaim(registration, claimPort)).toEqual({
      kind: "rejected",
      reason: "stale-reservation",
    });
    expect(await recoverBlockedClaim(recovery, recoveryPort)).toMatchObject({
      kind: "recovered",
    });

    // then: only the operation corresponding to each observed status writes
    const key = [recovery.state.runId, recovery.planRef, recovery.claim.cardId];
    expect(currentJvmWorkerReservation.mock.calls).toEqual([
      key,
      key,
      key,
      key,
    ]);
    expect(claimPort.apply).toHaveBeenCalledOnce();
    expect(recoveryPort.apply).toHaveBeenCalledOnce();
  });

  it("rejects all three writes without current independent approval, Git and history", async () => {
    // given: the requests have valid identifiers and historical links
    const f = jvmQuestionFixture();
    const { ask, recovery, answer, askPort, recoveryPort, answerPort, task } =
      f;
    const { currentApproval } = f.approval;
    const check = async (
      observed: Pick<
        AskPort,
        "readCurrentApproval" | "jvmTaskHead" | "jvmCardProof"
      >,
      recoveryOutcome: typeof invalidState | typeof unresolved,
    ) => {
      expect(
        await askExecutionQuestion(ask, { ...askPort, ...observed }),
      ).toEqual(invalidState);
      expect(
        await recoverBlockedClaim(recovery, { ...recoveryPort, ...observed }),
      ).toEqual(recoveryOutcome);
      expect(
        await answerExecutionQuestion(answer, { ...answerPort, ...observed }),
      ).toEqual(invalidState);
    };

    // when: the verified approval vanishes, advances or belongs to a different state
    await check({ readCurrentApproval: () => null }, invalidState);
    await check(
      {
        readCurrentApproval: () => ({
          ...currentApproval,
          facts: {
            ...currentApproval.facts,
            review: {
              ...currentApproval.facts.review,
              stateVersion: task.version + 1,
            },
          },
        }),
      },
      invalidState,
    );
    await check(
      {
        readCurrentApproval: () => ({
          ...currentApproval,
          state: { ...currentApproval.state, head: otherHead },
        }),
      },
      invalidState,
    );

    // and: the task checkout or historical direct child can no longer be proved
    await check({ jvmTaskHead: () => null }, unresolved);
    for (const changed of [
      { clean: false },
      { head: otherHead },
      { ref: "another-branch" },
      { version: task.version + 1 },
    ]) {
      await check({ jvmTaskHead: () => ({ ...task, ...changed }) }, unresolved);
    }
    await check({ jvmCardProof: () => null }, unresolved);
    await check(
      {
        jvmCardProof: () => ({
          ...f.proof,
          git: {
            ...f.proof.git,
            observed: { ...f.proof.git.observed, parents: [otherHead] },
          },
        }),
      },
      unresolved,
    );

    // then: missing and inconsistent facts grant no authority to write
    expect(askPort.apply).not.toHaveBeenCalled();
    expect(recoveryPort.apply).not.toHaveBeenCalled();
    expect(answerPort.apply).not.toHaveBeenCalled();
  });

  it("refuses reports for replaced claims and recovery of a different generation", async () => {
    // given: the report and independent Git observations remain valid
    const { ask, recovery, askPort, recoveryPort, reservation } =
      jvmQuestionFixture();
    const observedClaim = askPort.claim();

    // when: the stored claim, stopped effect or marker no longer matches
    askPort.claim.mockReturnValueOnce({
      ...observedClaim,
      generation: observedClaim.generation + 1,
    });
    expect(await askExecutionQuestion(ask, askPort)).toEqual({
      kind: "rejected",
      reason: "stale-claim",
    });
    expect(
      await recoverBlockedClaim(
        { ...recovery, workerStatus: "uncertain" },
        recoveryPort,
      ),
    ).toEqual(unresolved);
    expect(
      await recoverBlockedClaim(
        {
          ...recovery,
          marker: {
            ...recovery.marker,
            questionGeneration: recovery.question.generation + 1,
          },
        },
        recoveryPort,
      ),
    ).toEqual(unresolved);
    expect(
      await recoverBlockedClaim(
        {
          ...recovery,
          observedClaim: {
            ...recovery.claim,
            generation: recovery.claim.generation + 1,
          },
        },
        recoveryPort,
      ),
    ).toEqual(unresolved);

    // and: a coherent old report cannot release a replacement in the current worker slot
    recoveryPort.currentJvmWorkerReservation.mockReturnValueOnce({
      version: recovery.expectedVersion,
      reservation: {
        ...reservation,
        generation: recovery.claim.generation + 1,
        status: "registered",
      },
    });
    expect(await recoverBlockedClaim(recovery, recoveryPort)).toEqual(
      unresolved,
    );
    const { currentJvmWorkerReservation: _worker, ...noCurrentWorker } =
      recoveryPort;
    expect(await recoverBlockedClaim(recovery, noCurrentWorker)).toEqual(
      unresolved,
    );

    // then: no question or claim release is requested
    expect(askPort.apply).not.toHaveBeenCalled();
    expect(recoveryPort.apply).not.toHaveBeenCalled();
  });

  it("releases only the exact current question generation on clarification", async () => {
    // given: the trusted question store has the second generation open
    const { answer, answerPort, currentQuestion } = jvmQuestionFixture();
    const stale = {
      ...answer,
      generation: 1,
      question: { ...answer.question, generation: 1 },
    };

    // when: an otherwise consistent stale request or substituted question is presented
    for (const change of [
      stale,
      { ...answer, question: { ...answer.question, text: "Another question" } },
      { ...answer, workerEffects: [] },
    ]) {
      expect(await answerExecutionQuestion(change, answerPort)).toEqual(
        invalidState,
      );
    }
    for (const changed of [
      { version: currentQuestion.version + 1 },
      { runId: "another-run" },
      { planRef: "another-plan" },
    ]) {
      answerPort.currentJvmExecutionQuestion.mockReturnValueOnce({
        ...currentQuestion,
        ...changed,
      });
      expect(await answerExecutionQuestion(answer, answerPort)).toEqual(
        invalidState,
      );
    }
    const { currentJvmExecutionQuestion: _current, ...withoutCurrentQuestion } =
      answerPort;
    expect(
      await answerExecutionQuestion(answer, withoutCurrentQuestion),
    ).toEqual(invalidState);
    expect(answerPort.apply).not.toHaveBeenCalled();

    // then: only the current generation reaches the writer with the approved state
    const result = await answerExecutionQuestion(answer, answerPort);
    expect(result).toMatchObject({
      kind: "answered",
      generation: 2,
      eventId: answer.eventId,
    });
    expect(answerPort.currentJvmExecutionQuestion).toHaveBeenLastCalledWith(
      answer.state.runId,
      answer.planRef,
      answer.question.id,
    );
    expect(answerPort.apply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        previousState: answer.state,
        state: answer.state,
        previousQuestion: currentQuestion.question,
        expectedVersion: answer.expectedVersion,
        question: {
          ...currentQuestion.question,
          answer: { text: answer.answer, kind: "clarification", at: answer.at },
        },
        event: expect.objectContaining({ generation: 2 }),
      }),
    );
    expect(Object.isFrozen(answerPort.apply.mock.calls[0]![0].state)).toBe(
      true,
    );
  });

  it("holds a clarification that would release an already integrated card", async () => {
    // given: the stopped report also questions an accepted card
    const { answer, currentQuestion, answerPort } = jvmQuestionFixture();
    const question = {
      ...answer.question,
      affectedCards: [
        ...answer.question.affectedCards,
        answer.links[0]!.cardId,
      ],
    };
    answerPort.currentJvmExecutionQuestion.mockReturnValueOnce({
      ...currentQuestion,
      question,
    });

    // when: the owner submits a clarification against that exact open question
    expect(
      await answerExecutionQuestion({ ...answer, question }, answerPort),
    ).toEqual({ kind: "paused", reason: "owner-replan-required" });

    // then: only a changed requirement can proceed to replan
    expect(answerPort.apply).not.toHaveBeenCalled();
  });

  it("returns a conflict if the writer sees movement after verification", async () => {
    // given: the observers can verify the commands but each guarded writer sees movement
    const { ask, recovery, answer, askPort, recoveryPort, answerPort } =
      jvmQuestionFixture();
    askPort.apply.mockResolvedValueOnce({ kind: "conflict" });
    recoveryPort.apply.mockResolvedValueOnce({ kind: "conflict" });
    answerPort.apply.mockResolvedValueOnce({ kind: "conflict" });

    // when: each command reaches its writer
    const asked = await askExecutionQuestion(ask, askPort);
    const recovered = await recoverBlockedClaim(recovery, recoveryPort);
    const answered = await answerExecutionQuestion(answer, answerPort);

    // then: no result claims the question, claim release or answer was recorded
    expect(asked).toEqual({ kind: "rejected", reason: "state-conflict" });
    expect(recovered).toEqual({ kind: "paused", reason: "state-conflict" });
    expect(answered).toEqual({ kind: "rejected", reason: "state-conflict" });
    expect(askPort.apply).toHaveBeenCalledOnce();
    expect(recoveryPort.apply).toHaveBeenCalledOnce();
    expect(answerPort.apply).toHaveBeenCalledOnce();
  });

  it("invalidates an answered plan on a changed requirement and replays its original answer", async () => {
    // given: a current owner requests a requirement change after an integration
    const { answer, answerPort, approval } = jvmQuestionFixture();
    const change = {
      ...answer,
      answerKind: "requirement-change",
      answer: "Require a different response",
    };

    // when: the answer and changed plan are recorded together
    const result = await answerExecutionQuestion(change, answerPort);
    expect(result).toMatchObject({ kind: "answered", eventId: answer.eventId });
    const intent = answerPort.apply.mock.calls[0]![0];
    expect(intent.state).toMatchObject({ head: answer.observedHead });
    expect(intent.state.history.at(-1)).toMatchObject({
      ref: change.planRef,
      status: "invalidated",
      invalidation: { reason: change.answer, at: change.at },
      approval: answer.state.history.at(-1)?.approval,
    });
    expect(
      evaluatePlanAuthorization(
        { ...approval.command, state: intent.state },
        approval.context,
      ).kind,
    ).toBe("rejected");
    expect(intent.previousState.history.at(-1)?.status).toBe("approved");
    const replacement = savePlan({
      at: jvmPlanTime(10),
      operator: answer.operator,
      digest: answer.digest,
      state: intent.state,
      profile: approval.command.state.history.at(-1)!.profile,
      plan: {
        ...approval.command.state.history.at(-1)!.plan,
        goal: change.answer,
      },
    });
    if (replacement.kind !== "saved") throw Error("No replacement JVM draft");
    const next = replacement.state.history.at(-1)!;
    expect(next).toMatchObject({
      status: "draft",
      review: null,
      approval: null,
      head: answer.observedHead,
    });
    expect(next.ref).not.toBe(answer.planRef);
    expect(
      evaluatePlanAuthorization(
        {
          ...approval.command,
          state: replacement.state,
          head: next.head,
          planRef: next.ref,
        },
        approval.context,
      ).kind,
    ).toBe("rejected");

    // then: authenticated replay returns the original event without new authorization or effects
    answerPort.recordedAnswer.mockReturnValue({
      runId: answer.state.runId,
      planRef: answer.planRef,
      operator: answer.operator,
      eventId: intent.event.id,
      question: intent.question,
    });
    const retry = {
      ...change,
      state: replacement.state,
      eventId: "retry-event",
    };
    expect(await answerExecutionQuestion(retry, answerPort)).toEqual(result);
    expect(
      await answerExecutionQuestion(
        { ...retry, answer: "Another change" },
        answerPort,
      ),
    ).toEqual({ kind: "rejected", reason: "conflicting-decision" });
    expect(answerPort.readCurrentApproval).toHaveBeenCalledOnce();
    expect(answerPort.currentJvmExecutionQuestion).toHaveBeenCalledOnce();
    expect(answerPort.apply).toHaveBeenCalledOnce();
  });
});
