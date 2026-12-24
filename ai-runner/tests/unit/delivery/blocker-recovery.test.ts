import { blockerFacts } from "./fixtures.js";
import { expect, it, vi } from "vitest";
import {
  recoverBlockedClaim,
  type BlockerRecoveryPort,
} from "../../../src/domain/delivery/blocker-recovery.js";
import { fixture, h0 } from "./fixtures.js";
it.each(["reviewer", "correction"])(
  "recovers a stopped %s blocker once without releasing a replacement claim",
  async (role) => {
    const plan = fixture();
    const claim = {
      id: "claim",
      generation: 1,
      cardId: "card-1",
      path: "/worker",
      head: h0,
      attemptId: "impl-attempt",
    };
    const input = {
      state: plan.state,
      digest: plan.digest,
      planRef: plan.planRef,
      operator: plan.operator,
      authority: plan.authority,
      expectedVersion: 3,
      observedHead: h0,
      links: [],
      claim,
      observedClaim: claim,
      role,
      workerStatus: "verified-stopped",
      question: {
        id: "q",
        generation: 1,
        text: "Policy?",
        consequence: "wait",
        recommendation: "clarify",
        affectedIds: ["card-1"],
      },
      marker: {
        claimId: "claim",
        claimGeneration: 1,
        attemptId: "review-attempt",
        questionId: "q",
        questionGeneration: 1,
      },
      questionRecorded: false,
      eventId: "recovered",
    };
    // given: the producing role is reserved against the existing worker claim
    let done = false;
    const apply = vi.fn<BlockerRecoveryPort["apply"]>(async () => {
      if (done) return { kind: "conflict" };
      done = true;
      return { kind: "recorded" };
    });
    const proof = blockerFacts(
      plan.planRef,
      claim,
      input.question,
      "review-attempt",
      role,
    );
    const blocker = () => proof;
    // when: the reservation, role output or independently observed exit disagrees
    for (const changed of [
      { effect: { ...proof.effect, status: "running" } },
      { result: { ...proof.result, attemptId: "different" } },
      { reservation: { ...proof.reservation, ownerAttemptId: "other" } },
      { result: { ...proof.result, generation: 2 } },
    ]) {
      expect(
        (
          await recoverBlockedClaim(input, {
            apply,
            blocker: () => ({ ...proof, ...changed }),
          })
        ).kind,
      ).toBe("paused");
    }
    // when: a unique review attempt masks the owner or a previous contributor
    if (role === "reviewer") {
      for (const actor of ["worker", "prior"]) {
        const contributors = [
          ...proof.contributors,
          {
            ...proof.contributors[0]!,
            actor: "prior",
            role: "correction",
            attemptId: "old-fix",
          },
        ];
        const changed = {
          ...proof,
          contributors,
          reservation: { ...proof.reservation, actor },
          result: { ...proof.result, actor },
        };
        expect(
          (await recoverBlockedClaim(input, { apply, blocker: () => changed }))
            .kind,
        ).toBe("paused");
      }
    }
    // then: only the exact stopped role releases this claim, once
    expect(apply).not.toHaveBeenCalled();
    expect((await recoverBlockedClaim(input, { apply, blocker })).kind).toBe(
      "recovered",
    );
    expect((await recoverBlockedClaim(input, { apply, blocker })).kind).toBe(
      "paused",
    );
    for (const change of [
      { observedClaim: { ...claim, generation: 2 } },
      { observedClaim: { ...claim, path: "/other" } },
      { workerStatus: "uncertain" },
      { marker: { ...input.marker, questionGeneration: 2 } },
      { observedHead: "b".repeat(40) },
      { question: { ...input.question, generation: 2, text: "" } },
    ])
      expect(
        (await recoverBlockedClaim({ ...input, ...change }, { apply, blocker }))
          .kind,
      ).not.toBe("recovered");
    expect(apply).toHaveBeenCalledTimes(2);
  },
);

import { workflowFixture, integrationLookup } from "./fixtures.js";
it.each([false, true])(
  "releases an older stopped reviewer only across trusted independent commits (conflict %s)",
  async (conflict) => {
    // given: the proof belongs to the original claim, independently of the current HEAD
    const { input, planRef, c, hc } = workflowFixture(conflict);
    const claim = {
      id: "claim-A",
      generation: 1,
      cardId: "A",
      path: "/worker-A",
      head: h0,
      attemptId: "impl-A",
    };
    const question = {
      id: "q",
      generation: 1,
      text: "Policy?",
      consequence: "A waits",
      recommendation: "clarify",
      affectedIds: ["A"],
    };
    const command = {
      state: input.state,
      digest: input.digest,
      planRef,
      operator: input.operator,
      authority: input.authority,
      expectedVersion: 4,
      eventId: "recover",
      observedHead: hc,
      links: [c],
      claim,
      observedClaim: claim,
      role: "reviewer",
      workerStatus: "verified-stopped",
      question,
      marker: {
        claimId: claim.id,
        claimGeneration: 1,
        attemptId: "review-A",
        questionId: question.id,
        questionGeneration: 1,
      },
      questionRecorded: true,
    };
    const apply = vi.fn<BlockerRecoveryPort["apply"]>(async () => ({
      kind: "recorded",
    }));
    const port = {
      ...integrationLookup(c),
      blocker: () =>
        blockerFacts(planRef, claim, question, "review-A", "reviewer"),
      apply,
    };
    // when: missing history, inconsistent owner proofs or unrelated bases are supplied
    for (const change of [
      { links: [] },
      { observedHead: h0 },
      { workerStatus: "uncertain" },
      { claim: { ...claim, head: hc }, observedClaim: { ...claim, head: hc } },
    ])
      expect(
        (await recoverBlockedClaim({ ...command, ...change }, port)).kind,
      ).toBe("paused");
    const other = { ...claim, head: "9".repeat(40) };
    expect(
      (
        await recoverBlockedClaim(
          { ...command, claim: other, observedClaim: other },
          {
            ...port,
            blocker: () =>
              blockerFacts(planRef, other, question, "review-A", "reviewer"),
          },
        )
      ).kind,
    ).toBe("paused");
    const proof = port.integration(c.id)!;
    for (const incomplete of [
      null,
      { ...proof, observed: { ...proof.observed, parents: [h0, hc] } },
      { ...proof, link: { ...c, checkReceipts: [] } },
    ])
      expect(
        (
          await recoverBlockedClaim(command, {
            ...port,
            integration: () => incomplete,
          })
        ).kind,
      ).toBe("paused");
    expect(apply).not.toHaveBeenCalled();
    // when: the same trusted report reaches the question writer after the independent commit
    const { askExecutionQuestion } =
      await import("../../../src/domain/delivery/questions.js");
    const ask = {
      state: input.state,
      digest: input.digest,
      planRef,
      operator: input.operator,
      authority: input.authority,
      expectedVersion: 4,
      eventId: "ask",
      observedHead: hc,
      links: [c],
      attemptId: "review-A",
      claimId: claim.id,
      claimGeneration: 1,
      questionId: question.id,
      generation: 1,
      priorGeneration: 0,
      affectedIds: ["A"],
      questionText: question.text,
      consequence: question.consequence,
      recommendation: question.recommendation,
      existingOpen: false,
      at: "2026-01-01T00:02:00Z",
    };
    const askApply = vi.fn(async () => ({ kind: "recorded" as const }));
    const currentClaim = {
      id: claim.id,
      runId: "run",
      planRef,
      generation: 1,
      cardId: "A",
      attemptId: claim.attemptId,
      head: h0,
    };
    const questionPort = {
      ...port,
      claim: () => currentClaim,
      apply: askApply,
    };
    expect(
      (
        await askExecutionQuestion(ask, {
          ...questionPort,
          claim: () => ({ ...currentClaim, head: hc }),
        })
      ).kind,
    ).toBe("rejected");
    // A prior check or review attempt already consumed by C cannot also own A's report.
    for (const id of [c.review.attemptId, c.checkReceipts[0]!.attemptId]) {
      const collision = () =>
        blockerFacts(planRef, claim, question, id, "reviewer");
      expect(
        (
          await askExecutionQuestion(
            { ...ask, attemptId: id },
            { ...questionPort, blocker: collision },
          )
        ).kind,
      ).toBe("rejected");
      expect(
        (
          await recoverBlockedClaim(
            { ...command, marker: { ...command.marker, attemptId: id } },
            { ...port, blocker: collision },
          )
        ).kind,
      ).toBe("paused");
    }
    expect(apply).not.toHaveBeenCalled();
    expect(askApply).not.toHaveBeenCalled();
    expect((await askExecutionQuestion(ask, questionPort)).kind).toBe(
      conflict ? "rejected" : "asked",
    );
    // then: only a complete conflict-free extension may preserve the question and release A
    expect((await recoverBlockedClaim(command, port)).kind).toBe(
      conflict ? "paused" : "recovered",
    );
    if (conflict) expect(apply).not.toHaveBeenCalled();
    else
      expect(apply.mock.calls[0]![0]).toMatchObject({
        claim,
        links: [c],
        observedHead: hc,
        blocker: port.blocker(),
      });
  },
);
