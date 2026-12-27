import { reserveReview } from "../../../src/domain/delivery/review-reservation.js";
import { reviewed as reviewedSubject } from "./fixtures.js";
import { readyStep, authors, scheduling } from "./fixtures.js";
import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import {
  requestAuthorizedCorrection,
  type AuthorizedCorrectionPort,
} from "../../../src/domain/delivery/correction.js";
import { recordRoleReview } from "../../../src/domain/delivery/review-result.js";
import { prepareCardCommit } from "../../../src/domain/delivery/evidence.js";
import { recoverInterruptedCommit } from "../../../src/domain/delivery/recovery.js";
import { fixture, h0 } from "./fixtures.js";

it.each(["check", "review", "review then check"] as const)(
  "records a %s-triggered correction only after fresh evidence",
  async (scenario) => {
    const mixed = scenario === "review then check";
    const trigger = scenario === "review" ? "review" : "check";
    const requiresRecheck = trigger === "review" || mixed;
    const plan = fixture(mixed ? 2 : 1);
    const first = {
      kind: "correction-reservation",
      runId: "run",
      planRef: plan.planRef,
      cardId: "card-1",
      attemptId: "first",
      originalTree: h0,
      sourceReceiptId: "first-review",
      sourceFindingIds: ["f1"],
      requiredFindingIds: ["f1"],
      recheckId: "first-recheck",
    };
    const profile = plan.state.history[0]!.profile;
    const recipe = profile.checks.find(
      (entry: { scope: string }) => entry.scope === "card",
    )!;
    if (recipe.name !== "npm-test") throw new Error("Expected npm fixture");
    const oldTree = "c".repeat(40),
      newTree = "d".repeat(40),
      commit = "e".repeat(40);
    const baseReceipt = {
      version: 1,
      kind: "check",
      id: "old-check",
      runId: "run",
      planRef: plan.planRef,
      recipeId: recipe.recipeId,
      attemptId: "old-check-attempt",
      candidate: oldTree,
      checkerDigest: profile.checker.digest,
      imageId: profile.checker.imageId,
      checkId: "npm-test",
      argv: recipe.argv,
      assertions: recipe.assertions,
      observedExitCode: 1,
      observedDigest: (recipe.assertions[1] as { digest: string }).digest,
      passed: false,
      scope: "card",
      cardId: "card-1",
    };
    const finding = {
      id: "f1",
      location: "src/file",
      severity: "should-fix",
      priority: "P1",
      rule: "rule",
      trigger: "trigger",
      impact: "impact",
      evidence: ["evidence"],
      reproduction: "case",
      expectedResolution: "repair",
    };
    const oldReview = {
      version: 1,
      id: "old-review",
      planRef: plan.planRef,
      attemptId: "old-review-attempt",
      candidate: oldTree,
      reviewedRef: "old-ref",
      scope: "card",
      worker: "worker",
      reviewer: "reviewer",
      findings: [finding],
    };
    let preparedProof: unknown = null;
    let storedReservation: unknown = null;
    let recheckRecord: unknown = null;
    let version = 0,
      reserved = false,
      commitIntent: unknown = null,
      committed = false;
    const request = {
      state: plan.state,
      digest: plan.digest,
      planRef: plan.planRef,
      operator: plan.operator,
      authority: plan.authority,
      expectedVersion: version,
      phase: "fixing",
      observedHead: h0,
      links: [],
      cardId: "card-1",
      candidate: oldTree,
      review: trigger === "review" ? oldReview : null,
      failedCheck: trigger === "check" ? baseReceipt : null,
      failedAttemptId: trigger === "check" ? "old-check-attempt" : null,
      recheckId: requiresRecheck ? "recheck" : null,
      completed: 0,
      started: 1,
      spentUsd: "0",
      workerEffects: [],
      attemptId: "correction-attempt",
      stepGeneration: mixed ? 2 : 1,
      previousAttemptId: mixed ? "first" : null,
      eventId: "correction",
      uncertain: false,
    };
    if (mixed) {
      // given: the second independent review has its own finding named f1
      const second = {
        ...oldReview,
        findings: [{ ...finding, location: "other.ts" }],
      };
      const rejectApply = vi.fn(async () => ({ kind: "recorded" as const }));
      const secondSource = () => ({
        runId: "run",
        cardId: "card-1",
        head: h0,
        evidence: second,
      });
      // when: one response could accidentally cover both receipts
      const outcome = await requestAuthorizedCorrection(
        {
          ...request,
          review: second,
          failedCheck: null,
          failedAttemptId: null,
        },
        {
          activeEffects: () => [],
          schedule: () => scheduling("fixing", ["card-1"]),
          step: readyStep(request.stepGeneration, request.previousAttemptId),
          priorAttempt: () => ({
            runId: "run",
            planRef: plan.planRef,
            role: "correction",
            scope: "card",
            cardId: "card-1",
            generation: 1,
            status: "completed",
            attemptId: "first",
          }),
          correctionReservation: () => first,
          correctionStarts: () => ({
            runId: "run",
            planRef: plan.planRef,
            cardId: "card-1",
            attempts: mixed ? ["first"] : [],
          }),
          currentCorrection: secondSource,
          apply: rejectApply,
        },
      );
      // then: retain the original review and require an unambiguous owner decision
      expect(outcome).toMatchObject({
        kind: "paused",
        reason: "ambiguous-finding",
      });
      expect(rejectApply).not.toHaveBeenCalled();
    }
    const correctionPort: AuthorizedCorrectionPort = {
      activeEffects: () => [],
      schedule: () => scheduling("fixing", ["card-1"]),
      step: readyStep(request.stepGeneration, request.previousAttemptId),
      priorAttempt: () => ({
        runId: "run",
        planRef: plan.planRef,
        role: "correction",
        scope: "card",
        cardId: "card-1",
        generation: 1,
        status: "completed",
        attemptId: "first",
      }),
      correctionReservation: () => first,
      correctionStarts: () => ({
        runId: "run",
        planRef: plan.planRef,
        cardId: "card-1",
        attempts: mixed ? ["first"] : [],
      }),
      currentCorrection: () => ({
        runId: "run",
        cardId: "card-1",
        head: h0,
        evidence: trigger === "check" ? baseReceipt : oldReview,
      }),
      checkAttempt: (id: string) =>
        id === baseReceipt.attemptId
          ? {
              id,
              kind: "check-attempt",
              runId: "run",
              planRef: plan.planRef,
              cardId: "card-1",
              candidate: oldTree,
              recipeId: recipe.recipeId,
            }
          : null,
      apply: async (intent) => {
        if (
          intent.expectedVersion !== version ||
          reserved ||
          intent.attemptId !== "correction-attempt" ||
          (trigger === "check"
            ? intent.failedAttemptId !== baseReceipt.attemptId
            : intent.review?.id !== oldReview.id)
        )
          return { kind: "conflict" };
        expect(intent.requiredFindings).toEqual(requiresRecheck ? ["f1"] : []);
        reserved = true;
        storedReservation = {
          kind: "correction-reservation",
          runId: "run",
          planRef: plan.planRef,
          cardId: "card-1",
          attemptId: intent.attemptId,
          originalTree: intent.candidate,
          sourceReceiptId: intent.review?.id ?? intent.failedCheck!.id,
          sourceFindingIds: intent.sourceFindingIds,
          requiredFindingIds: intent.requiredFindings,
          recheckId: intent.recheckId,
        };
        version++;
        return { kind: "recorded" };
      },
    };
    if (mixed) {
      // when: the latest check failure hides an unresolved finding from the first review
      const missing = await requestAuthorizedCorrection(
        { ...request, recheckId: null },
        {
          ...correctionPort,
          async apply() {
            throw Error("missing recheck reached correction storage");
          },
        },
      );
      // then: a second start cannot omit that finding's independent recheck
      expect(missing).toEqual({ kind: "rejected", reason: "invalid-recheck" });
      expect(storedReservation).toBeNull();
    }
    expect(
      (await requestAuthorizedCorrection(request, correctionPort)).kind,
    ).toBe("requested");
    const freshCheck = {
      ...baseReceipt,
      id: "fresh-check",
      attemptId: "fresh-check-attempt",
      candidate: newTree,
      observedExitCode: 0,
      passed: true,
    };
    const freshReview = {
      version: 1,
      id: "fresh-review",
      planRef: plan.planRef,
      attemptId: "fresh-review-attempt",
      candidate: newTree,
      reviewedRef: "new-ref",
      scope: "card",
      worker: "worker",
      reviewer: "fresh-reviewer",
      findings: [],
    };
    const freshSubmission = {
      reviewId: "fresh-review",
      reviewer: "fresh-reviewer",
      ref: "new-ref",
      tree: newTree,
      findings: [],
    };
    const reviewFacts: import("../../../src/domain/review/contract.js").ReviewFacts =
      {
        reviewSubmissionBound: (id) => id === freshSubmission.reviewId,
        correctionSubmissionBound: () => false,
        reviewAssignment: () => ({
          worker: "worker",
          reviewer: "fresh-reviewer",
          ref: "new-ref",
          tree: newTree,
          scope: "card",
        }),
        reviewRecorded: () => false,
        correctionAssignment: () => null,
        correctionRecorded: () => false,
        requirementChanged: () => false,
      };
    const subject = reviewedSubject(
      freshReview,
      "card-1",
      h0,
      [freshCheck],
      "correction-attempt",
      true,
    );
    const assignment = {
      subject: { ...subject, phase: "checked" },
      kind: "review-assignment",
      runId: "run",
      planRef: plan.planRef,
      scope: "card",
      cardId: "card-1",
      candidate: newTree,
      ref: "new-ref",
      attemptId: "fresh-review-attempt",
      submissionId: "fresh-review",
      worker: "worker",
      reviewer: "fresh-reviewer",
    };
    const currentAuthors = authors(
      plan.planRef,
      "card-1",
      "worker",
      "correction-attempt",
    );
    const contributors = () =>
      mixed
        ? [...currentAuthors(), { ...currentAuthors()[1]!, attemptId: "first" }]
        : currentAuthors();
    // when: the freshly checked correction is reserved for its own independent review
    const checked = {
      ...subject,
      phase: "checked",
      reviewAttemptId: null,
      reviewId: null,
    };
    const worker = {
      runId: "run",
      planRef: plan.planRef,
      cardId: "card-1",
      attemptId: "correction-attempt",
      claimId: "claim",
      generation: 1,
    };
    const reviewStart = await reserveReview(
      {
        state: plan.state,
        digest: plan.digest,
        planRef: plan.planRef,
        operator: plan.operator,
        authority: plan.authority,
        expectedVersion: version,
        observedHead: h0,
        phase: "checked",
        links: [],
        scope: { kind: "card", cardId: "card-1" },
        candidate: newTree,
        candidateRef: "new-ref",
        observedTree: newTree,
        observedRef: "new-ref",
        checkBindings: [
          { recipeId: recipe.recipeId, receiptId: freshCheck.id },
        ],
        checkReceipts: [freshCheck],
        attempts: { [recipe.recipeId]: freshCheck.attemptId },
        worker: "worker",
        workerAttemptId: "correction-attempt",
        reviewer: "fresh-reviewer",
        assignmentId: "fresh-review",
        attemptId: "fresh-review-attempt",
        stepGeneration: 1,
        previousAttemptId: null,
        eventId: "reserve-review",
        workerExited: true,
        workerEffects: [],
        started: mixed ? 3 : 2,
        spentUsd: "0",
        uncertain: false,
      },
      {
        schedule: () => scheduling("checked", ["card-1"], [], [], "card-1"),
        currentSubject: () => checked,
        activeEffects: () => [],
        contributors,
        step: readyStep(),
        workerReservation: () => ({
          ...worker,
          role: "implementer",
          step: "correction",
          scope: "card",
          path: "/worker",
          head: h0,
          status: "registered",
        }),
        workerCompletion: () => ({
          ...worker,
          ref: "new-ref",
          kind: "role-completion",
          outcome: "completed",
          candidate: newTree,
          worker: "worker",
        }),
        apply: async (intent) => {
          if (
            intent.expectedVersion !== version ||
            !isDeepStrictEqual(checked, intent.subject)
          )
            return { kind: "conflict" };
          version++;
          return { kind: "recorded" };
        },
      },
    );
    // then: the resulting assignment can report against this generation
    expect(reviewStart.kind).toBe("reserved");
    let reviewed = false;
    expect(
      (
        await recordRoleReview(
          {
            state: plan.state,
            digest: plan.digest,
            planRef: plan.planRef,
            operator: plan.operator,
            authority: plan.authority,
            expectedVersion: version,
            phase: "checked",
            attemptId: assignment.attemptId,
            eventId: "fresh-result",
            kind: "review",
            submission: freshSubmission,
          },
          reviewFacts,
          {
            contributors,
            currentSubject: () => assignment.subject,
            assignment: () => assignment,
            apply: async (intent) => {
              if (
                !reserved ||
                intent.expectedVersion !== version ||
                intent.result.kind !== "passed"
              )
                return { kind: "conflict" };
              reviewed = true;
              version++;
              return { kind: "recorded" };
            },
          },
        )
      ).kind,
    ).toBe("passed");
    let rechecked = false;
    if (requiresRecheck) {
      const correctionSubmission = {
        correctionId: "recheck",
        worker: "worker",
        tree: newTree,
        responses: [{ id: "f1", decision: "fixed", evidence: "patch" }],
        recheck: {
          reviewer: "fresh-reviewer",
          tree: newTree,
          findings: [{ id: "f1", decision: "resolved", evidence: "verified" }],
        },
      };
      const correctionFacts: import("../../../src/domain/review/contract.js").ReviewFacts =
        {
          reviewSubmissionBound: () => false,
          correctionSubmissionBound: (id) => id === "recheck",
          reviewAssignment: () => null,
          reviewRecorded: () => false,
          correctionAssignment: () => ({
            worker: "worker",
            reviewer: "fresh-reviewer",
            originalTree: oldTree,
            newTree,
            requiredIds: ["f1"],
          }),
          correctionRecorded: () => false,
          requirementChanged: () => false,
        };
      const correctionAssignment = {
        ...assignment,
        subject: {
          ...subject,
          phase: "fixing",
          reviewId: "recheck",
          reviewAttemptId: "correction-attempt",
        },
        kind: "correction-assignment",
        attemptId: "correction-attempt",
        submissionId: "recheck",
      };
      const correctionRequest = {
        state: plan.state,
        digest: plan.digest,
        planRef: plan.planRef,
        operator: plan.operator,
        authority: plan.authority,
        expectedVersion: version,
        phase: "fixing",
        attemptId: "correction-attempt",
        eventId: "recheck-result",
        kind: "correction",
        submission: correctionSubmission,
      };
      if (mixed) {
        // given: a stored second review introduces the same bare ID as the first
        const duplicate = {
          ...first,
          attemptId: "correction-attempt",
          originalTree: oldTree,
          sourceReceiptId: "another",
          recheckId: "recheck",
        };
        const apply = vi.fn(async () => ({ kind: "recorded" as const }));
        // when: a single disposition claims to cover both findings
        const outcome = await recordRoleReview(
          correctionRequest,
          correctionFacts,
          {
            contributors,
            currentSubject: () => correctionAssignment.subject,
            assignment: () => correctionAssignment,
            correctionReservation: (id) => (id === "first" ? first : duplicate),
            apply,
          },
        );
        // then: no recheck result is admitted
        expect(outcome.kind).toBe("rejected");
        expect(apply).not.toHaveBeenCalled();
      }
      expect(
        (
          await recordRoleReview(correctionRequest, correctionFacts, {
            contributors,
            currentSubject: () => correctionAssignment.subject,
            assignment: () => correctionAssignment,
            correctionReservation: (id) =>
              id === "first" ? first : storedReservation,
            apply: async (value) => {
              if (
                !reserved ||
                value.expectedVersion !== version ||
                value.result.kind !== "passed"
              )
                return { kind: "conflict" };
              rechecked = true;
              recheckRecord = {
                kind: "correction-recheck",
                id: "recheck",
                runId: "run",
                planRef: plan.planRef,
                cardId: "card-1",
                attemptId: "correction-attempt",
                originalTree: oldTree,
                candidate: newTree,
                requiredFindingIds: ["f1"],
                outcome: "passed",
              };
              version++;
              return { kind: "recorded" };
            },
          })
        ).kind,
      ).toBe("passed");
    }
    const intent = {
      version: 1,
      runId: "run",
      planRef: plan.planRef,
      cardId: "card-1",
      parent: h0,
      tree: newTree,
      commit,
      checkReceipts: [{ recipeId: recipe.recipeId, receiptId: "fresh-check" }],
      reviewReceiptId: freshReview.id,
    };
    const correction =
      trigger === "check"
        ? {
            kind: "check",
            ...(mixed ? { recheckReceiptId: "recheck" } : {}),
            correctionAttemptId: "correction-attempt",
            originalTree: oldTree,
            previousCheckIds: [baseReceipt.id],
          }
        : {
            kind: "review",
            correctionAttemptId: "correction-attempt",
            originalTree: oldTree,
            originalReviewId: oldReview.id,
            previousCheckIds: [baseReceipt.id],
            requiredFindingIds: ["f1"],
            recheckReceiptId: "recheck",
          };
    const command = {
      state: plan.state,
      digest: plan.digest,
      planRef: plan.planRef,
      operator: plan.operator,
      authority: plan.authority,
      expectedVersion: version,
      phase: "reviewed",
      observedHead: h0,
      links: [],
      workerEffects: [],
      integrationId: "integrated",
      intent,
      checkReceipts: [freshCheck],
      attempts: { [recipe.recipeId]: freshCheck.attemptId },
      review: freshReview,
      correction,
      eventId: "commit-intent",
    };
    const cardPort = {
      currentSubject: () => subject,
      activeEffects: () => [],
      schedule: () => scheduling("reviewed", ["card-1"], [], [], "card-1"),
      correctionReservation: (id: string) =>
        id === "first" ? first : storedReservation,
      correctionRecheck: () => recheckRecord,
      contributors,
      codeReview: (id: string) =>
        reviewed && id === freshReview.id
          ? {
              review: freshReview,
              kind: "code-review",
              runId: "run",
              cardId: "card-1",
              head: h0,
              checkReceipts: [freshCheck],
              workerAttemptId: "correction-attempt",
              workerGeneration: 1,
              outcome: "passed",
            }
          : null,
      apply: async (
        value: import("../../../src/domain/delivery/evidence.js").CardCommitIntent,
      ) => {
        if (
          !reviewed ||
          (requiresRecheck && !rechecked) ||
          value.expectedVersion !== version ||
          commitIntent ||
          !isDeepStrictEqual(value.correction, correction) ||
          !isDeepStrictEqual(value.checkReceipts, [freshCheck]) ||
          value.attempts[recipe.recipeId] !== freshCheck.attemptId ||
          !isDeepStrictEqual(value.intent.checkReceipts, intent.checkReceipts)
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
          { ...command, checkReceipts: [baseReceipt] },
          cardPort,
        )
      ).kind,
    ).toBe("rejected");
    expect(
      (await prepareCardCommit({ ...command, correction: null }, cardPort))
        .kind,
    ).toBe("rejected");
    if (requiresRecheck)
      expect(
        (
          await prepareCardCommit(
            {
              ...command,
              correction: { ...correction, recheckReceiptId: "invented" },
            },
            cardPort,
          )
        ).kind,
      ).toBe("rejected");
    const inventedCheck = {
      ...freshCheck,
      id: "invented",
      attemptId: "invented-attempt",
    };
    expect(
      (
        await prepareCardCommit(
          {
            ...command,
            intent: {
              ...intent,
              checkReceipts: [
                { recipeId: recipe.recipeId, receiptId: "invented" },
              ],
            },
            checkReceipts: [inventedCheck],
            attempts: { [recipe.recipeId]: "invented-attempt" },
          },
          cardPort,
        )
      ).kind,
    ).toBe("rejected");
    if (mixed) {
      expect(
        (
          await prepareCardCommit(command, {
            ...cardPort,
            correctionRecheck: () => null,
          })
        ).kind,
      ).toBe("rejected");
      expect(
        (
          await prepareCardCommit(command, {
            ...cardPort,
            correctionReservation: (id) =>
              id === "first" ? null : storedReservation,
          })
        ).kind,
      ).toBe("rejected");
      expect(commitIntent).toBeNull();
    }
    if (!mixed && trigger === "check") {
      // when: an earlier review correction is hidden behind the last failed check
      const additional = {
        ...contributors()[1]!,
        attemptId: "earlier-correction",
      };
      const older = {
        kind: "correction-reservation",
        runId: "run",
        planRef: plan.planRef,
        cardId: "card-1",
        attemptId: "earlier-correction",
        originalTree: h0,
        sourceReceiptId: "initial-review",
        sourceFindingIds: ["unresolved"],
        requiredFindingIds: ["unresolved"],
        recheckId: "earlier-recheck",
      };
      const stale = {
        ...cardPort,
        contributors: () => [...contributors(), additional],
        correctionReservation: (id: string) =>
          id === additional.attemptId ? older : storedReservation,
      };
      expect((await prepareCardCommit(command, stale)).kind).toBe("rejected");
      expect(commitIntent).toBeNull();
    }
    expect((await prepareCardCommit(command, cardPort)).kind).toBe("prepared");
    if (mixed)
      expect(preparedProof).toMatchObject({
        earlierCorrections: [first],
        recheck: { requiredFindingIds: ["f1"] },
      });
    const recovery = {
      state: plan.state,
      digest: plan.digest,
      planRef: plan.planRef,
      operator: plan.operator,
      authority: plan.authority,
      expectedVersion: version,
      links: [],
      intent,
      observed: { commit, parents: [h0], tree: newTree, clean: true },
      eventId: "record",
    };
    expect(
      (
        await recoverInterruptedCommit(recovery, {
          pendingCommit: () => preparedProof,
          apply: async (value) => {
            if (value.expectedVersion !== version || !commitIntent || committed)
              return { kind: "conflict" };
            committed = true;
            version++;
            return { kind: "recorded" };
          },
        })
      ).kind,
    ).toBe("recorded");
    expect(committed).toBe(true);
  },
);
