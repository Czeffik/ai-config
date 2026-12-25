import { transitionPlan } from "../../../src/domain/plans/transition.js";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import { recordRoleCompletion } from "../../../src/domain/coordination/roles.js";
import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import { machineReceipt } from "../../../src/domain/evidence.js";
import { expect, it } from "vitest";
import {
  recordOrdinaryReview,
  reserveOrdinaryReview,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import {
  ordinaryCheckKey,
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { evaluateReview } from "../../../src/domain/review/contract.js";
import { bump, currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { fixture } from "../../unit/coordination/ordinary-check-fixtures.js";
import { finding } from "../../unit/review/fixtures.js";
import { temporaryHome } from "./fixtures.js";

async function checkedFixture(limit: number) {
  const original = fixture("card");
  expect(
    await reserveOrdinaryCheck(
      original.request("first-check"),
      original.digest,
      original.port,
    ),
  ).toMatchObject({ kind: "reserved" });
  expect(
    await recordOrdinaryCheck(
      await original.observe("first-check", true),
      original.port,
    ),
  ).toMatchObject({ kind: "recorded" });
  const run = original.run();
  const active = run.state.history[0]!;
  const plan = { operator: run.state.owner, digest: original.digest };
  const saved = savePlan({
    ...plan,
    at: active.savedAt,
    state: { ...run.state, history: [], revision: 0 },
    plan: active.plan,
    profile: {
      ...active.profile,
      limits: { ...active.profile.limits, corrections: limit },
    },
  });
  if (saved.kind !== "saved") throw Error("No fixture plan");
  const planRef = saved.state.history[0]!.ref;
  const reviewed = reviewPlan({
    ...plan,
    state: saved.state,
    planRef,
    at: active.review!.at,
    author: active.plan.author,
    reviewer: active.review!.reviewer,
    reviewReceiptId: active.review!.receiptId,
    findings: [],
  });
  if (reviewed.kind !== "reviewed") throw Error("No fixture review");
  const approved = approvePlan({
    ...plan,
    state: reviewed.state,
    planRef,
    at: active.approval!.at,
    approvalProofId: active.approval!.proofId,
  });
  if (approved.kind !== "approved") throw Error("No fixture approval");
  const bind = <T>(value: T): T =>
    JSON.parse(
      JSON.stringify(value).replaceAll(original.owner.planRef, planRef),
    ) as T;
  const checked = { ...bind(run), state: approved.state };
  const basis = ordinaryCheckProof(
    original.owner,
    run.version,
    original.digest,
    original.port,
  )!;
  return {
    ...original,
    owner: bind(original.owner),
    subject: bind(original.subject),
    run: () => checked,
    proof: { run: checked, proof: bind(basis.proof) },
    prior: bind(original.records.get("first-check")!),
    request: (id: string) => bind(original.request(id)),
    gate: () => bind(original.gate()),
    port: {
      ...original.port,
      contributors: () => bind(original.port.contributors()),
      workerReservation: () => bind(original.port.workerReservation!()),
      workerCompletion: () => bind(original.port.workerCompletion!()),
      workerExit: () => bind(original.port.workerExit()),
      integration: (id: string) => bind(original.port.integration!(id)),
    },
  };
}

it.each([
  ["must-fix", "passed", 1, "review-first", false, undefined],
  ["should-fix", "passed", 1, "recheck-first", false, undefined],
  ["must-fix", "disputed", 2, "review-first", false, undefined],
  ["must-fix", "failed", 2, "review-first", false, undefined],
  ["should-fix", "uncertain", 2, "review-first", false, undefined],
  ["should-fix", "reopened", 1, "recheck-first", false, undefined],
  ["should-fix", "reopened", 2, "recheck-first", false, undefined],
  ["should-fix", "reopened", 1, "review-first", true, undefined],
  ["should-fix", "reopened", 1, "recheck-first", true, undefined],
  ["should-fix", "reopened", 2, "review-first", true, undefined],
  ["should-fix", "reopened", 2, "recheck-first", true, undefined],
  ["should-fix", "reopened", 1, "review-first", true, "recover-recheck"],
  ["should-fix", "reopened", 1, "recheck-first", true, "recover-recheck"],
  ["should-fix", "reopened", 2, "review-first", true, "recover-recheck"],
  ["should-fix", "reopened", 2, "recheck-first", true, "recover-recheck"],
  ["must-fix", "passed", 1, "review-first", false, "recover-recheck"],
  ["must-fix", "passed", 1, "review-first", false, "generic-positive-first"],
  ["must-fix", "passed", 1, "recheck-first", false, "generic-stop-first"],
  ["must-fix", "passed", 1, "recheck-first", false, "generic-pending-first"],
  ["must-fix", "passed", 1, "recheck-first", false, "recover-unrelated-pause"],
  ["must-fix", "passed", 1, "review-first", false, "correction-duplicate"],
  ["must-fix", "passed", 1, "review-first", false, "correction-unknown"],
  ["must-fix", "passed", 1, "review-first", false, "correction-missing"],
  ["should-fix", "passed", 2, "recheck-first", false, "recheck-duplicate"],
  ["should-fix", "passed", 2, "recheck-first", false, "recheck-unknown"],
  [
    "should-fix",
    "passed",
    2,
    "recheck-first",
    false,
    "recheck-prior-uncertain-unknown",
  ],
  ["should-fix", "passed", 2, "recheck-first", false, "recheck-missing"],
] as const)(
  "persists %s %s with limit %s in %s order (new generic findings: %s, observation case: %s)",
  async (priority, resolution, limit, order, generalBlocked, variant) => {
    // given: ongoing card B, a passing check and an independently stopped reviewer
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    using seed = openStorage(temp.home);
    const f = await checkedFixture(limit);
    const {
      state,
      version,
      phase,
      refEffect: _ref,
      checkerEffect: _checker,
      liveRole: _role,
      ...view
    } = f.run();
    const active = state.history.at(-1)!;
    const key = [f.owner.runId, f.owner.planRef];
    const { prior, proof } = f;
    const origin = f.subject.origin!;
    const review = {
      reviewId: "review",
      reviewer: "reviewer",
      ref: f.subject.ref,
      tree: f.subject.tree,
      findings: [finding({ priority })],
    };
    const reviewFacts = {
      reviewSubmissionBound: (id: string, value: unknown) =>
        id === review.reviewId && value === review,
      reviewAssignment: () => ({
        worker: origin.worker,
        reviewer: review.reviewer,
        ref: review.ref,
        tree: review.tree,
        scope: "card",
      }),
      reviewRecorded: () => false,
      correctionSubmissionBound: () => false,
      correctionAssignment: () => null,
      correctionRecorded: () => false,
      requirementChanged: () => false,
    };
    const evaluation = evaluateReview(review, reviewFacts);
    expect(evaluation.kind).toBe("blocked");
    const subject = {
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      phase: "checked",
      cardId: origin.cardId,
      head: f.subject.head,
      candidate: review.tree,
      ref: review.ref,
      worker: origin.worker,
      workerAttemptId: origin.attemptId,
      workerGeneration: origin.generation,
      correctionAttemptId: null,
      checkReceipts: [prior.execution.receipt],
      reviewId: review.reviewId,
      reviewAttemptId: "review-attempt",
    };
    expect(
      seed.write((tx) => {
        tx.insert("run", [f.owner.runId], {
          state,
          version,
          phase,
          sessionsStarted: 2,
          spentUsd: "0",
        });
        tx.insert("ordinary-subject", key, view);
        tx.insert("links", key, view.links);
        tx.insert("schedule", key, {
          phase,
          corrections: [],
          blockedCards: [],
          workerEffects: [],
          checkedCardId: origin.cardId,
        });
        tx.insert("contributors", key, f.port.contributors());
        tx.insert(
          "authority",
          [f.owner.runId, f.authority.proofId],
          f.authority,
        );
        tx.insert("plan-review", [active.review!.receiptId], {
          id: active.review!.receiptId,
          runId: f.owner.runId,
          planRef: f.owner.planRef,
          author: active.plan.author,
          reviewer: active.review!.reviewer,
          passed: true,
        });
        tx.insert("plan-approval", [f.owner.runId, active.approval!.proofId], {
          owner: f.owner,
          reviewId: active.review!.receiptId,
          authority: { actor: state.owner, proofId: active.approval!.proofId },
        });
        tx.insert("ordinary-gate", ordinaryCheckKey(view.subject), f.gate());
        tx.insert("ordinary-check", [prior.attempt.id], prior);
        tx.insert(
          "worker-reservation",
          [origin.attemptId],
          f.port.workerReservation!(),
        );
        tx.insert(
          "worker-completion",
          [origin.attemptId],
          f.port.workerCompletion!(),
        );
        tx.insert("worker-exit", [origin.attemptId], f.port.workerExit());
        tx.insert("ordinary-review", [subject.reviewAttemptId], {
          intent: {
            attemptId: subject.reviewAttemptId,
            reviewer: review.reviewer,
          },
          expected: proof,
        });
        tx.insert("review-subject", key, subject);
        tx.insert("review-assignment", [subject.reviewAttemptId], {
          kind: "review-assignment",
          subject,
          runId: f.owner.runId,
          planRef: f.owner.planRef,
          scope: "card",
          cardId: origin.cardId,
          candidate: review.tree,
          ref: review.ref,
          attemptId: subject.reviewAttemptId,
          submissionId: review.reviewId,
          worker: origin.worker,
          reviewer: review.reviewer,
        });
        tx.insert("role-result", [f.owner.runId, subject.reviewAttemptId], {
          evidence: {
            review: evaluation,
            observation: { result: { kind: "review", submission: review } },
          },
        });
        for (const link of view.links)
          tx.insert("integration", [link.id], f.port.integration!(link.id));
      }),
    ).toBe("recorded");
    const fence = store.claimSupervisor(f.owner.runId, null)!;
    const ordinary = store.run(fence).ordinary;
    const now = () => store.readRun(f.owner.runId)!.version;
    const common = {
      state,
      digest: f.digest,
      planRef: f.owner.planRef,
      operator: f.operator,
      authority: f.authority,
    };
    // when: storing the blocking review through the ordinary domain command
    expect(
      await recordOrdinaryReview(
        {
          ...common,
          expectedVersion: now(),
          phase: "checked",
          attemptId: subject.reviewAttemptId,
          eventId: "review-blocked",
          kind: "review",
          submission: review,
        },
        f.digest,
        { ...reviewFacts, reviewSubmissionBound: () => true },
        ordinary.port,
      ),
    ).toMatchObject({ kind: "blocked" });
    // then: it atomically selects a correction and retains the exact trigger
    const trigger = ordinary.port.currentCorrection!(
      f.owner.runId,
      f.owner.planRef,
      origin.cardId,
    ) as { evidence: unknown } | null;
    expect(trigger).toMatchObject({
      evidence: { id: review.reviewId, findings: [{ severity: priority }] },
    });
    expect(
      ordinary.port.schedule!(f.owner.runId, f.owner.planRef),
    ).toMatchObject({ phase: "fixing", corrections: [origin.cardId] });
    expect(
      await ordinary.requestCorrection({
        ...common,
        phase: "fixing",
        expectedVersion: now(),
        observedHead: f.subject.head,
        links: view.links,
        cardId: origin.cardId,
        candidate: review.tree,
        review: trigger!.evidence,
        failedCheck: null,
        failedAttemptId: null,
        recheckId: "finding-recheck",
        completed: 0,
        started: 2,
        spentUsd: "0",
        workerEffects: [],
        attemptId: "correction",
        stepGeneration: 1,
        previousAttemptId: null,
        eventId: "correction-reserved",
        uncertain: false,
      }),
    ).toMatchObject({ kind: "requested" });
    expect(ordinary.port.correctionReservation!("correction")).toMatchObject({
      requiredFindingIds: ["f1"],
      sourceReceiptId: review.reviewId,
    });

    // when: the correction has stopped on a new tree and its fresh trusted checker passes
    const all = store.run(fence);
    const correctedOrigin = {
      ...origin,
      attemptId: "correction",
      claimId: "corrected-claim",
      path: "/workers/corrected",
      worker: "correction-worker",
    };
    const corrected = {
      ...f.subject,
      phase: "ordinary-card" as const,
      origin: correctedOrigin,
      tree: resolution === "disputed" ? f.subject.tree : "f".repeat(40),
      sourceId: "corrected",
      generation: now(),
    };
    const workCandidate = {
      kind: "candidate" as const,
      tree: corrected.tree,
      changedPaths: ["src/change.ts"],
    };
    const reviewerStep = [...key, "reviewer", "card", origin.cardId];
    const previousStep = {
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      role: "reviewer",
      scope: "card",
      cardId: origin.cardId,
      generation: 1,
      status: "completed",
      previousAttemptId: null,
      retryAuthorized: false,
    };
    const correctedWorktree = {
      ...f.owner,
      id: "corrected-view",
      claimId: correctedOrigin.claimId,
      generation: correctedOrigin.generation,
      attemptId: correctedOrigin.attemptId,
      path: correctedOrigin.path,
      ref: `refs/heads/${corrected.ref}`,
      head: corrected.head,
      access: "write" as const,
    };
    async function stoppedRole(
      a: ModelAssignment,
      id: string,
      result: Parameters<typeof all.roles.observe>[0]["result"],
      structured: Parameters<typeof all.roles.observe>[1],
      provideCost = false,
    ) {
      const reservationId = `effect-${id}`;
      expect(all.roles.bindAssignment(a)).toBe("recorded");
      expect(
        all.roles.reserveLaunch({
          assignment: a,
          expectedVersion: now(),
          reservationId,
          observedHead: corrected.head,
          environment: {
            assignmentId: a.id,
            worktree: a.worktree,
            settings: a.requested,
            input: a.input,
            mode: "isolated",
            gitWrite: false,
            stateWrite: false,
            restricted: true,
          },
        }),
      ).toBe("recorded");
      if (structured)
        expect(all.roles.structuredOutputMode(reservationId)).toEqual({
          kind: structured.kind,
          correctionId: structured.correctionId,
        });
      else expect(all.roles.structuredOutputMode(reservationId)).toBeTruthy();
      const authority = {
        owner: f.owner,
        reservationId,
        executor: "executor",
        leaseId: `lease-${id}`,
        until: 10,
      };
      expect(all.effects.authorize(authority)).toBe("recorded");
      const facts = all.effects.facts(reservationId)!;
      expect(
        await recordEffect(
          {
            kind: "start",
            expectedVersion: now(),
            reservation: facts.reservation,
            observation: null,
            authority,
            now: 1,
          },
          facts,
          all.effects.port,
        ),
      ).toMatchObject({ kind: "started" });
      const observation = {
        assignment: a,
        reservationId,
        observationId: id,
        exit:
          result.kind === "uncertain"
            ? ("unknown" as const)
            : ("stopped" as const),
        observed: { model: null, effort: null },
        result,
      };
      const commandFor = (observationId: string) => ({
        assignment: a,
        reservationId,
        observationId,
        expectedVersion: now(),
        transitionId: `result-${observationId}`,
        eventId: `event-${observationId}`,
      });
      const usageAt = (chargeUsd: string) => ({
        id: `usage-${id}`,
        assignment: a,
        phase: "closed" as const,
        segments: [
          {
            id,
            sessionId: a.sessionId,
            evidenceId: `charge-${id}`,
            state: "observed" as const,
          },
        ],
        observations: [
          {
            identity: {
              runId: a.runId,
              approvedRef: a.planRef,
              attemptId: a.attemptId,
              assignmentId: a.id,
              segmentId: id,
              role: a.role,
              scope: "card" as const,
              scopeId: origin.cardId,
            },
            receiptId: `charge-${id}`,
            mode: "incremental" as const,
            epoch: "initial",
            sequence: 0,
            input: 1,
            cachedInput: 0,
            output: 1,
            reasoning: 0,
            context: null,
            chargeUsd,
          },
        ],
      });
      const priorUncertain = variant === "recheck-prior-uncertain-unknown";
      const unrelatedPause = variant === "recover-unrelated-pause";
      const recoverUncertain =
        (variant === "recover-recheck" || unrelatedPause) &&
        structured?.kind === "recheck";
      const uncertain = {
        ...observation,
        observationId: `uncertain-${id}`,
        exit: "unknown" as const,
        result: { kind: "uncertain" as const, reason: "awaiting exact stop" },
      };
      const recoverGeneric =
        variant?.startsWith("generic-") && structured?.kind === "recheck";
      if (recoverGeneric) {
        const modelStarted = {
          id: `start-recovery-${id}`,
          reservationId,
          owner: f.owner,
          target: facts.reservation.target,
          status: "observed" as const,
          result: {
            kind: "model-started" as const,
            assignment: a,
            sessionId: a.sessionId,
          },
        };
        expect(
          await recordEffect(
            {
              kind: "recover",
              expectedVersion: now(),
              reservation: facts.reservation,
              observation: null,
            },
            all.effects.facts(reservationId),
            all.effects.port,
          ),
        ).toMatchObject({ kind: "reconciled", state: "uncertain" });
        expect(all.roles.result(f.owner, a.attemptId)).toBeNull();
        if (variant !== "generic-pending-first")
          expect(all.effects.observe(modelStarted)).toBe("recorded");
        using reopened = openSqliteRunner(temp.home);
        const restarted = reopened.run(fence);
        if (variant === "generic-stop-first")
          expect(restarted.roles.observe(observation, structured)).toBe(
            "recorded",
          );
        if (variant === "generic-pending-first") {
          expect(restarted.roles.observe(observation)).toBe("recorded");
          expect(
            restarted.effects.observe({
              ...modelStarted,
              id: "foreign-session",
              result: { ...modelStarted.result, sessionId: "foreign-session" },
            }),
          ).toBe("conflict");
          expect(restarted.effects.observe(modelStarted)).toBe("recorded");
        }
        const current = restarted.effects.facts(reservationId)!;
        expect(
          await recordEffect(
            {
              kind: "recover",
              expectedVersion: now(),
              reservation: current.reservation,
              observation: modelStarted,
            },
            current,
            restarted.effects.port,
          ),
        ).toMatchObject({ kind: "reconciled", state: "observed" });
        expect(restarted.roles.result(f.owner, a.attemptId)).toBeNull();
        expect(reopened.readRun(f.owner.runId)?.sessionsStarted).toBe(4);
      }
      if (
        recoverUncertain ||
        (priorUncertain && structured?.kind === "recheck")
      ) {
        const original = commandFor(uncertain.observationId);
        expect(all.roles.observe(uncertain)).toBe("recorded");
        expect(
          await recordRoleCompletion(
            original,
            all.roles.completionFacts(original)!,
            all.roles.completionPort(),
          ),
        ).toMatchObject({ kind: "recorded" });
        expect(store.readRun(f.owner.runId)).toMatchObject({
          phase: "paused",
          sessionsStarted: 4,
        });
        expect(all.effects.facts(reservationId)?.state).toBe("uncertain");
        if (unrelatedPause)
          expect(
            seed.write((tx) =>
              bump(tx, currentRun(tx, f.owner.runId)!, { phase: "paused" }),
            ),
          ).toBe("recorded");
        if (result.kind !== "review") throw new Error("expected review");
        expect(
          all.roles.observe(
            {
              ...observation,
              result: {
                ...result,
                submission: { ...passed, ref: "wrong-candidate-ref" },
              },
            },
            structured,
          ),
        ).toBe("conflict");
        expect(all.roles.pendingStructuredOutput(reservationId)).toBeNull();
      }
      if (structured && variant?.startsWith(`${structured.kind}-`)) {
        const findings =
          structured.kind === "correction"
            ? structured.responses
            : structured.findings;
        const finding = findings[0]!;
        const invalid = variant.endsWith("-duplicate")
          ? [finding, finding]
          : variant.endsWith("-unknown")
            ? [{ ...finding, id: "foreign-finding" }]
            : [];
        const invalidOutput = {
          ...structured,
          ...(structured.kind === "correction"
            ? { responses: invalid }
            : { findings: invalid }),
        } as typeof structured;
        if (variant.endsWith("-missing")) {
          expect(all.roles.observe(observation)).toBe("recorded");
          expect(
            all.roles.pendingStructuredOutput(reservationId),
          ).toMatchObject({
            observation,
          });
          expect(all.effects.facts(reservationId)?.state).toBe("executing");
        }
        expect(all.roles.observe(observation, invalidOutput)).toBe("recorded");
        expect(store.readRun(f.owner.runId)?.phase).toBe("paused");
        expect(all.roles.pendingStructuredOutput(reservationId)).toBeNull();
        expect(all.roles.rejectedStructuredOutput(reservationId)).toMatchObject(
          {
            observation,
            rejection: {
              reason: "finding-ids-mismatch",
              output: invalidOutput,
            },
          },
        );
        expect(all.roles.completionFacts(commandFor(id))).toBeNull();
        const previousUncertainty = all.roles.result(f.owner, a.attemptId);
        if (priorUncertain)
          expect(previousUncertainty).toMatchObject({
            state: "uncertain",
            evidence: { observation: uncertain },
          });
        else expect(previousUncertainty).toBeNull();
        expect(all.effects.facts(reservationId)?.state).toBe("observed");
        expect(store.readRun(f.owner.runId)).toMatchObject({
          sessionsStarted: structured.kind === "correction" ? 3 : 4,
          spentUsd: null,
        });
        expect(ordinary.correctionOutcome("finding-recheck")).toBeNull();
        expect(
          seed.read((tx) =>
            tx.get("event-id", [`role-output-rejected:${reservationId}`]),
          ),
        ).toBeTruthy();
        const pausedVersion = now();
        using reopened = openSqliteRunner(temp.home);
        const restarted = reopened.run(fence);
        expect(restarted.roles.observe(observation, invalidOutput)).toBe(
          "recorded",
        );
        expect(restarted.roles.observe(observation, structured)).toBe(
          "conflict",
        );
        expect(
          restarted.roles.observe(
            { ...observation, observationId: "replacement" },
            structured,
          ),
        ).toBe("conflict");
        expect(now()).toBe(pausedVersion);
        expect(
          restarted.roles.observe({
            ...observation,
            observationId: `failed-${id}`,
            result: { kind: "failed", reason: "Replacement" },
          }),
        ).toBe("conflict");
        const current = reopened.readRun(f.owner.runId)!;
        const replan = {
          action: "replan" as const,
          eventId: "owner-change-after-rejected-output",
          expectedStateVersion: current.version,
          authority: f.authority,
          command: {
            state: current.state,
            planRef: f.owner.planRef,
            operator: f.operator,
            digest: f.digest,
            at: "2027-01-01T00:02:00Z",
            reason: "Update fixture requirements after rejected output",
          },
        };
        expect(
          await transitionPlan(
            {
              ...replan,
              authority: { ...f.authority, proofId: "not-an-owner-decision" },
            },
            restarted.transition,
          ),
        ).toMatchObject({ kind: "rejected" });
        expect(now()).toBe(pausedVersion);
        expect(
          await transitionPlan(replan, restarted.transition),
        ).toMatchObject({ kind: "recorded" });
        expect(reopened.readRun(f.owner.runId)).toMatchObject({
          phase: "planning",
          sessionsStarted: current.sessionsStarted,
          spentUsd: null,
        });
        expect(
          restarted.roles.rejectedStructuredOutput(reservationId),
        ).toMatchObject({
          observation,
          rejection: { reason: "finding-ids-mismatch", output: invalidOutput },
        });
        expect(restarted.roles.result(f.owner, a.attemptId)).toEqual(
          previousUncertainty,
        );
        if (priorUncertain) {
          expect(
            await transitionPlan(
              {
                action: "save",
                eventId: "replacement-draft-after-rejected-output",
                expectedStateVersion: now(),
                authority: f.authority,
                command: {
                  state: reopened.readRun(a.runId)!.state,
                  operator: f.operator,
                  digest: f.digest,
                  at: "2027-01-01T00:03:00Z",
                  plan: active.plan,
                  profile: active.profile,
                },
              },
              restarted.transition,
            ),
          ).toMatchObject({ kind: "recorded" });
          expect(reopened.readRun(a.runId)?.state.history.at(-1)?.ref).not.toBe(
            a.planRef,
          );
        }
        const observed = usageAt("1.25");
        const unavailable = variant.endsWith("-missing");
        const inventory = unavailable
          ? {
              ...observed,
              segments: [
                ...observed.segments,
                {
                  id: "unavailable-segment",
                  sessionId: a.sessionId,
                  evidenceId: "unavailable-inspection",
                  state: "unavailable" as const,
                },
              ],
            }
          : observed;
        const accepted = variant === "correction-unknown";
        if (accepted)
          expect(
            seed.write((tx) =>
              bump(tx, currentRun(tx, a.runId)!, {
                phase: "accepted",
                spentUsd: "2.00",
              }),
            ),
          ).toBe("recorded");
        const beforeBilling = reopened.readRun(a.runId)!;
        const projectionKey = [a.runId, a.planRef, a.attemptId, a.id, id];
        const exactCorrection = variant === "correction-duplicate";
        if (exactCorrection) {
          expect(
            seed.write((tx) =>
              tx.insert("usage-segment", projectionKey, { invalid: true }),
            ),
          ).toBe("recorded");
          expect(restarted.roles.recordUsage(inventory)).toBe("conflict");
          expect(reopened.readRun(a.runId)).toEqual(beforeBilling);
          expect(
            seed.read((tx) => tx.get("usage-inventory", [a.attemptId])),
          ).toBeNull();
          expect(
            seed.read((tx) =>
              tx.get("usage-observation", [
                inventory.observations[0]!.receiptId,
              ]),
            ),
          ).toBeNull();
          expect(
            seed.write((tx) => tx.delete("usage-segment", projectionKey)),
          ).toBe("recorded");
        }
        expect(
          restarted.roles.recordUsage({
            ...inventory,
            segments: [
              { ...inventory.segments[0]!, sessionId: "foreign-session" },
            ],
          }),
        ).toBe("conflict");
        expect(
          restarted.roles.recordUsage({
            ...inventory,
            observations: [
              {
                ...inventory.observations[0]!,
                identity: {
                  ...inventory.observations[0]!.identity,
                  assignmentId: "foreign-assignment",
                },
              },
            ],
          }),
        ).toBe("conflict");
        expect(restarted.roles.recordUsage(inventory)).toBe("recorded");
        const chargedVersion = now();
        if (exactCorrection)
          expect(
            seed.write((tx) => tx.delete("usage-segment", projectionKey)),
          ).toBe("recorded");
        expect(restarted.roles.recordUsage(inventory)).toBe("recorded");
        expect(restarted.roles.recordUsage(usageAt("7.50"))).toBe("conflict");
        expect(now()).toBe(chargedVersion);
        if (accepted) expect(reopened.readRun(a.runId)).toEqual(beforeBilling);
        else
          expect(reopened.readRun(a.runId)).toMatchObject({
            phase: "planning",
            sessionsStarted: current.sessionsStarted,
            spentUsd: unavailable ? null : "1.25",
          });
        using reporting = openSqliteRunner(temp.home);
        const originalIdentity = inventory.observations[0]!.identity;
        expect(reporting.outbox.usage(a.runId)).toEqual([
          expect.objectContaining({
            identity: originalIdentity,
            chargeUsd: "1.25",
          }),
          ...(unavailable
            ? [{ state: "unavailable", segmentId: "unavailable-segment" }]
            : []),
        ]);
        if (unavailable)
          expect(
            seed.read((tx) =>
              tx.get("usage-segment", [
                ...projectionKey.slice(0, -1),
                "unavailable-segment",
              ]),
            ),
          ).toEqual({ state: "unavailable", segmentId: "unavailable-segment" });
        expect(
          seed.read((tx) => tx.get("usage-inventory", [a.attemptId])),
        ).toEqual(inventory);
        expect(
          seed.read((tx) =>
            tx.get("usage-observation", [inventory.observations[0]!.receiptId]),
          ),
        ).toEqual(inventory.observations[0]);
        for (const consumer of [
          "usage",
          "candidate",
          "review",
          "worktree",
        ] as const)
          expect(
            reporting.outbox
              .pending(consumer)
              .some(({ attemptId }) => attemptId === a.attemptId),
          ).toBe(false);
        expect(reporting.run(fence).roles.result(f.owner, a.attemptId)).toEqual(
          previousUncertainty,
        );
        expect(seed.read((tx) => tx.get("worktree", [a.worktree.id]))).toEqual(
          a.worktree,
        );
        expect(
          store.outbox
            .pending("candidate")
            .some(({ evidenceIds }) =>
              evidenceIds.includes(observation.observationId),
            ),
        ).toBe(false);
        return commandFor(id);
      }
      if (variant === "generic-stop-first" && recoverGeneric) {
        expect(all.roles.observe(observation, structured)).toBe("recorded");
      } else if (structured) {
        expect(
          all.roles.observe(observation, {
            ...structured,
            correctionId: "forged",
          }),
        ).toBe("conflict");
        if (!generalBlocked) {
          expect(all.roles.observe(observation)).toBe("recorded");
          expect(store.readRun(f.owner.runId)).toMatchObject({
            phase: "paused",
          });
          const pending = {
            assignment: a,
            reservationId,
            observationId: id,
            expectedVersion: now(),
            transitionId: `result-${id}`,
            eventId: `event-${id}`,
          };
          expect(all.roles.completionFacts(pending)).toBeNull();
          expect(
            seed.read((tx) => tx.get("event-id", [pending.eventId])),
          ).toBeNull();
          expect(
            seed.read((tx) =>
              tx.get("event-id", [`role-output-pending:${reservationId}`]),
            ),
          ).toBeTruthy();
          const absent = {
            id: `contrary-${id}`,
            reservationId,
            owner: f.owner,
            target: facts.reservation.target,
            status: "absent" as const,
          };
          expect(all.effects.observe(absent)).toBe("conflict");
          expect(
            await recordEffect(
              {
                kind: "recover",
                expectedVersion: now(),
                reservation: facts.reservation,
                observation: absent,
              },
              all.effects.facts(reservationId),
              all.effects.port,
            ),
          ).toMatchObject({ kind: "rejected" });
          using reopened = openSqliteRunner(temp.home);
          const recovered = reopened.run(fence);
          expect(
            recovered.roles.pendingStructuredOutput(reservationId),
          ).toMatchObject({ observation });
          expect(
            recovered.roles.observe(
              { ...observation, observationId: "unrelated" },
              structured,
            ),
          ).toBe("conflict");
          expect(recovered.roles.observe(observation)).toBe("recorded");
          expect(recovered.roles.observe(observation, structured)).toBe(
            "recorded",
          );
        } else
          expect(all.roles.observe(observation, structured)).toBe("recorded");
      } else {
        expect(all.roles.observe(observation)).toBe("recorded");
        expect(all.roles.pendingStructuredOutput(reservationId)).toBeNull();
      }
      const command = commandFor(id);
      if (recoverUncertain) {
        expect(
          all.roles.observe({
            ...observation,
            observationId: "contrary-role-stop",
            result: { kind: "failed", reason: "contrary stopped result" },
          }),
        ).toBe("conflict");
        expect(
          all.effects.observe({
            id: "contrary-effect-absent",
            reservationId,
            owner: f.owner,
            target: facts.reservation.target,
            status: "absent",
          }),
        ).toBe("conflict");
      }
      expect(
        await recordRoleCompletion(
          command,
          all.roles.completionFacts(command)!,
          all.roles.completionPort(),
        ),
      ).toMatchObject({ kind: "recorded" });
      expect(all.roles.pendingStructuredOutput(reservationId)).toBeNull();
      if (recoverUncertain) {
        expect(store.readRun(f.owner.runId)).toMatchObject({
          phase: unrelatedPause ? "paused" : "checked",
          sessionsStarted: 4,
        });
        expect(all.roles.result(f.owner, a.attemptId)).toMatchObject({
          evidence: { observation },
          reconciles: { evidence: { observation: uncertain } },
        });
        expect(
          all.roles.observe(
            { ...observation, observationId: "replacement" },
            structured,
          ),
        ).toBe("conflict");
        const recoveredVersion = now();
        expect(
          await recordRoleCompletion(
            command,
            all.roles.completionFacts(command)!,
            all.roles.completionPort(),
          ),
        ).toMatchObject({ kind: "duplicate" });
        const old = commandFor(uncertain.observationId);
        expect(
          await recordRoleCompletion(
            old,
            all.roles.completionFacts(old)!,
            all.roles.completionPort(),
          ),
        ).toMatchObject({ kind: "rejected" });
        expect(now()).toBe(recoveredVersion);
      }
      if (
        structured &&
        !generalBlocked &&
        !(recoverGeneric && variant === "generic-stop-first")
      )
        expect(
          seed.read((tx) =>
            tx.get("event-id", [`role-output-recovered:${reservationId}`]),
          ),
        ).toBeTruthy();
      if (provideCost)
        expect(all.roles.recordUsage(usageAt("0"))).toBe("recorded");
      return command;
    }
    expect(
      seed.write((tx) => {
        tx.insert("role-step", [subject.reviewAttemptId], reviewerStep);
        tx.insert("step", reviewerStep, previousStep);
        tx.insert("prior-attempt", [subject.reviewAttemptId], {
          runId: f.owner.runId,
          planRef: f.owner.planRef,
          role: "reviewer",
          scope: "card",
          cardId: origin.cardId,
          generation: 1,
          status: "completed",
          attemptId: subject.reviewAttemptId,
        });
        tx.insert("worktree", [correctedWorktree.id], correctedWorktree);
        tx.insert("worker-reservation", [correctedOrigin.attemptId], {
          runId: f.owner.runId,
          planRef: f.owner.planRef,
          cardId: origin.cardId,
          attemptId: correctedOrigin.attemptId,
          claimId: correctedOrigin.claimId,
          generation: correctedOrigin.generation,
          role: "implementer",
          scope: "card",
          step: "correction",
          path: correctedOrigin.path,
          head: corrected.head,
          status: "registered",
        });
      }),
    ).toBe("recorded");
    const responses = [
      {
        id: "f1",
        decision:
          resolution === "disputed"
            ? ("disputed" as const)
            : ("fixed" as const),
        evidence: "patch",
      },
    ];
    const stopped = await stoppedRole(
      {
        ...f.owner,
        id: "correction-assignment",
        attemptId: correctedOrigin.attemptId,
        generation: correctedOrigin.generation,
        role: "correction",
        scope: { kind: "card", cardId: origin.cardId },
        actor: correctedOrigin.worker,
        sessionId: "correction-session",
        profileId: active.profile.id,
        requested: active.profile.roles.implementer,
        worktree: correctedWorktree,
        files: ["src/**"],
        input: corrected.head,
        reviewId: null,
        toolPolicy: "restricted-v1",
      },
      "correction-exit",
      resolution === "failed" || resolution === "uncertain"
        ? { kind: resolution, reason: "Trusted process result" }
        : workCandidate,
      resolution === "failed" || resolution === "uncertain"
        ? undefined
        : {
            kind: "correction",
            correctionId: "finding-recheck",
            worker: correctedOrigin.worker,
            responses,
          },
      resolution !== "failed" && resolution !== "uncertain",
    );
    if (variant?.startsWith("correction-")) return;
    if (resolution === "failed" || resolution === "uncertain") {
      expect(
        all.roles.result(f.owner, correctedOrigin.attemptId),
      ).toMatchObject({ state: resolution });
      expect(ordinary.correctionOutcome("finding-recheck")).toBeNull();
      expect(all.effects.facts(stopped.reservationId)?.state).toBe(
        resolution === "uncertain" ? "uncertain" : "observed",
      );
      expect(store.outbox.pending("candidate")).toEqual([]);
      if (resolution === "uncertain")
        expect(store.readRun(f.owner.runId)?.phase).toBe("paused");
      return;
    }
    if (resolution === "disputed") {
      expect(store.readRun(f.owner.runId)).toMatchObject({
        phase: "paused",
        sessionsStarted: 3,
      });
      expect(ordinary.correctionOutcome("finding-recheck")).toMatchObject({
        outcome: { kind: "paused" },
        workerObservationId: "correction-exit",
      });
      expect(
        await reserveOrdinaryCheck(
          {
            ...f.request("prohibited-check"),
            expectedVersion: now(),
            subject: corrected,
          },
          f.digest,
          ordinary.port,
        ),
      ).toMatchObject({ kind: "rejected" });
      expect(ordinary.port.correctionRecheck("finding-recheck")).toBeNull();
      const stoppedVersion = now();
      expect(
        await recordRoleCompletion(
          stopped,
          all.roles.completionFacts(stopped)!,
          all.roles.completionPort(),
        ),
      ).toMatchObject({ kind: "duplicate" });
      expect(now()).toBe(stoppedVersion);
      return;
    }
    expect(
      ordinary.observeSubject(
        { ...view, subject: corrected, corrections: [origin.cardId] },
        now(),
        {
          owner: f.owner,
          origin: correctedOrigin,
          status: "stopped",
          sourceId: corrected.sourceId,
          head: corrected.head,
          tree: corrected.tree,
          ref: corrected.ref,
          observedVersion: now(),
        },
      ),
    ).toBe("recorded");
    async function checkCandidate(candidate: typeof corrected, id: string) {
      const fresh = await reserveOrdinaryCheck(
        {
          ...f.request(id),
          expectedVersion: now(),
          subject: candidate,
        },
        f.digest,
        ordinary.port,
      );
      expect(fresh.kind).toBe("reserved");
      if (fresh.kind !== "reserved") throw Error("No checker reservation");
      const authority = {
        owner: f.owner,
        reservationId: fresh.effect.id,
        executor: "checker",
        leaseId: "checker-lease",
        until: 10,
      };
      expect(all.effects.authorize(authority)).toBe("recorded");
      expect(
        await recordEffect(
          {
            kind: "start",
            expectedVersion: now(),
            reservation: fresh.effect,
            observation: null,
            authority,
            now: 1,
          },
          all.effects.facts(fresh.effect.id),
          all.effects.port,
        ),
      ).toMatchObject({ kind: "started" });
      const freshReceipt = machineReceipt.parse({
        ...prior.execution.receipt,
        id: `receipt-${id}`,
        attemptId: fresh.attempt.id,
        candidate: candidate.tree,
      });
      const execution = {
        id: `exit-${id}`,
        attemptId: fresh.attempt.id,
        subject: candidate,
        effectGeneration: now(),
        startedVersion: now(),
        observedVersion: now(),
        receipt: freshReceipt,
      };
      expect(ordinary.observeExecution(execution)).toBe("recorded");
      expect(
        await recordOrdinaryCheck(
          {
            owner: f.owner,
            expectedVersion: now(),
            attemptId: fresh.attempt.id,
            observationId: execution.id,
            eventId: `checked-${id}`,
          },
          ordinary.port,
        ),
      ).toMatchObject({ kind: "recorded", disposition: "passed" });
      return freshReceipt;
    }
    const freshReceipt = await checkCandidate(corrected, "fresh-check");
    expect(
      ordinary.port.step?.(
        f.owner.runId,
        f.owner.planRef,
        "reviewer",
        "card",
        origin.cardId,
      ),
    ).toMatchObject({
      status: "eligible",
      generation: 2,
      previousAttemptId: subject.reviewAttemptId,
    });
    const passed = {
      reviewId: "fresh-review",
      reviewer: "another-reviewer",
      ref: corrected.ref,
      tree: corrected.tree,
      findings: generalBlocked
        ? [
            finding({
              id: "f2",
              duplicateKey: "new issue",
              priority: "must-fix",
            }),
          ]
        : [],
    };
    const freshReviewFacts = {
      ...reviewFacts,
      reviewSubmissionBound: () => true,
      reviewAssignment: () => ({
        worker: correctedOrigin.worker,
        reviewer: passed.reviewer,
        ref: passed.ref,
        tree: passed.tree,
        scope: "card",
      }),
    };
    const updated = {
      ...subject,
      candidate: corrected.tree,
      worker: correctedOrigin.worker,
      workerAttemptId: correctedOrigin.attemptId,
      correctionAttemptId: correctedOrigin.attemptId,
      checkReceipts: [freshReceipt],
      reviewId: passed.reviewId,
      reviewAttemptId: "fresh-review-attempt",
    };
    expect(
      await reserveOrdinaryReview(
        {
          ...common,
          expectedVersion: now(),
          phase: "checked",
          links: view.links,
          scope: { kind: "card", cardId: origin.cardId },
          candidate: corrected.tree,
          candidateRef: corrected.ref,
          observedHead: corrected.head,
          observedRef: corrected.ref,
          observedTree: corrected.tree,
          checkBindings: [
            { recipeId: freshReceipt.recipeId, receiptId: freshReceipt.id },
          ],
          checkReceipts: [freshReceipt],
          attempts: { [freshReceipt.recipeId]: freshReceipt.attemptId },
          reviewer: passed.reviewer,
          worker: correctedOrigin.worker,
          workerAttemptId: correctedOrigin.attemptId,
          assignmentId: "fresh-assignment",
          attemptId: updated.reviewAttemptId,
          stepGeneration: 2,
          previousAttemptId: subject.reviewAttemptId,
          eventId: "fresh-review-reserved",
          workerExited: true,
          workerEffects: [],
          started: 3,
          spentUsd: "0",
          uncertain: false,
        },
        f.digest,
        ordinary.port,
      ),
    ).toMatchObject({ kind: "reserved" });
    const worktree = {
      ...f.owner,
      id: "review-view",
      claimId: "review-claim",
      generation: 2,
      attemptId: updated.reviewAttemptId,
      path: "/workers/review",
      ref: "refs/heads/codex/review",
      head: corrected.head,
      access: "read" as const,
    };
    expect(
      seed.write((tx) => tx.insert("worktree", [worktree.id], worktree)),
    ).toBe("recorded");
    const assignment = {
      ...f.owner,
      id: "fresh-assignment",
      attemptId: updated.reviewAttemptId,
      generation: 2,
      role: "reviewer" as const,
      scope: { kind: "card" as const, cardId: origin.cardId },
      actor: passed.reviewer,
      sessionId: "review-session",
      profileId: active.profile.id,
      requested: active.profile.roles.reviewer,
      worktree,
      files: [],
      input: corrected.tree,
      reviewId: passed.reviewId,
      reviewSubject: {
        workerAttemptId: correctedOrigin.attemptId,
        worker: correctedOrigin.worker,
        ref: corrected.ref,
        head: corrected.head,
        claimId: correctedOrigin.claimId,
        generation: correctedOrigin.generation,
      },
      toolPolicy: "restricted-v1" as const,
    };
    const findingReview = {
      reviewer: passed.reviewer,
      tree: corrected.tree,
      findings: [
        {
          id: "f1",
          decision:
            resolution === "reopened"
              ? ("reopened" as const)
              : ("resolved" as const),
          evidence: "verified",
        },
      ],
    };
    await stoppedRole(
      assignment,
      "fresh-review-exit",
      { kind: "review", submission: passed },
      { kind: "recheck", correctionId: "finding-recheck", ...findingReview },
      resolution === "reopened",
    );
    if (variant?.startsWith("recheck-")) return;
    const recordFreshReview = (expectedVersion = now()) =>
      recordOrdinaryReview(
        {
          ...common,
          expectedVersion,
          phase: "checked",
          attemptId: updated.reviewAttemptId,
          eventId: "review-accepted",
          kind: "review",
          submission: passed,
        },
        f.digest,
        freshReviewFacts,
        ordinary.port,
      );
    if (variant === "recover-unrelated-pause") {
      expect(await recordFreshReview()).toMatchObject({ kind: "rejected" });
      expect(
        ordinary.recordCorrectionRecheck({
          owner: f.owner,
          expectedVersion: now(),
          correctionAttemptId: correctedOrigin.attemptId,
          workerObservationId: "correction-exit",
          reviewerAttemptId: updated.reviewAttemptId,
          reviewerObservationId: "fresh-review-exit",
        }),
      ).toBe("conflict");
      expect(ordinary.correctionOutcome("finding-recheck")).toBeNull();
      return;
    }
    const generalKind = generalBlocked ? "blocked" : "passed";
    const beforeEither = now();
    if (order === "review-first") {
      expect(await recordFreshReview()).toMatchObject({ kind: generalKind });
      expect(store.readRun(f.owner.runId)?.phase).toBe("checked");
      expect(ordinary.port.codeReview(passed.reviewId)).toBeNull();
    }
    const recheck = {
      owner: f.owner,
      expectedVersion: now(),
      correctionAttemptId: correctedOrigin.attemptId,
      workerObservationId: "correction-exit",
      reviewerAttemptId: updated.reviewAttemptId,
      reviewerObservationId: "fresh-review-exit",
      responses,
      recheck: findingReview,
    };
    expect(
      ordinary.recordCorrectionRecheck({
        ...recheck,
        reviewerObservationId: "other",
      }),
    ).toBe("conflict");
    expect(
      ordinary.recordCorrectionRecheck({
        ...recheck,
        responses: [
          {
            id: "f1",
            decision: "fixed",
            evidence: "invented after the worker stopped",
          },
        ],
      }),
    ).toBe("conflict");
    const {
      responses: _workerOutput,
      recheck: _reviewerOutput,
      ...fromObservations
    } = recheck;
    if (order === "review-first")
      expect(
        ordinary.recordCorrectionRecheck({
          ...fromObservations,
          expectedVersion: beforeEither,
        }),
      ).toBe("conflict");
    expect(ordinary.recordCorrectionRecheck(fromObservations)).toBe("recorded");
    if (order === "recheck-first") {
      expect(await recordFreshReview(beforeEither)).toMatchObject({
        kind: "rejected",
      });
      expect(store.readRun(f.owner.runId)?.phase).toBe("checked");
      expect(ordinary.port.codeReview(passed.reviewId)).toBeNull();
      expect(await recordFreshReview()).toMatchObject({ kind: generalKind });
    }
    const storedReview = ordinary.reviewResult(updated.reviewAttemptId)!;
    expect(storedReview).toMatchObject({
      result: { kind: generalKind },
      eventId: "review-accepted",
    });
    const finishedVersion = now();
    expect(
      await ordinary.port.recordReview(
        storedReview,
        ordinary.port.ordinaryReview(updated.reviewAttemptId)!.expected,
      ),
    ).toEqual({ kind: "recorded" });
    expect(now()).toBe(finishedVersion);
    if (resolution === "reopened") {
      expect(ordinary.correctionOutcome("finding-recheck")).toMatchObject({
        outcome: { kind: "blocked" },
        reviewerObservationId: "fresh-review-exit",
      });
      const settledVersion = now();
      expect(ordinary.recordCorrectionRecheck(fromObservations)).toBe(
        "recorded",
      );
      expect(now()).toBe(settledVersion);
      expect(await recordFreshReview()).toMatchObject({ kind: "rejected" });
      expect(ordinary.port.correctionRecheck("finding-recheck")).toBeNull();
      expect(ordinary.port.codeReview(passed.reviewId)).toBeNull();
      if (limit === 1) {
        expect(store.readRun(f.owner.runId)).toMatchObject({
          phase: "paused",
          sessionsStarted: 4,
        });
      } else {
        expect(
          ordinary.port.schedule!(f.owner.runId, f.owner.planRef),
        ).toMatchObject({ phase: "fixing", corrections: [origin.cardId] });
      }
      const retry = await ordinary.requestCorrection({
        ...common,
        phase: "fixing",
        expectedVersion: now(),
        observedHead: f.subject.head,
        links: view.links,
        cardId: origin.cardId,
        candidate: generalBlocked ? corrected.tree : review.tree,
        review: generalBlocked
          ? (
              ordinary.port.currentCorrection!(
                f.owner.runId,
                f.owner.planRef,
                origin.cardId,
              ) as { evidence: unknown }
            )?.evidence
          : trigger!.evidence,
        failedCheck: null,
        failedAttemptId: null,
        recheckId: "reopened-recheck",
        completed: 1,
        started: 4,
        spentUsd: "0",
        workerEffects: [],
        attemptId: "second-correction",
        stepGeneration: 2,
        previousAttemptId: correctedOrigin.attemptId,
        eventId: "second-correction-reserved",
        uncertain: false,
      });
      expect(retry).toMatchObject({
        kind: limit === 1 ? "rejected" : "requested",
      });
      if (limit === 2) {
        expect(
          ordinary.port.correctionReservation!("second-correction"),
        ).toMatchObject({
          requiredFindingIds: generalBlocked ? ["f1", "f2"] : ["f1"],
          sourceReceiptId: generalBlocked ? passed.reviewId : review.reviewId,
          recheckId: "reopened-recheck",
        });
        if (generalBlocked) return;
        const secondOrigin = {
          ...correctedOrigin,
          attemptId: "second-correction",
          generation: 2,
          claimId: "second-claim",
          path: "/workers/second",
          worker: "second-worker",
        };
        const nextSubject = {
          ...corrected,
          origin: secondOrigin,
          tree: "d".repeat(40),
          sourceId: "second-candidate",
          generation: now(),
        };
        const workerView = {
          ...correctedWorktree,
          id: "second-view",
          claimId: secondOrigin.claimId,
          attemptId: secondOrigin.attemptId,
          generation: secondOrigin.generation,
          path: secondOrigin.path,
        };
        expect(
          seed.write((tx) => {
            tx.insert("worktree", [workerView.id], workerView);
            tx.insert("worker-reservation", [secondOrigin.attemptId], {
              runId: f.owner.runId,
              planRef: f.owner.planRef,
              cardId: origin.cardId,
              attemptId: secondOrigin.attemptId,
              claimId: secondOrigin.claimId,
              generation: secondOrigin.generation,
              role: "implementer",
              scope: "card",
              step: "correction",
              path: secondOrigin.path,
              head: nextSubject.head,
              status: "registered",
            });
          }),
        ).toBe("recorded");
        await stoppedRole(
          {
            ...f.owner,
            id: "second-assignment",
            attemptId: secondOrigin.attemptId,
            generation: secondOrigin.generation,
            role: "correction",
            scope: { kind: "card", cardId: origin.cardId },
            actor: secondOrigin.worker,
            sessionId: "second-session",
            profileId: active.profile.id,
            requested: active.profile.roles.implementer,
            worktree: workerView,
            files: ["src/**"],
            input: nextSubject.head,
            reviewId: null,
            toolPolicy: "restricted-v1",
          },
          "second-worker-exit",
          { ...workCandidate, tree: nextSubject.tree },
          {
            kind: "correction",
            correctionId: "reopened-recheck",
            worker: secondOrigin.worker,
            responses,
          },
          true,
        );
        expect(
          ordinary.observeSubject(
            { ...view, subject: nextSubject, corrections: [origin.cardId] },
            now(),
            {
              owner: f.owner,
              origin: secondOrigin,
              status: "stopped",
              sourceId: nextSubject.sourceId,
              head: nextSubject.head,
              tree: nextSubject.tree,
              ref: nextSubject.ref,
              observedVersion: now(),
            },
          ),
        ).toBe("recorded");
        const nextReceipt = await checkCandidate(nextSubject, "second-check");
        const nextReview = {
          ...passed,
          reviewId: "second-review",
          reviewer: "second-reviewer",
          tree: nextSubject.tree,
        };
        const reservation = {
          ...common,
          expectedVersion: now(),
          phase: "checked",
          links: view.links,
          scope: { kind: "card", cardId: origin.cardId },
          candidate: nextSubject.tree,
          candidateRef: nextSubject.ref,
          observedHead: nextSubject.head,
          observedRef: nextSubject.ref,
          observedTree: nextSubject.tree,
          checkBindings: [
            { recipeId: nextReceipt.recipeId, receiptId: nextReceipt.id },
          ],
          checkReceipts: [nextReceipt],
          attempts: { [nextReceipt.recipeId]: nextReceipt.attemptId },
          reviewer: nextReview.reviewer,
          worker: secondOrigin.worker,
          workerAttemptId: secondOrigin.attemptId,
          assignmentId: "second-review-assignment",
          attemptId: "second-review-attempt",
          stepGeneration: 3,
          previousAttemptId: updated.reviewAttemptId,
          eventId: "second-review-reserved",
          workerExited: true,
          workerEffects: [],
          started: 5,
          spentUsd: "0",
          uncertain: false,
        };
        expect(
          await reserveOrdinaryReview(
            { ...reservation, checkReceipts: [freshReceipt] },
            f.digest,
            ordinary.port,
          ),
        ).toMatchObject({ kind: "rejected" });
        expect(
          await reserveOrdinaryReview(reservation, f.digest, ordinary.port),
        ).toMatchObject({ kind: "reserved" });
        const reviewView = {
          ...worktree,
          id: "second-review-view",
          claimId: "second-review-claim",
          generation: 3,
          attemptId: reservation.attemptId,
          path: "/workers/second-review",
          ref: "refs/heads/codex/second-review",
        };
        expect(
          seed.write((tx) =>
            tx.insert("worktree", [reviewView.id], reviewView),
          ),
        ).toBe("recorded");
        await stoppedRole(
          {
            ...assignment,
            id: reservation.assignmentId,
            attemptId: reservation.attemptId,
            generation: 3,
            actor: nextReview.reviewer,
            sessionId: "second-review-session",
            worktree: reviewView,
            input: nextSubject.tree,
            reviewId: nextReview.reviewId,
            reviewSubject: {
              workerAttemptId: secondOrigin.attemptId,
              worker: secondOrigin.worker,
              ref: nextSubject.ref,
              head: nextSubject.head,
              claimId: secondOrigin.claimId,
              generation: secondOrigin.generation,
            },
          },
          "second-reviewer-exit",
          { kind: "review", submission: nextReview },
          {
            kind: "recheck",
            correctionId: "reopened-recheck",
            reviewer: nextReview.reviewer,
            tree: nextSubject.tree,
            findings: [
              { id: "f1", decision: "resolved", evidence: "fresh evidence" },
            ],
          },
        );
        expect(
          ordinary.recordCorrectionRecheck({
            owner: f.owner,
            expectedVersion: now(),
            correctionAttemptId: secondOrigin.attemptId,
            workerObservationId: "second-worker-exit",
            reviewerAttemptId: reservation.attemptId,
            reviewerObservationId: "second-reviewer-exit",
          }),
        ).toBe("recorded");
        expect(
          await recordOrdinaryReview(
            {
              ...common,
              expectedVersion: now(),
              phase: "checked",
              attemptId: reservation.attemptId,
              eventId: "second-review-passed",
              kind: "review",
              submission: nextReview,
            },
            f.digest,
            all.roles.reviewFacts("second-reviewer-exit")!,
            ordinary.port,
          ),
        ).toMatchObject({ kind: "passed" });
        expect(ordinary.correctionOutcome("finding-recheck")).toMatchObject({
          outcome: { kind: "blocked" },
        });
        expect(ordinary.correctionOutcome("reopened-recheck")).toMatchObject({
          outcome: { kind: "passed" },
        });
        expect(
          ordinary.port.schedule!(f.owner.runId, f.owner.planRef),
        ).toMatchObject({ phase: "reviewed", corrections: [] });
      }
      return;
    }
    expect(
      ordinary.port.schedule!(f.owner.runId, f.owner.planRef),
    ).toMatchObject({ phase: "reviewed", corrections: [] });
    expect(
      ordinary.port.currentCorrection!(
        f.owner.runId,
        f.owner.planRef,
        origin.cardId,
      ),
    ).toBeNull();
    expect(ordinary.port.correctionRecheck("finding-recheck")).toMatchObject({
      candidate: corrected.tree,
      requiredFindingIds: ["f1"],
    });
  },
);
