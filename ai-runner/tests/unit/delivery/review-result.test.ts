import { assigned } from "./fixtures.js";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { recordRoleReview } from "../../../src/domain/delivery/review-result.js";
import { finding, port, review, correction } from "../review/fixtures.js";
import { fixture, authors } from "./fixtures.js";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
it("runs F7a and atomically records only a bound review or correction outcome", async () => {
  const plan = fixture();
  const apply = vi.fn<
    import("../../../src/domain/delivery/review-result.js").ReviewResultPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const candidate = "b".repeat(40);
  const subject = assigned(plan.planRef, candidate);
  const correctionSubject = assigned(plan.planRef, candidate, false, true);
  const assignment = {
    subject,
    kind: "review-assignment",
    runId: "run",
    planRef: plan.planRef,
    scope: "card",
    cardId: "card-1",
    candidate,
    ref: "ref",
    attemptId: "attempt",
    submissionId: "r1",
    worker: "worker",
    reviewer: "reviewer",
  };
  const readAssignment = () => assignment;
  const correctionBinding = () => ({
    kind: "correction-reservation",
    runId: "run",
    planRef: plan.planRef,
    cardId: "card-1",
    attemptId: "attempt",
    originalTree: "a".repeat(40),
    sourceReceiptId: "old-review",
    sourceFindingIds: ["f1"],
    requiredFindingIds: ["f1"],
    recheckId: "c1",
  });
  const facts = (overrides: Record<string, unknown> = {}) =>
    port({
      assignment: {
        worker: "worker",
        reviewer: "reviewer",
        ref: "ref",
        tree: candidate,
        scope: "card",
      },
      correction: {
        worker: "worker",
        reviewer: "other",
        originalTree: "a".repeat(40),
        newTree: candidate,
        requiredIds: ["f1"],
      },
      ...overrides,
    });
  const command = {
    state: plan.state,
    digest,
    planRef: plan.planRef,
    operator: plan.operator,
    authority: plan.authority,
    expectedVersion: 3,
    phase: "checked",
    attemptId: "attempt",
    eventId: "event",
    kind: "review",
    submission: { ...review([]), tree: candidate },
  };
  // when: an older result arrives after the same candidate was checked again
  expect(
    (
      await recordRoleReview(command, facts(), {
        apply,
        contributors: authors(plan.planRef, "card-1"),
        assignment: readAssignment,
        currentSubject: () => ({ ...subject, reviewAttemptId: "newer-review" }),
      })
    ).kind,
  ).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
  expect(
    await recordRoleReview(command, facts(), {
      apply,
      contributors: authors(plan.planRef, "card-1"),
      currentSubject: () => subject,
      assignment: readAssignment,
    }),
  ).toMatchObject({
    kind: "passed",
    planRef: plan.planRef,
    attemptId: "attempt",
    eventId: "event",
  });
  expect(
    (
      await recordRoleReview(
        { ...command, submission: { ...review([finding()]), tree: candidate } },
        facts(),
        {
          apply,
          contributors: authors(plan.planRef, "card-1"),
          currentSubject: () => subject,
          assignment: readAssignment,
        },
      )
    ).kind,
  ).toBe("blocked");
  expect(
    (
      await recordRoleReview(command, facts({ boundReview: false }), {
        apply,
        contributors: authors(plan.planRef, "card-1"),
        currentSubject: () => subject,
        assignment: readAssignment,
      })
    ).kind,
  ).toBe("rejected");
  expect(
    (
      await recordRoleReview(
        {
          ...command,
          kind: "correction",
          phase: "fixing",
          submission: {
            ...correction(),
            tree: candidate,
            recheck: { ...correction().recheck, tree: candidate },
          },
        },
        facts(),
        {
          apply,
          contributors: authors(plan.planRef, "card-1", "worker", "attempt"),
          currentSubject: () => correctionSubject,
          correctionReservation: correctionBinding,
          assignment: () => ({
            ...assignment,
            subject: correctionSubject,
            kind: "correction-assignment",
            submissionId: "c1",
            reviewer: "other",
          }),
        },
      )
    ).kind,
  ).toBe("passed");
  const disputed = {
    ...correction(),
    tree: candidate,
    recheck: { ...correction().recheck, tree: candidate },
    responses: [{ id: "f1", decision: "disputed", evidence: "uncertain" }],
  };
  expect(
    (
      await recordRoleReview(
        {
          ...command,
          kind: "correction",
          phase: "fixing",
          submission: disputed,
        },
        facts(),
        {
          apply,
          contributors: authors(plan.planRef, "card-1", "worker", "attempt"),
          currentSubject: () => correctionSubject,
          correctionReservation: correctionBinding,
          assignment: () => ({
            ...assignment,
            subject: correctionSubject,
            kind: "correction-assignment",
            submissionId: "c1",
            reviewer: "other",
          }),
        },
      )
    ).kind,
  ).toBe("paused");
  expect(
    (
      await recordRoleReview(
        {
          ...command,
          kind: "correction",
          phase: "fixing",
          submission: disputed,
        },
        facts({ requirementChanged: true }),
        {
          apply,
          contributors: authors(plan.planRef, "card-1", "worker", "attempt"),
          currentSubject: () => correctionSubject,
          correctionReservation: correctionBinding,
          assignment: () => ({
            ...assignment,
            subject: correctionSubject,
            kind: "correction-assignment",
            submissionId: "c1",
            reviewer: "other",
          }),
        },
      )
    ).kind,
  ).toBe("paused");
  expect(
    (
      await recordRoleReview(command, facts(), {
        contributors: authors(plan.planRef, "card-1"),
        currentSubject: () => subject,
        assignment: readAssignment,
        apply: async () => ({ kind: "conflict" }),
      })
    ).kind,
  ).toBe("rejected");
  for (const change of [
    { runId: "foreign" },
    { planRef: "foreign" },
    { attemptId: "foreign" },
    { candidate: "c".repeat(40) },
    { ref: "foreign" },
    { cardId: "foreign" },
  ])
    expect(
      (
        await recordRoleReview(command, facts(), {
          apply,
          assignment: () => ({ ...assignment, ...change }),
        })
      ).kind,
    ).toBe("rejected");
  // when: a prior worker returns as reviewer after another worker corrected the card
  for (const kind of ["review", "correction"]) {
    const isReview = kind === "review";
    const actor = isReview ? "reviewer" : "other";
    const contributors = () =>
      authors(plan.planRef, "card-1", "worker", "attempt")().map((entry) =>
        entry.actor === "original" ? { ...entry, actor } : entry,
      );
    const submission = isReview
      ? command.submission
      : {
          ...correction(),
          tree: candidate,
          recheck: { ...correction().recheck, tree: candidate },
        };
    expect(
      (
        await recordRoleReview(
          {
            ...command,
            kind,
            phase: isReview ? "checked" : "fixing",
            submission,
          },
          facts(),
          {
            apply,
            contributors,
            currentSubject: () => (isReview ? subject : correctionSubject),
            correctionReservation: correctionBinding,
            assignment: () =>
              isReview
                ? assignment
                : {
                    ...assignment,
                    subject: correctionSubject,
                    kind: "correction-assignment",
                    submissionId: "c1",
                    reviewer: actor,
                  },
          },
        )
      ).kind,
    ).toBe("rejected");
  }
  // then: no review or recheck from a contributor reaches storage
  expect(apply).toHaveBeenCalledTimes(5);
  expect(apply.mock.calls[3]![0].result.kind).toBe("paused");
  expect(apply.mock.calls[4]![0].result.kind).toBe("replan");
});
it("durably pauses a blocking stage review", async () => {
  const plan = fixture();
  const candidate = "b".repeat(40);
  const submission = {
    ...review([finding({ scope: "stage" })]),
    tree: candidate,
  };
  const assignment = {
    subject: assigned(plan.planRef, candidate, true),
    kind: "review-assignment",
    runId: "run",
    planRef: plan.planRef,
    scope: "stage",
    cardId: null,
    candidate,
    ref: "ref",
    attemptId: "attempt",
    submissionId: "r1",
    worker: "worker",
    reviewer: "reviewer",
  };
  const facts = port({
    assignment: {
      worker: "worker",
      reviewer: "reviewer",
      ref: "ref",
      tree: candidate,
      scope: "stage",
    },
  });
  const apply = vi.fn<
    import("../../../src/domain/delivery/review-result.js").ReviewResultPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const result = await recordRoleReview(
    {
      state: plan.state,
      digest,
      planRef: plan.planRef,
      operator: plan.operator,
      authority: plan.authority,
      expectedVersion: 3,
      phase: "checked",
      attemptId: "attempt",
      eventId: "stage-blocked",
      kind: "review",
      submission,
    },
    facts,
    {
      apply,
      currentSubject: () => assignment.subject,
      assignment: () => assignment,
      contributors: () => [
        {
          runId: "run",
          planRef: plan.planRef,
          cardId: "card-1",
          attemptId: "impl",
          actor: "worker",
          role: "implementer",
        },
      ],
    },
  );
  expect(result.kind).toBe("paused");
  expect(apply.mock.calls[0]![0]).toMatchObject({
    disposition: "pause",
    result: { kind: "blocked" },
  });
});
it("rejects when F7a assignment disagrees with the persisted role scope or worker", async () => {
  const plan = fixture();
  const candidate = "b".repeat(40);
  const submission = { ...review([]), tree: candidate };
  const assignment = {
    subject: assigned(plan.planRef, candidate, true),
    kind: "review-assignment",
    runId: "run",
    planRef: plan.planRef,
    scope: "stage",
    cardId: null,
    candidate,
    ref: "ref",
    attemptId: "attempt",
    submissionId: "r1",
    worker: "worker",
    reviewer: "reviewer",
  };
  const command = {
    state: plan.state,
    digest,
    planRef: plan.planRef,
    operator: plan.operator,
    authority: plan.authority,
    expectedVersion: 3,
    phase: "checked",
    attemptId: "attempt",
    eventId: "result",
    kind: "review",
    submission,
  };
  const apply = vi.fn<
    import("../../../src/domain/delivery/review-result.js").ReviewResultPort["apply"]
  >(async () => ({ kind: "recorded" }));
  for (const mismatch of [
    {
      worker: "worker",
      reviewer: "reviewer",
      ref: "ref",
      tree: candidate,
      scope: "card",
    },
    {
      worker: "foreign",
      reviewer: "reviewer",
      ref: "ref",
      tree: candidate,
      scope: "stage",
    },
  ])
    expect(
      (
        await recordRoleReview(command, port({ assignment: mismatch }), {
          apply,
          currentSubject: () => assignment.subject,
          assignment: () => assignment,
        })
      ).kind,
    ).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
});
it("rejects a stage review submitted by any contributing implementer", async () => {
  const plan = fixture();
  const candidate = "b".repeat(40);
  const submission = { ...review([]), tree: candidate, reviewer: "worker-A" };
  const assignment = {
    subject: assigned(plan.planRef, candidate, true, false, "stage-worker"),
    kind: "review-assignment",
    runId: "run",
    planRef: plan.planRef,
    scope: "stage",
    cardId: null,
    candidate,
    ref: "ref",
    attemptId: "attempt",
    submissionId: "r1",
    worker: "stage-worker",
    reviewer: "worker-A",
  };
  const facts = port({
    assignment: {
      worker: "stage-worker",
      reviewer: "worker-A",
      ref: "ref",
      tree: candidate,
      scope: "stage",
    },
  });
  const apply = vi.fn<
    import("../../../src/domain/delivery/review-result.js").ReviewResultPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const result = await recordRoleReview(
    {
      state: plan.state,
      digest,
      planRef: plan.planRef,
      operator: plan.operator,
      authority: plan.authority,
      expectedVersion: 3,
      phase: "checked",
      attemptId: "attempt",
      eventId: "result",
      kind: "review",
      submission,
    },
    facts,
    {
      apply,
      currentSubject: () => assignment.subject,
      assignment: () => assignment,
      contributors: () => [
        {
          runId: "run",
          planRef: plan.planRef,
          cardId: "card-1",
          attemptId: "impl-A",
          actor: "worker-A",
          role: "implementer",
        },
      ],
    },
  );
  expect(result.kind).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
});
it("rejects a coherent substitution of correction findings and original tree", async () => {
  const plan = fixture();
  const candidate = "b".repeat(40),
    originalTree = "a".repeat(40);
  const assignment = {
    subject: assigned(plan.planRef, candidate, false, true),
    kind: "correction-assignment",
    runId: "run",
    planRef: plan.planRef,
    scope: "card",
    cardId: "card-1",
    candidate,
    ref: "ref",
    attemptId: "attempt",
    submissionId: "c1",
    worker: "worker",
    reviewer: "other",
  };
  const reservation = {
    kind: "correction-reservation",
    runId: "run",
    planRef: plan.planRef,
    cardId: "card-1",
    attemptId: "attempt",
    originalTree,
    sourceReceiptId: "old-review",
    sourceFindingIds: ["f1"],
    requiredFindingIds: ["f1"],
    recheckId: "c1",
  };
  const forged = {
    ...correction(),
    tree: candidate,
    responses: [{ id: "other", decision: "fixed", evidence: "patch" }],
    recheck: {
      reviewer: "other",
      tree: candidate,
      findings: [{ id: "other", decision: "resolved", evidence: "verified" }],
    },
  };
  const facts = port({
    correction: {
      worker: "worker",
      reviewer: "other",
      originalTree: "c".repeat(40),
      newTree: candidate,
      requiredIds: ["other"],
    },
  });
  const apply = vi.fn<
    import("../../../src/domain/delivery/review-result.js").ReviewResultPort["apply"]
  >(async () => ({ kind: "recorded" }));
  const result = await recordRoleReview(
    {
      state: plan.state,
      digest,
      planRef: plan.planRef,
      operator: plan.operator,
      authority: plan.authority,
      expectedVersion: 3,
      phase: "fixing",
      attemptId: "attempt",
      eventId: "event",
      kind: "correction",
      submission: forged,
    },
    facts,
    {
      apply,
      currentSubject: () => assignment.subject,
      contributors: authors(plan.planRef, "card-1", "worker", "attempt"),
      assignment: () => assignment,
      correctionReservation: () => reservation,
    },
  );
  expect(result.kind).toBe("rejected");
  expect(apply).not.toHaveBeenCalled();
});
