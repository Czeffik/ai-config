import { decideTargetPin } from "../../../src/domain/conflicts/sync.js";
import { expect, it } from "vitest";
import {
  decideOrdinaryCardCommit,
  decideOrdinaryReview,
  decideOrdinaryVerification,
  finishOrdinaryStage,
  recordOrdinaryReview,
  recordOrdinaryVerification,
  requestOrdinaryCorrection,
  reserveOrdinaryReview,
  type OrdinaryVerificationRecord,
  type OrdinaryVerificationPosition,
  type OrdinaryReviewReservation,
  type OrdinaryVerificationIntent,
  type OrdinaryFinishIntent,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import type { Subject } from "../../../src/domain/delivery/subject.js";
import type { ReviewResultIntent } from "../../../src/domain/delivery/review-result.js";
import type { AuthorizedCorrectionIntent } from "../../../src/domain/delivery/correction.js";
import { port as f7aFacts } from "../review/fixtures.js";
import {
  decideOrdinaryCheck,
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
  type OrdinaryCheckRecord,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  decideEffect,
  recordEffect,
} from "../../../src/domain/coordination/effects.js";
import { decideRoleLaunch } from "../../../src/domain/coordination/roles.js";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  checked,
  codeReviewLookup,
  readyStep,
  reviewed,
  scheduling,
} from "../delivery/fixtures.js";
import { fixture } from "./ordinary-check-fixtures.js";

it("feeds a failed ordinary card check into the existing bounded correction decision", async () => {
  // given: an independently failed checker attempt remains the current correction trigger
  const f = fixture("card");
  await reserveOrdinaryCheck(f.request("failed-check"), f.digest, f.port);
  await recordOrdinaryCheck(await f.observe("failed-check", false), f.port);
  const failed = f.records.get("failed-check")!;
  const receipt = failed.execution.receipt;
  const command = {
    state: f.run().state,
    digest: f.digest,
    planRef: f.owner.planRef,
    operator: f.operator,
    authority: f.authority,
    expectedVersion: f.run().version,
    phase: "fixing",
    observedHead: f.subject.head,
    links: f.run().links,
    cardId: "B",
    candidate: f.subject.tree,
    review: null,
    failedCheck: receipt,
    failedAttemptId: failed.attempt.id,
    recheckId: null,
    completed: 0,
    started: 6,
    spentUsd: "0",
    workerEffects: [],
    attemptId: "correction-B",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "correction-reserved",
    uncertain: false,
  };
  const corrections: AuthorizedCorrectionIntent[] = [];
  const store = {
    ...f.port,
    activeEffects: () => [],
    schedule: () => scheduling("fixing", ["B"]),
    step: readyStep(),
    correctionStarts: () => ({
      runId: "run",
      planRef: f.owner.planRef,
      cardId: "B",
      attempts: [],
    }),
    currentCorrection: () => ({
      runId: "run",
      cardId: "B",
      head: f.subject.head,
      evidence: receipt,
    }),
    checkAttempt: () => null,
    async reserveCorrection(
      intent: AuthorizedCorrectionIntent,
      expected: { record: OrdinaryCheckRecord },
    ) {
      if (
        !same(expected.record, failed) ||
        intent.state.runId !== f.owner.runId ||
        intent.expectedVersion !== f.run().version ||
        corrections.length
      )
        return { kind: "conflict" as const };
      corrections.push(intent);
      f.updateRun({ version: f.run().version + 1 });
      return { kind: "recorded" as const };
    },
  };

  // when: challenged with shape-only evidence or an old command
  expect(
    (
      await requestOrdinaryCorrection(
        {
          ...command,
          failedCheck: { ...receipt, id: "invented" },
        },
        f.digest,
        store,
      )
    ).kind,
  ).toBe("rejected");
  expect(corrections).toEqual([]);

  // then: only the current durable failure starts a bounded correction
  expect(
    await requestOrdinaryCorrection(command, f.digest, store),
  ).toMatchObject({
    kind: "requested",
    attemptId: "correction-B",
    evidenceIds: [receipt.id],
  });
  expect((await requestOrdinaryCorrection(command, f.digest, store)).kind).toBe(
    "rejected",
  );
  expect(corrections).toHaveLength(1);
  expect(corrections[0]!.trigger.evidence).toEqual(receipt);
});

it.each(["manual", "automatic"])(
  "%s retains historical verification and requires fresh review and readiness after an ordinary stage retry",
  async (route) => {
    // given: the exact ordinary stage and durable in-memory state, with no external effect ports
    const f = fixture("stage", true, route === "automatic");
    if (route === "automatic") f.updateRun({ target: f.targetObservation() });
    let subject: Subject | null = null;
    let position: OrdinaryVerificationPosition = {
      currentId: null,
      readyId: null,
    };
    const verifications = new Map<string, OrdinaryVerificationRecord>();
    const approvals = new Map<string, OrdinaryReviewReservation>();
    const reviewProofs = new Map<string, unknown>();
    const attestations = new Map<string, unknown>();
    const completed = new Map<string, unknown>();
    let committedReview: ReturnType<typeof stageReview> | null = null;
    const runVersion = () => f.run().version;
    function stageReview(label: string) {
      return {
        ...f.a.review,
        scope: "stage",
        id: `review-${label}`,
        attemptId: `review-attempt-${label}`,
        reviewedRef: f.subject.ref,
        reviewer: `reviewer-${label}`,
        candidate: f.subject.tree,
      };
    }
    const store = {
      ...f.port,
      activeEffects: () => [],
      schedule: () => scheduling(f.run().phase),
      currentSubject: () => subject,
      step: (...args: Parameters<ReturnType<typeof readyStep>>) =>
        readyStep(
          completed.size + 1,
          committedReview?.attemptId ?? null,
        )(...args),
      priorAttempt: (id: string) => completed.get(id),
      ordinaryReview: (id: string) => approvals.get(id) ?? null,
      assignment: (id: string) => {
        const row = approvals.get(id)?.intent;
        return (
          row && {
            subject,
            kind: "review-assignment",
            runId: f.owner.runId,
            planRef: f.owner.planRef,
            scope: "stage",
            cardId: null,
            candidate: row.candidate,
            ref: row.candidateRef,
            attemptId: row.attemptId,
            submissionId: subject?.reviewId,
            worker: row.worker,
            reviewer: row.reviewer,
          }
        );
      },
      codeReview: (id: string) => reviewProofs.get(id) ?? null,
      ordinaryVerification: (id: string) => verifications.get(id) ?? null,
      verificationPosition: () => position,
      acceptance: (id: string) => attestations.get(id) ?? null,
      async reserveReview(intent: OrdinaryReviewReservation) {
        if (
          !same(intent.expected.run, f.run()) ||
          !same(intent.expected.proof.gate, f.gate()) ||
          !same(intent.intent.subject, subject) ||
          approvals.has(intent.intent.attemptId)
        )
          return { kind: "conflict" as const };
        approvals.set(intent.intent.attemptId, intent);
        subject = {
          ...subject!,
          reviewAttemptId: intent.intent.attemptId,
          reviewId: intent.intent.attemptId.replace(
            "review-attempt-",
            "review-",
          ),
        };
        f.updateRun({ version: runVersion() + 1 });
        f.events.push(intent.intent.eventId);
        return { kind: "recorded" as const };
      },
      async recordReview(
        intent: ReviewResultIntent,
        expected: OrdinaryReviewReservation["expected"],
      ) {
        if (
          !same(expected.run, f.run()) ||
          !same(expected.proof.gate, f.gate()) ||
          !same(intent.subject, subject) ||
          !committing ||
          intent.result.kind !== "passed"
        )
          return { kind: "conflict" as const };
        reviewProofs.set(
          committing.id,
          codeReviewLookup(
            committing,
            null,
            f.subject.head,
            subject!.checkReceipts,
          )(committing.id),
        );
        const { runId, planRef, role, scope, cardId, generation } =
          approvals.get(intent.attemptId)!.intent.step;
        completed.set(intent.attemptId, {
          runId,
          planRef,
          role,
          scope,
          cardId,
          generation,
          attemptId: intent.attemptId,
          status: "completed",
        });
        committedReview = committing;
        subject = { ...subject!, phase: "reviewed" };
        f.updateRun({ version: runVersion() + 1, phase: "reviewed" });
        f.events.push(intent.eventId);
        return { kind: "recorded" as const };
      },
      async recordVerification(intent: OrdinaryVerificationIntent) {
        if (
          !same(intent.expected.run, f.run()) ||
          !same(intent.expected.proof.gate, f.gate()) ||
          !same(intent.position, position) ||
          verifications.has(intent.record.verification.id)
        )
          return { kind: "conflict" as const };
        verifications.set(intent.record.verification.id, intent.record);
        position = intent.nextPosition;
        f.updateRun({ version: runVersion() + 1, phase: "verified" });
        f.events.push(intent.record.eventId);
        return { kind: "recorded" as const };
      },
      async finish(intent: OrdinaryFinishIntent) {
        if (
          !same(intent.expected.run, f.run()) ||
          !same(intent.expected.proof.gate, f.gate()) ||
          !same(intent.position, position)
        )
          return { kind: "conflict" as const };
        position = intent.nextPosition;
        f.updateRun({
          version: runVersion() + 1,
          phase: intent.intent.action === "ready" ? "ready" : "accepted",
        });
        f.events.push(intent.intent.eventId);
        return { kind: "recorded" as const };
      },
    };
    let committing: ReturnType<typeof stageReview> | null = null;
    const common = {
      state: f.run().state,
      digest: f.digest,
      planRef: f.owner.planRef,
      operator: f.operator,
      authority: f.authority,
      observedHead: f.subject.head,
      observedTree: f.subject.tree,
      observedRef: f.subject.ref,
      clean: true,
    };
    const { clean: _clean, ...reviewCommon } = common;
    const {
      observedHead: _head,
      observedRef: _ref,
      observedTree: _tree,
      ...roleCommon
    } = reviewCommon;
    function bind(check: OrdinaryCheckRecord, label: string) {
      const review = stageReview(label);
      const receipts = f
        .gate()!
        .current.map(
          ({ attemptId }) => f.records.get(attemptId)!.execution.receipt,
        );
      expect(receipts).toContainEqual(check.execution.receipt);
      return {
        review,
        request: {
          ...reviewCommon,
          links: f.run().links,
          scope: { kind: "stage" },
          candidate: f.subject.tree,
          candidateRef: f.subject.ref,
          checkBindings: receipts.map(({ recipeId, id }) => ({
            recipeId,
            receiptId: id,
          })),
          checkReceipts: receipts,
          attempts: Object.fromEntries(
            receipts.map(({ recipeId, attemptId }) => [recipeId, attemptId]),
          ),
          worker: review.worker,
          workerAttemptId: null,
          reviewer: review.reviewer,
          assignmentId: `assign-${label}`,
          attemptId: review.attemptId,
          stepGeneration: completed.size + 1,
          previousAttemptId: committedReview?.attemptId ?? null,
          eventId: `reserve-review-${label}`,
          workerExited: true,
          workerEffects: [],
          started: 6 + completed.size,
          spentUsd: "0",
          uncertain: false,
          expectedVersion: runVersion(),
          phase: "checked",
        },
      };
    }
    async function freshReview(check: OrdinaryCheckRecord, label: string) {
      const { request, review } = bind(check, label);
      subject = {
        ...checked(request),
        phase: "checked",
        checkReceipts: request.checkReceipts,
      };
      if (route === "automatic")
        expect(decideOrdinaryReview(request, f.digest, store).kind).toBe(
          "eligible",
        );
      expect((await reserveOrdinaryReview(request, f.digest, store)).kind).toBe(
        "reserved",
      );

      const approval = approvals.get(request.attemptId)!;
      const profile = f.run().state.history.at(-1)!.profile;
      const worktree = {
        ...f.owner,
        id: "review-view",
        path: "/review-view",
        ref: "review-view",
        claimId: "review-claim",
        head: f.subject.head,
        generation: request.stepGeneration,
        attemptId: request.attemptId,
        access: "read" as const,
      };
      const assignment = {
        ...f.owner,
        role: "reviewer" as const,
        id: request.assignmentId,
        attemptId: request.attemptId,
        generation: request.stepGeneration,
        scope: { kind: "stage" as const },
        actor: review.reviewer,
        sessionId: `session-${label}`,
        profileId: profile.id,
        worktree,
        files: [],
        requested: profile.roles.reviewer,
        toolPolicy: "restricted-v1" as const,
        input: request.candidate,
        reviewId: review.id,
        reviewSubject: {
          worker: review.worker,
          ref: f.subject.ref,
          head: f.subject.head,
          claimId: null,
          generation: null,
          workerAttemptId: null,
        },
      };
      const launch = {
        assignment,
        expectedVersion: runVersion(),
        reservationId: `launch-${label}`,
        observedHead: f.subject.head,
        environment: {
          assignmentId: assignment.id,
          worktree,
          settings: assignment.requested,
          input: assignment.input,
          mode: "isolated" as const,
          gitWrite: false,
          stateWrite: false,
          restricted: true,
        },
      };
      const ordinaryCheck = { run: f.run(), gate: f.gate() };
      const launchFacts = {
        assignment,
        registered: worktree,
        stateVersion: runVersion(),
        effectSlot: null,
        approvalProofId: approval.intent.approvalProofId,
        planReviewId: approval.intent.planReviewId,
        approval: { kind: "ordinary-review" as const, ...approval },
        ordinaryCheck,
      };
      expect(
        decideRoleLaunch(launch, {
          ...launchFacts,
          ordinaryCheck: {
            ...ordinaryCheck,
            gate: { ...f.gate()!, current: [] },
          },
        }).kind,
      ).toBe("rejected");
      const legacy = {
        ...launchFacts,
        approval: { kind: "review", intent: approval.intent },
      };
      expect(
        decideRoleLaunch(launch, legacy as unknown as typeof launchFacts).kind,
      ).toBe("rejected");
      const invalid = {
        ...approval,
        expected: {
          ...approval.expected,
          proof: {
            ...approval.expected.proof,
            records: approval.expected.proof.records.map((record) => ({
              ...record,
              execution: {
                ...record.execution,
                receipt: { ...record.execution.receipt, passed: false },
              },
            })),
          },
        },
      };
      expect(
        decideRoleLaunch(launch, {
          ...launchFacts,
          approval: { kind: "ordinary-review", ...invalid },
        }).kind,
      ).toBe("rejected");
      const activeSync = {
        id: "in-flight-sync",
        repository: f.owner.repository,
        ref: `refs/heads/${f.subject.ref}`,
        parent: f.subject.head,
        state: "executing" as const,
      };
      expect(
        decideRoleLaunch(launch, {
          ...launchFacts,
          ordinaryCheck: {
            ...ordinaryCheck,
            run: { ...ordinaryCheck.run, refEffect: activeSync },
          },
        }).kind,
      ).toBe("rejected");
      if (route === "automatic") {
        const moved = f.targetObservation();
        const target = {
          ...moved,
          branches: { ...moved.branches, mainTip: "f".repeat(40) },
          ancestors: null,
        };
        expect(
          decideRoleLaunch(launch, {
            ...launchFacts,
            ordinaryCheck: {
              ...ordinaryCheck,
              run: { ...ordinaryCheck.run, target },
            },
          }).kind,
        ).toBe("rejected");
      }
      const reserved = decideRoleLaunch(launch, launchFacts);
      expect(reserved.kind).toBe("eligible");
      if (reserved.kind !== "eligible") throw Error("role reservation");
      const reservedEffect = {
        version: runVersion() + 1,
        reservation: reserved.reservation,
        state: "reserved" as const,
        slot: { reservation: reserved.reservation, state: "reserved" as const },
        authority: {
          owner: f.owner,
          reservationId: reserved.reservation.id,
          executor: "executor",
          leaseId: "lease",
          until: 5,
        },
        ordinaryCheck: {
          ...ordinaryCheck,
          run: { ...ordinaryCheck.run, version: runVersion() + 1 },
        },
      };
      const start = {
        kind: "start" as const,
        expectedVersion: reservedEffect.version,
        reservation: reserved.reservation,
        authority: reservedEffect.authority,
        now: 1,
        observation: null,
      };
      expect(
        decideEffect(start, {
          ...reservedEffect,
          ordinaryCheck: {
            ...ordinaryCheck,
            gate: { ...f.gate()!, current: [] },
          },
        }).kind,
      ).toBe("rejected");
      expect(
        decideEffect(start, {
          ...reservedEffect,
          ordinaryCheck: {
            ...reservedEffect.ordinaryCheck,
            run: { ...reservedEffect.ordinaryCheck.run, refEffect: activeSync },
          },
        }).kind,
      ).toBe("rejected");
      expect(decideEffect(start, reservedEffect).kind).toBe("eligible");
      const { ordinaryChecks: _check, ...bare } = reserved.reservation.target;
      const bareReservation = { ...reserved.reservation, target: bare };
      expect(
        decideEffect(
          { ...start, reservation: bareReservation },
          {
            ...reservedEffect,
            reservation: bareReservation,
            slot: { ...reservedEffect.slot, reservation: bareReservation },
          },
        ).kind,
      ).toBe("rejected");
      committing = review;
      const submission = {
        reviewId: review.id,
        reviewer: review.reviewer,
        ref: review.reviewedRef,
        tree: review.candidate,
        findings: [],
      };
      expect(
        (
          await recordOrdinaryReview(
            {
              ...roleCommon,
              expectedVersion: runVersion(),
              phase: "checked",
              kind: "review",
              attemptId: request.attemptId,
              eventId: `record-review-${label}`,
              submission,
            },
            f.digest,
            f7aFacts({
              assignment: {
                worker: review.worker,
                reviewer: review.reviewer,
                ref: review.reviewedRef,
                tree: review.candidate,
                scope: "stage",
              },
            }),
            store,
          )
        ).kind,
      ).toBe("passed");
      const verify = {
        ...common,
        expectedVersion: runVersion(),
        phase: "reviewed",
        candidate: f.subject.tree,
        links: request.links,
        workerEffects: [],
        checkBindings: request.checkBindings,
        checkReceipts: request.checkReceipts,
        attempts: request.attempts,
        review,
        verificationId: `verified-${label}`,
        eventId: `verify-${label}`,
      };
      f.updateRun({ refEffect: { ...activeSync, state: "uncertain" } });
      expect(
        (await recordOrdinaryVerification(verify, f.digest, store)).kind,
      ).toBe("rejected");
      f.updateRun({ refEffect: null });
      if (route === "automatic")
        expect(decideOrdinaryVerification(verify, f.digest, store).kind).toBe(
          "eligible",
        );
      expect(
        (await recordOrdinaryVerification(verify, f.digest, store)).kind,
      ).toBe("verified");
      return verify;
    }
    function finish(
      id: string,
      action: "ready" | "accept" = "ready",
      acceptance: unknown = null,
    ) {
      return {
        ...common,
        expectedVersion: runVersion(),
        phase: action === "ready" ? "verified" : "ready",
        action,
        verification: verifications.get(id)?.verification,
        acceptance,
        eventId: `${action}-${id}`,
      };
    }

    // when: A fails before B and one owner-authorized retry clears the pause
    expect(
      (
        await reserveOrdinaryCheck(
          f.request("initial-failure"),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("reserved");
    expect(
      await recordOrdinaryCheck(
        await f.observe("initial-failure", false),
        store,
      ),
    ).toMatchObject({ disposition: "paused" });
    const first = f.request("initial-pass");
    const firstDecision = {
      id: "first-retry",
      actor: f.operator,
      proofId: "first-retry-proof",
      subject: f.subject,
      failureReceiptId: "receipt-initial-failure",
      attemptId: first.attemptId,
      expectedVersion: first.expectedVersion,
    };
    f.setRetry(firstDecision);
    expect(
      (
        await reserveOrdinaryCheck(
          { ...first, retry: firstDecision },
          f.digest,
          store,
        )
      ).kind,
    ).toBe("reserved");
    expect(
      await recordOrdinaryCheck(await f.observe("initial-pass", true), store),
    ).toMatchObject({ disposition: "incomplete" });
    expect(f.run().phase).toBe("checking");
    expect(
      (
        await reserveOrdinaryCheck(
          f.request("second-recipe", "stage-extra"),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("reserved");
    expect(
      await recordOrdinaryCheck(await f.observe("second-recipe", true), store),
    ).toMatchObject({ disposition: "passed" });

    // then: fresh independent review permits the first verification and handoff
    const original = await freshReview(
      f.records.get("initial-pass")!,
      "original",
    );
    expect(
      (
        await finishOrdinaryStage(
          finish(original.verificationId),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("ready");
    const old = verifications.get(original.verificationId)!;
    const attestation = {
      kind: "acceptance",
      version: 1,
      id: "owner-acceptance",
      planRef: f.owner.planRef,
      operator: f.operator,
      head: f.subject.head,
      verificationReceiptId: original.verificationId,
    };
    attestations.set(attestation.id, attestation);
    for (const state of ["executing", "uncertain"] as const) {
      f.updateRun({
        refEffect: {
          id: "in-flight-sync",
          repository: f.owner.repository,
          ref: `refs/heads/${f.subject.ref}`,
          parent: f.subject.head,
          state,
        },
      });
      expect(
        (
          await finishOrdinaryStage(
            finish(original.verificationId, "accept", attestation),
            f.digest,
            store,
          )
        ).kind,
      ).toBe("rejected");
      expect(
        ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port),
      ).toBeNull();
    }
    f.updateRun({ refEffect: null });

    // then: pending work and a truthful failure at the same HEAD revoke current use
    expect(
      (await reserveOrdinaryCheck(f.request("failed-recheck"), f.digest, store))
        .kind,
    ).toBe("reserved");
    expect(
      (
        await finishOrdinaryStage(
          finish(original.verificationId, "accept", attestation),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("rejected");
    expect(
      await recordOrdinaryCheck(
        await f.observe("failed-recheck", false),
        store,
      ),
    ).toMatchObject({ disposition: "paused" });
    expect(
      (
        await finishOrdinaryStage(
          finish(original.verificationId),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("rejected");

    // when: the current owner authorizes exactly one retry, and it passes
    const request = f.request("passing-retry");
    const retry = {
      id: "retry-decision",
      actor: f.operator,
      proofId: "retry-proof",
      subject: f.subject,
      failureReceiptId: f.records.get("failed-recheck")!.execution.receipt.id,
      attemptId: request.attemptId,
      expectedVersion: request.expectedVersion,
    };
    f.setRetry(retry);
    expect(
      (await reserveOrdinaryCheck({ ...request, retry }, f.digest, store)).kind,
    ).toBe("reserved");
    expect(
      (await recordOrdinaryCheck(await f.observe("passing-retry", true), store))
        .kind,
    ).toBe("recorded");
    expect(
      (
        await recordOrdinaryVerification(
          {
            ...original,
            expectedVersion: runVersion(),
            verificationId: "stale",
          },
          f.digest,
          store,
        )
      ).kind,
    ).toBe("rejected");
    const replacement = await freshReview(
      f.records.get("passing-retry")!,
      "replacement",
    );

    // then: only fresh readiness can be used, while historical proofs remain stored
    expect(verifications.get(original.verificationId)).toEqual(old);
    expect(position).toEqual({
      currentId: replacement.verificationId,
      readyId: null,
    });
    expect(
      (
        await finishOrdinaryStage(
          finish(original.verificationId),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("rejected");
    expect(
      (
        await finishOrdinaryStage(
          finish(replacement.verificationId),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("ready");
    expect(
      (
        await finishOrdinaryStage(
          finish(original.verificationId, "accept", attestation),
          f.digest,
          store,
        )
      ).kind,
    ).toBe("rejected");
    if (route === "automatic") {
      // when: a newer main tip is separately authorized before a sync effect exists
      const previous = f.targetObservation();
      const branch = { ...previous.branches, mainTip: "f".repeat(40) };
      const pinId = "advanced-main";
      const advancement = {
        from: previous.branches.mainTip,
        to: branch.mainTip,
        ancestry: "forward" as const,
      };
      const authority = {
        owner: f.owner,
        operator: f.operator,
        leaseId: "lease",
        leaseUntil: 20,
        status: "active" as const,
      };
      const pin = decideTargetPin(
        {
          request: {
            plan: {
              state: f.run().state,
              digest: f.digest,
              planRef: f.owner.planRef,
              operator: f.operator,
            },
            branch,
            links: f.run().links,
            planTaskIntent: f.run().state.history[0]!.plan.goal,
            targetPinId: pinId,
          },
          id: pinId,
          expectedVersion: f.run().version,
          authority,
          advancement,
        },
        {
          ...branch,
          targetPin: null,
          preview: null,
          ancestors: null,
          stateVersion: f.run().version,
          conflictsStarted: 0,
          sessionsStarted: 1,
          spentUsd: "0",
          uncertain: false,
          authority,
          observedAdvancement: advancement,
          now: 1,
        },
        f.port,
      );
      if (pin.kind !== "eligible")
        throw Error("expected valid forward target pin");
      f.updateRun({
        version: f.run().version + 1,
        target: f.targetObservation(pin.pin, previous.branches.mainTip),
      });
      expect(f.run().refEffect).toBeNull();

      // then: a current owner attestation at the same HEAD cannot substitute for sync
      const currentAttestation = {
        ...attestation,
        id: "fresh-attestation",
        verificationReceiptId: replacement.verificationId,
      };
      attestations.set(currentAttestation.id, currentAttestation);
      expect(
        (
          await finishOrdinaryStage(
            finish(replacement.verificationId, "accept", currentAttestation),
            f.digest,
            store,
          )
        ).kind,
      ).toBe("rejected");
      expect(
        ordinaryCheckProof(f.owner, f.run().version, f.digest, store),
      ).toBeNull();
      expect(
        (
          await reserveOrdinaryCheck(
            f.request("blocked-by-target"),
            f.digest,
            store,
          )
        ).kind,
      ).toBe("rejected");
    }
    expect(approvals.size).toBe(2);
    expect(reviewProofs.size).toBe(2);
    expect(verifications.size).toBe(2);
    expect(f.events).toEqual([
      "reserved-initial-failure",
      "recorded-initial-failure",
      "reserved-initial-pass",
      "recorded-initial-pass",
      "reserved-second-recipe",
      "recorded-second-recipe",
      "reserve-review-original",
      "record-review-original",
      "verify-original",
      "ready-verified-original",
      "reserved-failed-recheck",
      "recorded-failed-recheck",
      "reserved-passing-retry",
      "recorded-passing-retry",
      "reserve-review-replacement",
      "record-review-replacement",
      "verify-replacement",
      "ready-verified-replacement",
    ]);
  },
);

it.each(["commit", "checker"] as const)(
  "a %s winner fences the competing checker reservation or Git start CAS",
  async (winner) => {
    // given: a stopped card with a current checker pass and an independent reviewer reservation
    const f = fixture("card");
    expect(
      (
        await reserveOrdinaryCheck(
          f.request("passing-card-check"),
          f.digest,
          f.port,
        )
      ).kind,
    ).toBe("reserved");
    expect(
      await recordOrdinaryCheck(
        await f.observe("passing-card-check", true),
        f.port,
      ),
    ).toMatchObject({ disposition: "passed" });
    const receipt = f.records.get("passing-card-check")!.execution.receipt;
    const review = { ...f.b.review, reviewedRef: f.subject.ref };
    const shared = {
      planRef: f.owner.planRef,
      state: f.run().state,
      digest: f.digest,
      operator: f.operator,
      authority: f.authority,
      observedHead: f.subject.head,
      workerEffects: [],
      links: f.run().links,
      checkReceipts: [receipt],
      attempts: { [receipt.recipeId]: receipt.attemptId },
    };
    const recipeBinding = [
      { recipeId: receipt.recipeId, receiptId: receipt.id },
    ];
    const reviewCommand = {
      ...shared,
      expectedVersion: f.run().version,
      phase: "checked",
      scope: { kind: "card", cardId: "B" },
      candidate: f.subject.tree,
      candidateRef: f.subject.ref,
      observedRef: f.subject.ref,
      observedTree: f.subject.tree,
      checkBindings: recipeBinding,
      worker: review.worker,
      workerAttemptId: "impl-B",
      reviewer: review.reviewer,
      assignmentId: "assigned-card-review",
      attemptId: review.attemptId,
      stepGeneration: 1,
      previousAttemptId: null,
      eventId: "reserve-card-review",
      workerExited: true,
      started: 1,
      spentUsd: "0",
      uncertain: false,
    };
    let subject = checked(reviewCommand) as Subject;
    let approval: OrdinaryReviewReservation | null = null;
    const store = {
      ...f.port,
      activeEffects: () => [],
      schedule: () => scheduling(f.run().phase, [], [], [], "B"),
      currentSubject: () => subject,
      step: readyStep(),
      codeReview: codeReviewLookup(review, "B", f.subject.head, [receipt]),
      ordinaryReview: (id: string) =>
        id === review.attemptId ? approval : null,
      async reserveReview(intent: OrdinaryReviewReservation) {
        if (
          !same(intent.expected.run, f.run()) ||
          !same(intent.expected.proof.gate, f.gate()) ||
          approval
        )
          return { kind: "conflict" as const };
        approval = intent;
        f.updateRun({ version: f.run().version + 1 });
        return { kind: "recorded" as const };
      },
    };
    expect(
      (await reserveOrdinaryReview(reviewCommand, f.digest, store)).kind,
    ).toBe("reserved");
    // The trusted review proof and reviewed subject model a completed review in this
    // commit test. The stage scenario covers the actual F3b review result transition.
    subject = reviewed(review, "B", f.subject.head, [receipt]) as Subject;
    f.updateRun({ version: f.run().version + 1, phase: "reviewed" });
    const commit = {
      ...shared,
      expectedVersion: f.run().version,
      phase: "reviewed",
      eventId: "prepare-card-commit",
      integrationId: f.b.id,
      review,
      correction: null,
      intent: {
        version: 1,
        runId: f.owner.runId,
        planRef: f.owner.planRef,
        cardId: "B",
        parent: f.subject.head,
        tree: f.subject.tree,
        commit: f.b.commit,
        checkReceipts: recipeBinding,
        reviewReceiptId: review.id,
      },
    };
    const worktree = {
      ...f.owner,
      id: "worker",
      claimId: f.claim!.claimId,
      generation: f.claim!.generation,
      attemptId: f.claim!.attemptId,
      ref: f.subject.ref,
      path: f.claim!.path,
      head: f.subject.head,
      access: "write" as const,
    };
    const gitCommonDirectory = "/fixture/repo/.git";
    const guard = {
      reservationId: "card-commit-effect",
      expectedVersion: f.run().version,
      taskRef: "refs/heads/task",
      taskHead: f.subject.head,
      resultTree: f.subject.tree,
      allowedPaths: ["src/**"],
      worktree,
      gitCommonDirectory,
      effectSlot: null,
      observation: {
        kind: "linked" as const,
        worktree,
        canonicalPath: worktree.path,
        gitCommonDirectory,
        worker: "stopped" as const,
        dirtyPaths: ["src/feature.ts"],
        unsafePaths: [],
      },
    };

    // when: requesting the exact guarded direct-child commit
    const decision = decideOrdinaryCardCommit(commit, guard, f.digest, store);
    expect(decision.kind).toBe("eligible");
    if (decision.kind !== "eligible") throw Error("ordinary commit");
    const { reservation } = decision;
    f.reserveEffect(reservation);
    const start = f.startCommand(reservation.id);
    const effect = f.effectFacts(reservation.id);
    const startDecision = decideEffect(start, effect);
    if (startDecision.kind !== "eligible")
      throw Error("expected valid Git effect");
    expect(reservation.target).not.toHaveProperty("jvmCommit");
    expect(startDecision.intent).not.toHaveProperty("jvmCommitStart");
    const check = f.request("new-card-check");
    const checkDecision = decideOrdinaryCheck(check, f.digest, f.port);
    if (checkDecision.kind !== "eligible")
      throw Error("expected valid checker candidate");
    const { ordinaryChecks: _omitted, ...bare } = reservation.target;
    const bareReservation = {
      ...reservation,
      target: bare,
    } as typeof reservation;
    expect(
      decideEffect(
        { ...start, reservation: bareReservation },
        {
          ...effect,
          reservation: bareReservation,
          slot: { ...effect.slot, reservation: bareReservation },
        },
      ).kind,
    ).toBe("rejected");

    expect(
      decideEffect(start, {
        ...effect,
        ordinaryCheck: { run: f.run(), gate: null },
      }).kind,
    ).toBe("rejected");
    expect(
      decideEffect(start, {
        ...effect,
        ordinaryCheck: {
          run: f.run(),
          gate: { ...f.gate()!, current: [] },
        },
      }).kind,
    ).toBe("rejected");

    // then: both transactions compare the same slot and check evidence before an effect can start
    if (winner === "commit") {
      expect((await recordEffect(start, effect, f.effectPort)).kind).toBe(
        "started",
      );
      expect(await f.port.reserve(checkDecision.intent)).toBe("conflict");
      expect(f.run().refEffect?.state).toBe("executing");
      expect(
        await recordEffect(
          f.startCommand(reservation.id),
          f.effectFacts(reservation.id),
          f.effectPort,
        ),
      ).toEqual({ kind: "paused", reason: "effect-uncertain" });

      expect(
        (
          await reserveOrdinaryCheck(
            f.request("blocked-by-commit"),
            f.digest,
            f.port,
          )
        ).kind,
      ).toBe("rejected");
      const unknown = {
        id: "unknown-ref-update",
        reservationId: reservation.id,
        owner: f.owner,
        target: reservation.target,
        status: "unknown" as const,
      };
      f.setEffectObservation(reservation.id, unknown);
      expect(
        await recordEffect(
          {
            kind: "recover",
            expectedVersion: f.run().version,
            reservation,
            observation: unknown,
          },
          f.effectFacts(reservation.id),
          f.effectPort,
        ),
      ).toMatchObject({ state: "uncertain", disposition: "pause" });
      expect(
        await recordEffect(
          f.startCommand(reservation.id),
          f.effectFacts(reservation.id),
          f.effectPort,
        ),
      ).toEqual({ kind: "paused", reason: "effect-uncertain" });

      expect(
        (
          await reserveOrdinaryCheck(
            f.request("blocked-by-unknown-commit"),
            f.digest,
            f.port,
          )
        ).kind,
      ).toBe("rejected");
      expect(f.events).toEqual([
        "reserved-passing-card-check",
        "recorded-passing-card-check",
      ]);
    } else {
      expect((await reserveOrdinaryCheck(check, f.digest, f.port)).kind).toBe(
        "reserved",
      );
      expect(await f.effectPort.apply(startDecision.intent)).toBe("conflict");
      expect(
        (
          await recordEffect(
            f.startCommand(reservation.id),
            f.effectFacts(reservation.id),
            f.effectPort,
          )
        ).kind,
      ).toBe("rejected");
      expect(f.run().refEffect?.state).toBe("reserved");
      expect(f.events).toEqual([
        "reserved-passing-card-check",
        "recorded-passing-card-check",
        "reserved-new-card-check",
      ]);
    }
  },
);
