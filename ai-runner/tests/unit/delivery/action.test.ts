import { describe, expect, it, vi } from "vitest";
import { selectAction } from "../../../src/domain/delivery/action.js";
const base = {
  runId: "run",
  planRef: "plan",
  reviewedPlanRef: "plan",
  approvedPlanRef: "plan",
  owner: "owner",
  observedOwner: "owner",
  expectedHead: "head",
  observedHead: "head",
  uncertain: false,
  phase: "checked",
  cards: [],
};
describe("delivery action", () => {
  it("refuses stale ownership, approval and uncertain effects", () => {
    for (const change of [
      { observedOwner: "other" },
      { observedHead: "other" },
      { approvedPlanRef: "old" },
      { uncertain: true },
    ])
      expect(selectAction({ ...base, ...change }).kind).toBe("rejected");
  });
  it("does not confuse a ready handoff with human acceptance", () => {
    expect(selectAction({ ...base, phase: "ready" })).toEqual({
      kind: "wait",
      reason: "human-acceptance",
    });
    for (const phase of ["checked", "reviewed"])
      expect(selectAction({ ...base, phase }).kind).toBe("rejected");
    expect(selectAction({ ...base, phase: "verified" })).toEqual({
      kind: "ready",
    });
  });
});

describe("completion and correction", () => {
  it("requests verification when every card has a recorded receipt", () => {
    const cards = [
      {
        id: "A",
        dependsOn: [],
        blocked: false,
        recorded: true,
        definesContract: false,
      },
    ];
    expect(selectAction({ ...base, phase: "implementing", cards })).toEqual({
      kind: "verify",
    });
  });
  it("does not start an unrelated card while fixing without a selected correction target", () => {
    const cards = [
      {
        id: "A",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
    ];
    expect(selectAction({ ...base, phase: "fixing", cards })).toEqual({
      kind: "wait",
      reason: "correction-target",
    });
  });
});

describe("correction scheduling", () => {
  it("pauses correction of a recorded card and prioritizes an unrecorded correction", () => {
    const cards = [
      {
        id: "A",
        dependsOn: [],
        blocked: false,
        recorded: true,
        definesContract: false,
      },
      {
        id: "B",
        dependsOn: ["A"],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
      {
        id: "C",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
    ];
    expect(
      selectAction({ ...base, phase: "fixing", cards, corrections: ["A"] }),
    ).toEqual({ kind: "paused", reason: "recorded-correction" });
    const pending = cards.map((card) =>
      card.id === "A"
        ? { ...card, recorded: false }
        : card.id === "C"
          ? { ...card, definesContract: true }
          : card,
    );
    expect(
      selectAction({
        ...base,
        phase: "fixing",
        cards: pending,
        corrections: ["A"],
      }),
    ).toEqual({ kind: "claim", cardId: "A" });
  });
});

it("selects independent work only after a blocked worker is known to have stopped", () => {
  // given: A is active, C is independent
  const cards = ["A", "C"].map((id) => ({
    id,
    dependsOn: [],
    definesContract: false,
    recorded: false,
    blocked: id === "A",
    active: id === "A",
  }));
  const request = { ...base, phase: "implementing", cards };
  // when: a preview lacks a trusted stop, including missing status
  expect(selectAction(request).kind).toBe("rejected");
  for (const status of ["reserved", "running", "uncertain"]) {
    expect(
      selectAction({ ...request, workerEffects: [{ cardId: "A", status }] })
        .kind,
    ).toBe("rejected");
  }
  // then: confirm the worker stopped before allowing C
  expect(
    selectAction({
      ...request,
      workerEffects: [{ cardId: "A", status: "blocked-and-verified-stopped" }],
    }),
  ).toEqual({ kind: "claim", cardId: "C" });
});

import {
  workflowFixture,
  reviewed,
  scheduling,
  readyStep,
  codeReviewLookup,
  contributorLookup,
  workerRecord,
  integrationLookup,
} from "./fixtures.js";
import { reserveReview } from "../../../src/domain/delivery/review-reservation.js";
import { prepareCardCommit } from "../../../src/domain/delivery/evidence.js";
it.each(["checked", "reviewed"] as const)(
  "shares the %s card command's eligibility without applying it",
  async (phase) => {
    // given: A is checked at the current chain tip
    const { a, c, hc, planRef, input } = workflowFixture();
    const common = {
      state: input.state,
      digest: input.digest,
      operator: input.operator,
      authority: input.authority,
      planRef,
      expectedVersion: 4,
      observedHead: hc,
      links: [c],
      workerEffects: [],
      eventId: "event",
      phase,
    };
    const cards = input.state.history[0]!.plan.cards.map((card) => ({
      id: card.id,
      dependsOn: card.dependsOn,
      definesContract: false,
      blocked: false,
      recorded: card.id === "C",
    }));
    const request = {
      ...base,
      owner: input.operator,
      observedOwner: input.operator,
      planRef,
      approvedPlanRef: planRef,
      reviewedPlanRef: planRef,
      phase,
      expectedHead: hc,
      observedHead: hc,
      cards,
    };
    const apply = vi.fn(async () => ({ kind: "recorded" as const }));
    const facts = {
      ...integrationLookup(c),
      apply,
      contributors: contributorLookup(planRef, ["A", "C"]),
      activeEffects: () => [],
      schedule: () => scheduling(phase, [], [], [], "A"),
      step: readyStep(),
      workerReservation: () => workerRecord(planRef, "A", "impl-A", hc),
      workerCompletion: () => ({
        kind: "role-completion",
        claimId: "claim-A",
        generation: 1,
        ref: a.review.reviewedRef,
        runId: "run",
        planRef,
        cardId: "A",
        attemptId: "impl-A",
        candidate: a.candidate,
        worker: a.review.worker,
        outcome: "completed",
      }),
    };
    for (const recipe of ["unapproved", "missing", "check-A"]) {
      const checkReceipts =
        recipe === "missing"
          ? []
          : a.checkReceipts.map((check) => ({ ...check, recipeId: recipe }));
      const subject = reviewed(a.review, "A", hc, checkReceipts);
      const currentSubject = () => ({
        ...subject,
        phase,
        ...(phase === "checked"
          ? { reviewAttemptId: null, reviewId: null }
          : {}),
      });
      const port = {
        ...facts,
        currentSubject,
        codeReview: codeReviewLookup(a.review, "A", hc, checkReceipts),
      };
      const scope = { kind: "card", cardId: "A" };
      const review = {
        ...common,
        scope,
        candidate: a.candidate,
        candidateRef: a.review.reviewedRef,
        observedRef: a.review.reviewedRef,
        observedTree: a.candidate,
        checkBindings: a.checkBindings,
        checkReceipts,
        attempts: a.attempts,
        worker: a.review.worker,
        workerAttemptId: "impl-A",
        reviewer: a.review.reviewer,
        assignmentId: "assignment",
        attemptId: a.review.attemptId,
        stepGeneration: 1,
        previousAttemptId: null,
        workerExited: true,
        started: 2,
        spentUsd: "0",
        uncertain: false,
      };
      const commit = {
        ...common,
        integrationId: a.id,
        intent: {
          version: 1,
          runId: "run",
          planRef,
          cardId: "A",
          parent: hc,
          tree: a.candidate,
          commit: a.commit,
          checkReceipts: a.checkBindings,
          reviewReceiptId: a.review.id,
        },
        checkReceipts,
        attempts: a.attempts,
        review: a.review,
        correction: null,
      };
      const proposal =
        phase === "checked"
          ? { kind: "review" as const, command: review, facts: port }
          : { kind: "commit" as const, command: commit, facts: port };
      // when: preview and command see an unapproved, incomplete or authorized check
      const eligible = recipe === "check-A";
      expect(selectAction(request, proposal).kind).toBe(
        eligible ? (phase === "checked" ? "review" : "record") : "rejected",
      );
      const effects = [{ cardId: "A", status: "blocked-and-verified-stopped" }];
      const blocked = {
        ...request,
        workerEffects: effects,
        cards: cards.map((card) => ({
          ...card,
          active: card.id === "A",
          blocked: card.id === "A",
        })),
      };
      const stopped = {
        ...port,
        schedule: () => scheduling(phase, [], ["A"], effects, "A"),
        activeEffects: () => effects,
      };
      expect(
        selectAction(blocked, {
          ...proposal,
          command: { ...proposal.command, workerEffects: effects },
          facts: stopped,
        }).kind,
      ).toBe("rejected");
      for (const changed of [
        { currentSubject: () => ({ ...currentSubject(), head: a.candidate }) },
        { schedule: () => scheduling(phase, ["A"], [], [], "A") },
        { integration: () => null },
        { workerCompletion: () => null, codeReview: () => null },
      ])
        expect(
          selectAction(request, { ...proposal, facts: { ...port, ...changed } })
            .kind,
        ).toBe("rejected");
      // then: only the authorized command may write
      expect(apply).not.toHaveBeenCalled();
      const result =
        phase === "checked"
          ? await reserveReview(review, port)
          : await prepareCardCommit(commit, port);
      expect(result.kind).toBe(
        eligible ? (phase === "checked" ? "reserved" : "prepared") : "rejected",
      );
    }
    expect(apply).toHaveBeenCalledOnce();
  },
);
