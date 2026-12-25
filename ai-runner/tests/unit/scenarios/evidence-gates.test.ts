import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import {
  inspectGuardedCommit,
  decideWorktree,
} from "../../../src/domain/coordination/worktrees.js";
import {
  recordEffect,
  type EffectReservation,
} from "../../../src/domain/coordination/effects.js";
import {
  decideOrdinaryCheck,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
  type OrdinaryCheckPort,
  type OrdinaryRetryDecision,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  decideOrdinaryCardCommit,
  decideOrdinaryReview,
  decideOrdinaryVerification,
  finishOrdinaryStage,
  recordOrdinaryReview,
  recordOrdinaryVerification,
  reserveOrdinaryReview,
  type OrdinaryFinishIntent,
  type OrdinaryReviewReservation,
  type OrdinaryVerificationIntent,
  type OrdinaryVerificationPosition,
  type OrdinaryVerificationRecord,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { decideRoleLaunch } from "../../../src/domain/coordination/roles.js";
import { selectAction } from "../../../src/domain/delivery/action.js";
import type { CardCommitIntent } from "../../../src/domain/delivery/evidence.js";
import {
  recoverInterruptedCommit,
  type RecoveryIntent,
} from "../../../src/domain/delivery/recovery.js";
import type { ReviewResultIntent } from "../../../src/domain/delivery/review-result.js";
import {
  checked,
  codeReviewLookup,
  contributorLookup,
  integrationLookup,
  readyStep,
  reviewed,
  scheduling,
  workerRecord,
} from "../delivery/fixtures.js";

import { fixture } from "../coordination/ordinary-check-fixtures.js";

const routes = ["manual", "automatic"] as const;

it.each(routes)(
  "%s card operations refuse forged checks and preserve exact commit provenance",
  async (route) => {
    // given: B has an approved subject and a registered worker on the current chain
    const f = fixture("card");
    const planRef = f.owner.planRef;
    const head = f.subject.head;
    const links = f.run().links;
    const worker = { ...f.claim!, path: "/workers/worker-B" };
    const candidate = {
      ...f.b,
      review: {
        ...f.b.review,
        reviewedRef: "refs/heads/codex/candidate-B",
      },
    };
    const impl = worker.attemptId;
    f.setClaim(worker);
    const origin = { ...f.subject.origin!, path: worker.path };
    f.updateRun({
      subject: {
        ...f.subject,
        phase: "ordinary-card",
        origin,
        ref: candidate.review.reviewedRef,
      },
    });
    const checkPort = {
      ...f.port,
      workerCompletion: () => ({
        ...f.port.workerCompletion()!,
        ref: candidate.review.reviewedRef,
      }),
      workerExit: () => ({
        ...f.port.workerExit()!,
        origin,
        ref: candidate.review.reviewedRef,
      }),
    };
    const check = f.request("card-check");
    const reserve = (command: typeof check, port = checkPort) =>
      reserveOnRoute(route, command, f.digest, port);

    // when: the exact claim lacks confirmed exit or is foreign
    for (const status of ["running", "uncertain"] as const) {
      f.setStopped(status);
      expect(await reserve(check)).toMatchObject({
        kind: "rejected",
        reason: "ordinary-check-subject-unverified",
      });
    }
    f.setStopped("stopped");
    f.setClaim({ ...worker, planRef: "foreign-plan" });
    expect((await reserve(check)).kind).toBe("rejected");
    f.setClaim(worker);
    const foreign = { ...origin, attemptId: "foreign-attempt" };
    expect(
      (
        await reserve(check, {
          ...checkPort,
          workerExit: () => ({ ...checkPort.workerExit(), origin: foreign }),
        })
      ).kind,
    ).toBe("rejected");
    expect(f.attempts.size).toBe(0);
    expect(f.slots.size).toBe(0);
    expect(f.events).toEqual([]);

    // then: a stopped worker permits one exact reservation and independently recorded result
    const receipt = await checkOnRoute(route, f, checkPort, check);
    const checkBindings = [
      { recipeId: receipt.recipeId, receiptId: receipt.id },
    ];
    const attempts = { [receipt.recipeId]: receipt.attemptId };
    const input = {
      state: f.run().state,
      digest: f.digest,
      operator: f.operator,
      authority: f.authority,
    };
    const common = {
      state: input.state,
      digest: input.digest,
      planRef,
      operator: input.operator,
      authority: input.authority,
      expectedVersion: f.run().version,
      observedHead: head,
      links,
      workerEffects: [],
      checkReceipts: [receipt],
      attempts,
      eventId: "reserve-review",
    };
    const request = {
      ...common,
      phase: "checked",
      scope: { kind: "card", cardId: "B" },
      candidate: candidate.candidate,
      candidateRef: candidate.review.reviewedRef,
      observedRef: candidate.review.reviewedRef,
      observedTree: candidate.candidate,
      checkBindings,
      worker: candidate.review.worker,
      workerAttemptId: impl,
      reviewer: candidate.review.reviewer,
      assignmentId: "assignment-B",
      attemptId: candidate.review.attemptId,
      stepGeneration: 1,
      previousAttemptId: null,
      workerExited: true,
      started: 3,
      spentUsd: "0",
      uncertain: false,
    };
    const subject = checked(request);
    const facts = {
      ...checkPort,
      activeEffects: () => [],
      contributors: contributorLookup(planRef, ["A", "B", "C"]),
      step: readyStep(),
      schedule: () => scheduling("checked", [], [], [], "B"),
      currentSubject: () => subject,
      workerReservation: () => worker,
      workerCompletion: () => ({
        kind: "role-completion",
        ...workerIdentity(worker),
        ref: candidate.review.reviewedRef,
        candidate: candidate.candidate,
        worker: candidate.review.worker,
        outcome: "completed",
      }),
    };
    const reservations = new Map<string, OrdinaryReviewReservation>();
    const checkRecords = new Map([[receipt.id, receipt]]);
    const reviewPort = {
      ...facts,
      ordinaryReview: (id: string) => reservations.get(id) ?? null,
      async reserveReview(reservation: OrdinaryReviewReservation) {
        const { expected, intent } = reservation;
        if (
          reservations.has(intent.attemptId) ||
          !same(expected.run, f.run()) ||
          !same(expected.proof.gate, f.gate()) ||
          !intent.checkReceipts.every((record) =>
            isDeepStrictEqual(checkRecords.get(record.id), record),
          )
        )
          return { kind: "conflict" as const };
        reservations.set(intent.attemptId, reservation);
        f.events.push(intent.eventId);
        f.updateRun({ version: f.run().version + 1 });
        return { kind: "recorded" as const };
      },
    };
    // when: a printed pass, a skipped digest assertion, or another claim is supplied
    for (const [command, port] of [
      [
        { ...request, checkReceipts: [{ ...receipt, observedDigest: null }] },
        reviewPort,
      ],
      [
        {
          ...request,
          checkReceipts: [{ ...receipt, observedDigest: null, passed: false }],
        },
        reviewPort,
      ],
      [{ ...request, checkReceipts: [] }, reviewPort],
      [{ ...request, observedTree: head }, reviewPort],
      [{ ...request, workerExited: false }, reviewPort],
      [
        request,
        {
          ...reviewPort,
          workerReservation: () => ({ ...worker, claimId: "other-claim" }),
        },
      ],
      [request, { ...reviewPort, workerCompletion: () => null }],
    ] as const) {
      if (route === "automatic")
        expect(decideOrdinaryReview(command, f.digest, port).kind).toBe(
          "rejected",
        );
      expect((await reserveOrdinaryReview(command, f.digest, port)).kind).toBe(
        "rejected",
      );
    }
    expect(
      (
        await reserveOrdinaryReview(
          {
            ...request,
            authority: {
              actor: input.operator,
              proofId: "stale-owner-evidence",
            },
          },
          f.digest,
          reviewPort,
        )
      ).kind,
    ).toBe("rejected");
    expect(reservations.size).toBe(0);

    // then: only the authorized review can reserve, and preview leaves the ledger unchanged
    if (route === "automatic")
      expect(decideOrdinaryReview(request, f.digest, reviewPort).kind).toBe(
        "eligible",
      );
    expect(reservations.size).toBe(0);
    expect(
      (await reserveOrdinaryReview(request, f.digest, reviewPort)).kind,
    ).toBe("reserved");
    expect([...reservations.keys()]).toEqual([candidate.review.attemptId]);

    // and: the saved reservation can launch only a read-only reviewer on its exact claim
    const approval = reservations.get(candidate.review.attemptId)!;
    const { intent: reservation } = approval;
    const profile = input.state.history[0]!.profile;
    const owner = {
      runId: worker.runId,
      planRef,
      repository: input.state.repository,
    };
    const view = {
      ...owner,
      id: "review-view",
      path: "/workers/review-B",
      ref: "refs/heads/codex/review-B",
      claimId: "review-claim",
      attemptId: reservation.attemptId,
      generation: reservation.step.generation,
      head: candidate.candidate,
      access: "read" as const,
    };
    const reviewerAssignment = {
      ...owner,
      id: request.assignmentId,
      attemptId: reservation.attemptId,
      generation: view.generation,
      role: "reviewer" as const,
      scope: { kind: "card" as const, cardId: "B" },
      actor: request.reviewer,
      sessionId: "review-session",
      profileId: profile.id,
      requested: profile.roles.reviewer,
      worktree: view,
      files: [],
      input: candidate.candidate,
      reviewId: candidate.review.id,
      reviewSubject: {
        worker: candidate.review.worker,
        ref: candidate.review.reviewedRef,
        head,
        claimId: worker.claimId,
        generation: worker.generation,
        workerAttemptId: impl,
      },
      toolPolicy: "restricted-v1" as const,
    };
    const launch = {
      assignment: reviewerAssignment,
      expectedVersion: f.run().version,
      reservationId: "review-model",
      observedHead: head,
      environment: {
        assignmentId: reviewerAssignment.id,
        worktree: view,
        settings: reviewerAssignment.requested,
        input: reviewerAssignment.input,
        mode: "isolated" as const,
        gitWrite: false,
        stateWrite: false,
        restricted: true,
      },
    };
    const launchFacts = {
      assignment: reviewerAssignment,
      approval: { kind: "ordinary-review" as const, ...approval },
      ordinaryCheck: { run: f.run(), gate: f.gate() },
      registered: view,
      stateVersion: launch.expectedVersion,
      effectSlot: null,
      approvalProofId: reservation.approvalProofId,
      planReviewId: reservation.planReviewId,
    };
    const role = decideRoleLaunch(launch, launchFacts);
    expect(role).toMatchObject({
      kind: "eligible",
      reservation: {
        target: { kind: "model", assignment: reviewerAssignment },
      },
    });
    if (role.kind !== "eligible")
      throw Error("expected ordinary reviewer launch");
    const wrongClaim = {
      ...reviewerAssignment,
      reviewSubject: {
        ...reviewerAssignment.reviewSubject,
        claimId: "foreign-claim",
      },
    };
    expect(
      decideRoleLaunch(
        { ...launch, assignment: wrongClaim },
        {
          ...launchFacts,
          assignment: wrongClaim,
        },
      ).kind,
    ).toBe("rejected");
    const writable = { ...view, access: "write" as const };
    const writableReviewer = { ...reviewerAssignment, worktree: writable };
    expect(
      decideRoleLaunch(
        {
          ...launch,
          assignment: writableReviewer,
          environment: { ...launch.environment, worktree: writable },
        },
        { ...launchFacts, assignment: writableReviewer, registered: writable },
      ).kind,
    ).toBe("rejected");
    for (const change of [
      { gitWrite: true },
      { stateWrite: true },
      { restricted: false },
    ])
      expect(
        decideRoleLaunch(
          {
            ...launch,
            environment: { ...launch.environment, ...change },
          },
          launchFacts,
        ).kind,
      ).toBe("rejected");

    await startModelReview(f, role.reservation);

    // given: the reserved independent reviewer submits the exact checked tree
    const { reviewer, reviewedRef: ref, id: reviewId } = candidate.review;
    const submission = {
      reviewId,
      reviewer,
      ref,
      tree: candidate.candidate,
      findings: [],
    };
    const reviewingSubject = {
      ...subject,
      reviewAttemptId: candidate.review.attemptId,
      reviewId,
    };
    const assignment = {
      kind: "review-assignment",
      runId: "run",
      planRef,
      scope: "card",
      cardId: "B",
      candidate: candidate.candidate,
      ref,
      attemptId: candidate.review.attemptId,
      submissionId: reviewId,
      worker: candidate.review.worker,
      reviewer,
      subject: reviewingSubject,
    };
    const reviews = new Map<string, unknown>();
    const resultCommand = {
      state: input.state,
      digest: input.digest,
      planRef,
      operator: input.operator,
      authority: input.authority,
      expectedVersion: f.run().version,
      phase: "checked",
      attemptId: candidate.review.attemptId,
      eventId: "review-recorded",
      kind: "review",
      submission,
    };
    const resultPort = {
      ...reviewPort,
      currentSubject: () => reviewingSubject,
      contributors: facts.contributors,
      assignment: (id: string) => (reservations.has(id) ? assignment : null),
      async recordReview(
        intent: ReviewResultIntent,
        expected: OrdinaryReviewReservation["expected"],
      ) {
        if (
          !same(expected.run, f.run()) ||
          !same(expected.proof.gate, f.gate()) ||
          intent.result.kind !== "passed" ||
          reviews.has(reviewId)
        )
          return { kind: "conflict" as const };
        reviews.set(reviewId, {
          kind: "code-review",
          runId: intent.state.runId,
          cardId: intent.subject.cardId,
          head: intent.subject.head,
          review: candidate.review,
          workerAttemptId: impl,
          workerGeneration: worker.generation,
          checkReceipts: intent.subject.checkReceipts,
          outcome: intent.result.kind,
        });
        f.updateRun({ version: f.run().version + 1, phase: "reviewed" });
        f.events.push(intent.eventId);
        return { kind: "recorded" as const };
      },
    };
    const reviewFacts = {
      reviewSubmissionBound: (id: string, value: unknown) =>
        id === reviewId && isDeepStrictEqual(value, submission),
      reviewAssignment: () => ({
        worker: candidate.review.worker,
        reviewer,
        ref,
        tree: candidate.candidate,
        scope: "card" as const,
      }),
      reviewRecorded: (id: string) => reviews.has(id),
      correctionSubmissionBound: () => false,
      correctionAssignment: () => null,
      correctionRecorded: () => false,
      requirementChanged: () => false,
    };
    expect(
      (
        await recordOrdinaryReview(
          { ...resultCommand, attemptId: "foreign-review" },
          f.digest,
          reviewFacts,
          resultPort,
        )
      ).kind,
    ).toBe("rejected");
    expect(reviews.size).toBe(0);
    expect(
      (
        await recordOrdinaryReview(
          resultCommand,
          f.digest,
          reviewFacts,
          resultPort,
        )
      ).kind,
    ).toBe("passed");
    const commit = {
      ...common,
      expectedVersion: f.run().version,
      phase: "reviewed",
      eventId: "prepare-commit",
      integrationId: candidate.id,
      intent: {
        version: 1,
        runId: "run",
        planRef,
        cardId: "B",
        parent: head,
        tree: candidate.candidate,
        commit: candidate.commit,
        checkReceipts: checkBindings,
        reviewReceiptId: candidate.review.id,
      },
      review: candidate.review,
      correction: null,
    };
    let prepared: CardCommitIntent | undefined;
    const worktree = {
      runId: worker.runId,
      planRef,
      repository: input.state.repository,
      id: "worker-B-view",
      claimId: worker.claimId,
      generation: worker.generation,
      attemptId: worker.attemptId,
      path: worker.path,
      ref,
      head,
      access: "write" as const,
    };
    const gitCommonDirectory = "/fixture/repo/.git";
    const observation = {
      kind: "linked" as const,
      worktree,
      canonicalPath: worker.path,
      gitCommonDirectory,
      worker: "stopped" as const,
      dirtyPaths: ["src/feature.ts"],
      unsafePaths: [],
    };
    const guard = {
      reservationId: "commit-effect",
      expectedVersion: commit.expectedVersion,
      taskRef: "refs/heads/task",
      taskHead: head,
      resultTree: candidate.candidate,
      allowedPaths: ["src/**"],
      worktree,
      observation,
      gitCommonDirectory,
      effectSlot: null,
    };

    const commitPort = {
      ...reviewPort,
      schedule: () => scheduling("reviewed", [], [], [], "B"),
      currentSubject: () => reviewed(candidate.review, "B", head, [receipt]),
      codeReview: (id: string) => reviews.get(id),
    };
    // when: a legacy name-only review is supplied, or the tree changes after review
    for (const command of [
      { ...commit, review: { reviewer: candidate.review.reviewer } },
      { ...commit, intent: { ...commit.intent, tree: head } },
      { ...commit, checkReceipts: [{ ...receipt, candidate: head }] },
    ]) {
      expect(
        decideOrdinaryCardCommit(command, guard, f.digest, commitPort).kind,
      ).toBe("rejected");
    }
    expect(prepared).toBeUndefined();
    // and: the staged result must match the reviewed tree and exact stopped worktree
    for (const stale of [
      { ...guard, resultTree: head },
      { ...guard, observation: { ...observation, worker: "running" as const } },
      {
        ...guard,
        observation: { ...observation, dirtyPaths: ["outside.txt"] },
      },
    ]) {
      expect(inspectGuardedCommit(commit, stale, commitPort)).toMatchObject({
        kind: "rejected",
        reason: "git-scope-mismatch",
      });
      expect(
        decideOrdinaryCardCommit(commit, stale, f.digest, commitPort),
      ).toMatchObject({
        kind: "rejected",
        reason: "git-scope-mismatch",
      });
    }
    const inspection = inspectGuardedCommit(commit, guard, commitPort);
    expect(inspection).toMatchObject({
      kind: "eligible",
      update: {
        ref: "refs/heads/task",
        parents: [head],
        tree: candidate.candidate,
        commit: candidate.commit,
      },
    });
    expect(inspection).not.toHaveProperty("reservation");
    expect(
      decideOrdinaryCardCommit(commit, guard, f.digest, {
        ...commitPort,
        ordinaryCheckRecord: () => null,
      }),
    ).toMatchObject({
      kind: "rejected",
      reason: "ordinary-card-evidence-unverified",
    });
    const guarded = decideOrdinaryCardCommit(
      commit,
      guard,
      f.digest,
      commitPort,
    );
    if (guarded.kind !== "eligible") throw Error("expected ordinary commit");
    expect(guarded.reservation.target).toMatchObject({
      kind: "commit",
      update: inspection.kind === "eligible" ? inspection.update : null,
      ordinaryChecks: { gate: f.gate() },
    });

    const observed = {
      commit: candidate.commit,
      parents: [head],
      tree: candidate.candidate,
      clean: true,
    };
    const recovery = () => ({
      state: input.state,
      digest: input.digest,
      planRef,
      operator: input.operator,
      authority: input.authority,
      expectedVersion: f.run().version,
      links,
      intent: commit.intent,
      observed,
      eventId: "recover",
    });
    const receipts = new Map<string, unknown>();
    const recoveryPort = {
      ...integrationLookup(f.c, f.a),
      pendingCommit: () =>
        f.slots.get(guarded.reservation.id)?.state === "observed"
          ? prepared?.proof
          : null,
      async apply(intent: RecoveryIntent) {
        if (
          !prepared ||
          receipts.has(candidate.id) ||
          intent.expectedVersion !== f.run().version ||
          !isDeepStrictEqual(prepared.proof, intent.proof)
        )
          return { kind: "conflict" as const };
        receipts.set(candidate.id, intent.proof.link);
        prepared = undefined;
        f.events.push(intent.eventId);
        return { kind: "recorded" as const };
      },
    };
    // then: even an exact direct Git child cannot create a receipt without durable intent
    expect(
      await recoverInterruptedCommit(recovery(), recoveryPort),
    ).toMatchObject({ kind: "paused", reason: "reconciliation-required" });
    expect(receipts.size).toBe(0);
    // when: the exact ordinary intent wins the reservation and one shared effect start
    expect(same(guarded.expected.run, f.run())).toBe(true);
    prepared = guarded.delivery;
    const { reservation: commitReservation } = guarded;
    f.reserveEffect(commitReservation);
    f.events.push(guarded.delivery.eventId);
    expect(
      (await recoverInterruptedCommit(recovery(), recoveryPort)).kind,
    ).toBe("paused");
    await startEffect(f, commitReservation.id);
    expect(
      (
        await recordEffect(
          f.startCommand(commitReservation.id),
          f.effectFacts(commitReservation.id),
          f.effectPort,
        )
      ).kind,
    ).toBe("paused");
    const refObservation = {
      id: "observed-commit",
      reservationId: commitReservation.id,
      owner,
      target: commitReservation.target,
      status: "observed" as const,
      result: {
        kind: "ref-updated" as const,
        update: guarded.update,
        clean: true,
      },
    };
    f.setEffectObservation(commitReservation.id, refObservation);
    expect(
      await recordEffect(
        {
          kind: "recover",
          expectedVersion: f.run().version,
          reservation: commitReservation,
          observation: refObservation,
        },
        f.effectFacts(commitReservation.id),
        f.effectPort,
      ),
    ).toMatchObject({ kind: "reconciled", state: "observed" });
    // and: dirty Git state, a different object, or a changed tree preserves the prepared intent
    for (const change of [{ clean: false }, { commit: head }, { tree: head }])
      expect(
        (
          await recoverInterruptedCommit(
            { ...recovery(), observed: { ...observed, ...change } },
            recoveryPort,
          )
        ).kind,
      ).toBe("paused");
    expect(receipts.size).toBe(0);
    expect(
      (await recoverInterruptedCommit(recovery(), recoveryPort)).kind,
    ).toBe("recorded");
    expect(
      (await recoverInterruptedCommit(recovery(), recoveryPort)).kind,
    ).toBe("paused");
    expect([...receipts.keys()]).toEqual([candidate.id]);

    // and: a cleanup request must consume the exact receipt and a stopped, clean view
    const proof = {
      kind: "integrated" as const,
      id: candidate.id,
      worktree,
      candidate: candidate.candidate,
    };
    const holder = { worktree, gitCommonDirectory, state: "linked" as const };
    const removal = {
      kind: "cleanup" as const,
      owner,
      expectedVersion: f.run().version,
      reservationId: "remove-B",
      worktree,
      observed: { ...observation, dirtyPaths: [] },
      proof,
    };
    const cleanup = {
      version: f.run().version,
      root: "/workers",
      gitCommonDirectory,
      taskRef: guard.taskRef,
      worktrees: [worktree],
      custody: { path: holder, ref: holder },
      release: receipts.has(proof.id) ? proof : null,
      effectSlot: null,
      reserved: worktree,
    };
    expect(decideWorktree(removal, { ...cleanup, release: null }).kind).toBe(
      "preserved",
    );
    expect(
      decideWorktree({ ...removal, observed: observation }, cleanup).kind,
    ).toBe("preserved");
    expect(decideWorktree(removal, cleanup)).toMatchObject({
      kind: "eligible",
      reservation: { target: { kind: "remove-worktree", worktree } },
    });
    expect(f.events).toEqual([
      "reserved-card-check",
      "recorded-card-check",
      "reserve-review",
      "review-recorded",
      "prepare-commit",
      "recover",
    ]);
  },
);

function workerIdentity(worker: ReturnType<typeof workerRecord>) {
  const { runId, planRef, cardId, attemptId, claimId, generation } = worker;
  return { runId, planRef, cardId, attemptId, claimId, generation };
}

it.each(routes)(
  "%s handoff rejects superseded verification and acceptance at the same HEAD",
  async (route) => {
    // given: a clean ordinary stage with three recorded cards
    const f = fixture("stage");
    const {
      a,
      owner: { planRef },
    } = f;
    const { head, tree, ref } = f.subject;
    const ha = a.parent;
    const input = {
      state: f.run().state,
      digest: f.digest,
      operator: f.operator,
      authority: f.authority,
    };
    const profile = input.state.history[0]!.profile;
    expect(profile.sync.policy).toBe("none");
    const stage = profile.checks.find((recipe) => recipe.scope === "stage")!;
    const common = {
      state: input.state,
      digest: input.digest,
      operator: input.operator,
      authority: input.authority,
      planRef,
      observedHead: head,
      observedTree: tree,
      observedRef: ref,
    };
    const links = f.run().links;
    const preview = {
      runId: "run",
      planRef,
      reviewedPlanRef: planRef,
      approvedPlanRef: planRef,
      owner: input.operator,
      observedOwner: input.operator,
      expectedHead: head,
      observedHead: head,
      uncertain: false,
      cards: input.state.history[0]!.plan.cards.map((card) => ({
        id: card.id,
        dependsOn: card.dependsOn,
        definesContract: false,
        blocked: false,
        recorded: true,
      })),
    };
    const version = () => f.run().version;
    let subject:
      ReviewResultIntent["subject"] | ReturnType<typeof checked> | null = null;
    const authors = contributorLookup(planRef, ["A", "B", "C"]);
    const codeReviews = new Map<
      string,
      ReturnType<ReturnType<typeof codeReviewLookup>>
    >();
    const reviewAttempts = new Map<string, OrdinaryReviewReservation>();
    const completedAttempts = new Map<string, unknown>();
    const scheduled = {
      ...f.port,
      schedule: () => scheduling(f.run().phase),
      activeEffects: () => [],
      contributors: authors,
      currentSubject: () => subject,
      ordinaryReview: (id: string) => reviewAttempts.get(id) ?? null,
      codeReview: (id: string) => codeReviews.get(id),
    };

    async function recordFreshStageEvidence(
      label: string,
      previousAttemptId: string | null,
    ) {
      const id = label === "original" ? "initial-pass" : "passing-retry";
      const check = f.records.get(id)!.execution.receipt;
      const review = {
        ...a.review,
        scope: "stage",
        id: `review-${label}`,
        attemptId: `review-attempt-${label}`,
        reviewedRef: ref,
        reviewer: `stage-reviewer-${label}`,
        candidate: tree,
      };
      const checkBindings = [{ recipeId: stage.recipeId, receiptId: check.id }];
      const attempts = { [stage.recipeId]: check.attemptId };
      const request = {
        ...common,
        links,
        expectedVersion: version(),
        phase: "checked",
        candidate: tree,
        scope: { kind: "stage" },
        candidateRef: ref,
        checkBindings,
        attempts,
        checkReceipts: [check],
        worker: review.worker,
        workerAttemptId: null,
        reviewer: review.reviewer,
        assignmentId: `assignment-${label}`,
        attemptId: review.attemptId,
        stepGeneration: reviewAttempts.size + 1,
        previousAttemptId,
        eventId: `reserve-review-${label}`,
        workerExited: true,
        workerEffects: [],
        started: 6 + reviewAttempts.size,
        spentUsd: "0",
        uncertain: false,
      };
      subject = checked(request);
      const reservePort = {
        ...scheduled,
        step: readyStep(request.stepGeneration, previousAttemptId),
        priorAttempt: (id: string) => completedAttempts.get(id),
        async reserveReview(approval: OrdinaryReviewReservation) {
          const { expected, intent } = approval;
          if (
            !same(expected.run, f.run()) ||
            !same(expected.proof.gate, f.gate()) ||
            reviewAttempts.has(intent.attemptId) ||
            !same(intent.subject, subject)
          )
            return { kind: "conflict" as const };
          reviewAttempts.set(intent.attemptId, approval);
          f.updateRun({ version: version() + 1 });
          f.events.push(intent.eventId);
          return { kind: "recorded" as const };
        },
      };
      if (route === "automatic")
        expect(decideOrdinaryReview(request, f.digest, reservePort).kind).toBe(
          "eligible",
        );
      const result = await reserveOrdinaryReview(
        request,
        f.digest,
        reservePort,
      );
      expect(result).toMatchObject({ kind: "reserved" });
      const approval = reviewAttempts.get(review.attemptId)!;
      const { intent: reservation } = approval;
      subject = {
        ...reservation.subject,
        reviewAttemptId: review.attemptId,
        reviewId: review.id,
      };
      const assignment = {
        kind: "review-assignment",
        runId: reservation.state.runId,
        planRef: reservation.planRef,
        subject,
        scope: reservation.scope.kind,
        cardId: null,
        candidate: reservation.candidate,
        ref: reservation.candidateRef,
        attemptId: reservation.attemptId,
        submissionId: review.id,
        worker: reservation.worker,
        reviewer: reservation.reviewer,
      };
      const submission = {
        reviewId: assignment.submissionId,
        reviewer: assignment.reviewer,
        ref: assignment.ref,
        tree: assignment.candidate,
        findings: [],
      };
      const view = {
        ...f.owner,
        id: "stage-review-view",
        path: "/workers/stage-review",
        ref: "refs/heads/codex/stage-review",
        claimId: "stage-review-claim",
        head,
        generation: request.stepGeneration,
        attemptId: request.attemptId,
        access: "read" as const,
      };
      const reviewer = {
        ...f.owner,
        id: request.assignmentId,
        attemptId: request.attemptId,
        generation: request.stepGeneration,
        role: "reviewer" as const,
        scope: { kind: "stage" as const },
        actor: review.reviewer,
        sessionId: `session-${label}`,
        profileId: profile.id,
        worktree: view,
        files: [],
        requested: profile.roles.reviewer,
        toolPolicy: "restricted-v1" as const,
        input: tree,
        reviewId: review.id,
        reviewSubject: {
          worker: review.worker,
          ref,
          head,
          claimId: null,
          generation: null,
          workerAttemptId: null,
        },
      };
      const role = decideRoleLaunch(
        {
          assignment: reviewer,
          expectedVersion: version(),
          reservationId: `launch-${label}`,
          observedHead: head,
          environment: {
            assignmentId: reviewer.id,
            worktree: view,
            settings: reviewer.requested,
            input: tree,
            mode: "isolated",
            gitWrite: false,
            stateWrite: false,
            restricted: true,
          },
        },
        {
          assignment: reviewer,
          approval: { kind: "ordinary-review", ...approval },
          registered: view,
          stateVersion: version(),
          effectSlot: null,
          approvalProofId: reservation.approvalProofId,
          planReviewId: reservation.planReviewId,
          ordinaryCheck: { run: f.run(), gate: f.gate() },
        },
      );
      if (role.kind !== "eligible")
        throw Error("expected fresh stage reviewer");
      await startModelReview(f, role.reservation);

      const outcome = await recordOrdinaryReview(
        {
          state: input.state,
          digest: input.digest,
          planRef,
          operator: input.operator,
          authority: input.authority,
          expectedVersion: version(),
          phase: "checked",
          attemptId: assignment.attemptId,
          eventId: `reviewed-${label}`,
          kind: "review",
          submission,
        },
        f.digest,
        {
          reviewAssignment: (id) =>
            id === submission.reviewId
              ? {
                  worker: assignment.worker,
                  reviewer: assignment.reviewer,
                  ref: assignment.ref,
                  tree: assignment.candidate,
                  scope: assignment.scope,
                }
              : null,
          reviewSubmissionBound: (id, value) =>
            id === submission.reviewId && isDeepStrictEqual(value, submission),
          reviewRecorded: (id) => codeReviews.has(id),
          correctionSubmissionBound: () => false,
          correctionAssignment: () => null,
          correctionRecorded: () => false,
          requirementChanged: () => false,
        },
        {
          ...scheduled,
          assignment: (id) => (id === assignment.attemptId ? assignment : null),
          async recordReview(
            intent: ReviewResultIntent,
            expected: OrdinaryReviewReservation["expected"],
          ) {
            if (
              !same(expected.run, f.run()) ||
              !same(expected.proof.gate, f.gate()) ||
              !isDeepStrictEqual(intent.assignment, assignment) ||
              intent.result.kind !== "passed" ||
              codeReviews.has(review.id)
            )
              return { kind: "conflict" as const };
            codeReviews.set(
              review.id,
              codeReviewLookup(
                review,
                null,
                intent.subject.head,
                intent.subject.checkReceipts,
              )(review.id),
            );
            const { runId, planRef, role, scope, cardId, generation } =
              reservation.step;
            completedAttempts.set(intent.attemptId, {
              runId,
              planRef,
              role,
              scope,
              cardId,
              generation,
              attemptId: intent.attemptId,
              status: "completed",
            });
            subject = { ...intent.subject, phase: "reviewed" };
            f.updateRun({ version: version() + 1, phase: "reviewed" });
            f.events.push(intent.eventId);
            return { kind: "recorded" as const };
          },
        },
      );
      expect(outcome).toMatchObject({ kind: "passed" });
      return {
        ...common,
        expectedVersion: version(),
        phase: "reviewed",
        candidate: tree,
        links,
        clean: true,
        workerEffects: [],
        checkBindings,
        attempts,
        checkReceipts: [check],
        review,
        verificationId: `verified-${label}`,
        eventId: `verify-${label}`,
      };
    }

    function verification(id: string) {
      return { id, runId: "run", planRef, head, candidate: tree };
    }

    let position: OrdinaryVerificationPosition = {
      currentId: null,
      readyId: null,
    };
    const verifications = new Map<string, OrdinaryVerificationRecord>();
    const verifyPort = {
      ...scheduled,
      ordinaryVerification: (id: string) => verifications.get(id) ?? null,
      verificationPosition: () => position,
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
        f.updateRun({ version: version() + 1, phase: "verified" });
        f.events.push(intent.record.eventId);
        return { kind: "recorded" as const };
      },
    };
    const verify = async (
      command: unknown,
      outcome: "verified" | "rejected",
    ) => {
      if (route === "automatic")
        expect(
          decideOrdinaryVerification(command, f.digest, verifyPort).kind,
        ).toBe(outcome === "verified" ? "eligible" : "rejected");
      expect(
        (await recordOrdinaryVerification(command, f.digest, verifyPort)).kind,
      ).toBe(outcome);
    };
    function ownerAttestation(id: string, verificationId: string) {
      return {
        version: 1,
        kind: "acceptance",
        id,
        planRef,
        operator: input.operator,
        head,
        verificationReceiptId: verificationId,
      } as const;
    }
    const originalAttestation = ownerAttestation(
      "original-owner-attestation",
      "verified-original",
    );
    const replacementAttestation = ownerAttestation(
      "replacement-owner-attestation",
      "verified-replacement",
    );
    const attestations = new Map([
      [originalAttestation.id, originalAttestation],
      [replacementAttestation.id, replacementAttestation],
    ]);
    const finishPort = {
      ...verifyPort,
      acceptance: (id: string) => attestations.get(id),
      async finish(intent: OrdinaryFinishIntent) {
        if (
          !same(intent.expected.run, f.run()) ||
          !same(intent.expected.proof.gate, f.gate()) ||
          !same(intent.position, position)
        )
          return { kind: "conflict" as const };
        position = intent.nextPosition;
        f.updateRun({
          version: version() + 1,
          phase: intent.intent.action === "ready" ? "ready" : "accepted",
        });
        f.events.push(intent.intent.eventId);
        return { kind: "recorded" as const };
      },
    };
    const finishStage = (command: unknown) =>
      finishOrdinaryStage(command, f.digest, finishPort);
    function ready(id: string) {
      return {
        ...common,
        expectedVersion: version(),
        phase: "verified",
        action: "ready",
        clean: true,
        verification: verification(id),
        acceptance: null,
        eventId: `ready-${id}`,
      };
    }

    // when: the first exact stage execution passes and an independent reviewer checks it
    await passStageCheck(route, f, f.request("initial-pass"));
    const original = await recordFreshStageEvidence("original", null);

    // then: only verified evidence allows the first handoff
    expect((await finishStage(ready(original.verificationId))).kind).toBe(
      "rejected",
    );
    for (const command of [
      {
        ...original,
        checkReceipts: [
          {
            ...original.checkReceipts[0]!,
            observedDigest: null,
            passed: false,
          },
        ],
      },
      { ...original, clean: false },
      { ...original, observedTree: ha },
      { ...original, review: { ...original.review, id: "name-only-review" } },
      { ...original, checkReceipts: a.checkReceipts },
    ]) {
      await verify(command, "rejected");
    }
    expect(verifications.size).toBe(0);
    await verify(original, "verified");
    if (route === "automatic")
      expect(selectAction({ ...preview, phase: f.run().phase })).toEqual({
        kind: "ready",
      });
    const firstReady = ready(original.verificationId);
    for (const command of [
      { ...firstReady, observedHead: ha },
      { ...firstReady, observedTree: ha },
      { ...firstReady, clean: false },
      {
        ...firstReady,
        authority: { actor: input.operator, proofId: "stale-owner-evidence" },
      },
      { ...firstReady, verification: verification("legacy-verification") },
    ])
      expect((await finishStage(command)).kind).toBe("rejected");
    expect((await finishStage(firstReady)).kind).toBe("ready");
    expect(selectAction({ ...preview, phase: f.run().phase })).toEqual({
      kind: "wait",
      reason: "human-acceptance",
    });

    // when: a genuine mandatory stage recheck fails at the same HEAD
    const old = verifications.get(original.verificationId)!;
    const begin = await reserveOnRoute(
      route,
      f.request("failed-recheck"),
      f.digest,
      f.port,
    );
    expect(begin.kind).toBe("reserved");
    expect(
      (
        await finishStage({
          ...ready(original.verificationId),
          phase: "ready",
          action: "accept",
          acceptance: originalAttestation,
        })
      ).kind,
    ).toBe("rejected");
    await startEffect(f, "failed-recheck");
    const completion = await f.observe("failed-recheck", false, false);
    expect(await recordOrdinaryCheck(completion, f.port)).toMatchObject({
      kind: "recorded",
      disposition: "paused",
    });
    expect(f.run().phase).toBe("paused");
    expect(f.run().checkerEffect).toBeNull();
    const failure = f.records.get("failed-recheck")!;
    expect(failure.execution.receipt.passed).toBe(false);
    expect(f.gate()?.failures).toMatchObject([
      {
        attemptId: failure.attempt.id,
        receiptId: failure.execution.receipt.id,
      },
    ]);
    await verify({ ...original, expectedVersion: version() }, "rejected");
    expect((await finishStage(ready(original.verificationId))).kind).toBe(
      "rejected",
    );

    // then: only an exact owner decision can reserve one replacement attempt
    const request = f.request("passing-retry");
    const retry: OrdinaryRetryDecision = {
      id: "retry-decision",
      actor: f.operator,
      proofId: "retry-proof",
      subject: f.subject,
      failureReceiptId: failure.execution.receipt.id,
      attemptId: request.attemptId,
      expectedVersion: request.expectedVersion,
    };
    const authorized = { ...request, retry };
    for (const proposed of [request, authorized]) {
      expect(
        (await reserveOnRoute(route, proposed, f.digest, f.port)).kind,
      ).toBe("rejected");
    }
    f.setRetry(retry);
    for (const invalid of [
      { ...authorized, retry: { ...retry, failureReceiptId: "wrong-receipt" } },
      {
        ...authorized,
        retry: { ...retry, expectedVersion: request.expectedVersion - 1 },
      },
      {
        ...authorized,
        authority: { actor: f.operator, proofId: "stale-owner-evidence" },
      },
      { ...authorized, attemptId: "other-attempt" },
    ]) {
      expect(
        (await reserveOnRoute(route, invalid, f.digest, f.port)).kind,
      ).toBe("rejected");
    }
    expect([...f.attempts.keys()]).toEqual(["initial-pass", "failed-recheck"]);
    expect(
      (await reserveOnRoute(route, authorized, f.digest, f.port)).kind,
    ).toBe("reserved");
    expect(
      (await reserveOnRoute(route, authorized, f.digest, f.port)).kind,
    ).toBe("rejected");
    await startEffect(f, request.attemptId);
    expect(
      await recordOrdinaryCheck(
        await f.observe(request.attemptId, true, false),
        f.port,
      ),
    ).toMatchObject({ kind: "recorded", disposition: "passed" });
    expect(f.gate()?.failures).toEqual([]);
    expect(f.records.get(failure.attempt.id)).toEqual(failure);
    expect(
      (
        await reserveOnRoute(
          route,
          { ...f.request("replay-retry"), retry },
          f.digest,
          f.port,
        )
      ).kind,
    ).toBe("rejected");

    // when: a separate reviewer uses the passing retry to verify the identical HEAD
    const replacement = await recordFreshStageEvidence(
      "replacement",
      original.review.attemptId,
    );
    await verify(
      {
        ...original,
        expectedVersion: version(),
        verificationId: "old-review-new-name",
      },
      "rejected",
    );
    await verify(replacement, "verified");
    expect(position).toEqual({
      currentId: replacement.verificationId,
      readyId: null,
    });
    expect(verifications.get(original.verificationId)).toEqual(old);
    expect([...verifications.values()]).toMatchObject(
      [original, replacement].map((record) => ({
        verification: verification(record.verificationId),
        proof: {
          records: [{ attempt: { id: record.checkReceipts[0]!.attemptId } }],
        },
        review: { review: { attemptId: record.review.attemptId } },
      })),
    );
    expect([...f.records.keys()]).toEqual([
      "initial-pass",
      "failed-recheck",
      "passing-retry",
    ]);
    expect(completedAttempts.size).toBe(2);
    expect(codeReviews.size).toBe(2);

    // then: even with a current state version, the retained old verification can no longer make a handoff
    expect(await finishStage(ready(original.verificationId))).toEqual({
      kind: "rejected",
      reason: "state-conflict",
    });
    expect(
      (
        await finishStage({
          ...ready(replacement.verificationId),
          phase: "ready",
          action: "accept",
          acceptance: replacementAttestation,
        })
      ).kind,
    ).toBe("rejected");
    expect((await finishStage(ready(replacement.verificationId))).kind).toBe(
      "ready",
    );
    expect(position.readyId).toBe(replacement.verificationId);
    const accept = {
      ...ready(replacement.verificationId),
      phase: "ready",
      action: "accept",
      eventId: "accept",
    };
    expect(
      await finishStage({
        ...accept,
        verification: verification(original.verificationId),
        acceptance: originalAttestation,
      }),
    ).toEqual({ kind: "rejected", reason: "state-conflict" });
    for (const command of [
      { ...accept, acceptance: { ...replacementAttestation, id: "invented" } },
      { ...accept, acceptance: { ...replacementAttestation, head: ha } },
      {
        ...accept,
        acceptance: replacementAttestation,
        authority: { actor: "other", proofId: "other-proof" },
      },
    ])
      expect((await finishStage(command)).kind).toBe("rejected");
    expect(f.events).toEqual([
      "reserved-initial-pass",
      "recorded-initial-pass",
      "reserve-review-original",
      "reviewed-original",
      "verify-original",
      "ready-verified-original",
      "reserved-failed-recheck",
      "recorded-failed-recheck",
      "reserved-passing-retry",
      "recorded-passing-retry",
      "reserve-review-replacement",
      "reviewed-replacement",
      "verify-replacement",
      "ready-verified-replacement",
    ]);
    expect(
      (await finishStage({ ...accept, acceptance: replacementAttestation }))
        .kind,
    ).toBe("accepted");
    expect(f.events.at(-1)).toBe("accept");
    expect(f.run().phase).toBe("accepted");
  },
);

it.each(routes)(
  "%s keeps a reserved checker until its exact absence is observed",
  async (route) => {
    // given: an approved ordinary stage where interruption occurs after reservation
    const f = fixture("stage");
    const id = "unstarted-check";
    const command = f.request(id);
    const reserved = await reserveOnRoute(route, command, f.digest, f.port);
    if (reserved.kind !== "reserved")
      throw Error("expected checker reservation");
    const start = f.startCommand(id);
    const absent = {
      id: "checker-absent",
      status: "absent" as const,
      reservationId: id,
      owner: f.owner,
      target: reserved.effect.target,
      effectGeneration: reserved.attempt.reservedVersion,
    };
    const settle = {
      ...start,
      kind: "settle-unstarted" as const,
      observation: absent,
    };

    // when: there is no independent observation, or it refers to a different generation
    expect(
      (await recordEffect(settle, f.effectFacts(id), f.effectPort)).kind,
    ).toBe("rejected");
    const stale = { ...absent, effectGeneration: absent.effectGeneration - 1 };
    f.setEffectObservation(id, stale);
    expect(
      (
        await recordEffect(
          { ...settle, observation: stale },
          f.effectFacts(id),
          f.effectPort,
        )
      ).kind,
    ).toBe("rejected");
    expect(
      (
        await reserveOnRoute(
          route,
          f.request("premature-replacement"),
          f.digest,
          f.port,
        )
      ).kind,
    ).toBe("rejected");
    expect(f.slots.get(id)?.state).toBe("reserved");

    // then: matching absence closes that attempt without a receipt and a new ID can start
    f.setEffectObservation(id, absent);
    expect(
      await recordEffect(settle, f.effectFacts(id), f.effectPort),
    ).toMatchObject({
      kind: "reconciled",
      state: "verified-absent",
      disposition: "preserve",
    });
    expect(
      (await recordEffect(f.startCommand(id), f.effectFacts(id), f.effectPort))
        .kind,
    ).toBe("rejected");
    expect(f.records.size).toBe(0);
    expect(f.gate()?.pending).toEqual([]);
    expect(f.attempts.has(id)).toBe(true);
    expect(
      (await reserveOnRoute(route, f.request(id), f.digest, f.port)).kind,
    ).toBe("rejected");
    await passStageCheck(route, f, f.request("explicit-replacement"));
    expect([...f.records.keys()]).toEqual(["explicit-replacement"]);
    expect(f.events).toEqual([
      "reserved-unstarted-check",
      "reserved-explicit-replacement",
      "recorded-explicit-replacement",
    ]);
  },
);

type Route = (typeof routes)[number];
type Fixture = ReturnType<typeof fixture>;
type CheckCommand = Parameters<typeof reserveOrdinaryCheck>[0];

async function reserveOnRoute(
  route: Route,
  command: CheckCommand,
  digest: Fixture["digest"],
  port: OrdinaryCheckPort,
) {
  const preview =
    route === "automatic" ? decideOrdinaryCheck(command, digest, port) : null;
  const result = await reserveOrdinaryCheck(command, digest, port);
  if (preview)
    expect(preview.kind).toBe(
      result.kind === "reserved" ? "eligible" : "rejected",
    );
  return result;
}

async function startEffect(f: Fixture, id: string) {
  expect(
    await recordEffect(f.startCommand(id), f.effectFacts(id), f.effectPort),
  ).toMatchObject({ kind: "started", reservationId: id, state: "executing" });
}

async function startModelReview(f: Fixture, reservation: EffectReservation) {
  const target = reservation.target;
  if (target.kind !== "model") throw Error("expected reviewer effect");
  expect(f.slots.has(reservation.id)).toBe(false);
  expect(reservation.expectedVersion).toBe(f.run().version);
  f.slots.set(reservation.id, { reservation, state: "reserved" });
  f.updateRun({ version: f.run().version + 1 });
  await startEffect(f, reservation.id);

  const observation = {
    id: `observed-${reservation.id}`,
    reservationId: reservation.id,
    owner: f.owner,
    target,
    status: "observed" as const,
    result: {
      kind: "model-started" as const,
      assignment: target.assignment,
      sessionId: target.assignment.sessionId,
    },
  };
  f.setEffectObservation(reservation.id, observation);
  expect(
    await recordEffect(
      {
        kind: "recover",
        expectedVersion: f.run().version,
        reservation,
        observation,
      },
      f.effectFacts(reservation.id),
      f.effectPort,
    ),
  ).toMatchObject({ kind: "reconciled", state: "observed" });
}

async function passStageCheck(route: Route, f: Fixture, command: CheckCommand) {
  const reservation = await reserveOnRoute(route, command, f.digest, f.port);
  expect(reservation.kind).toBe("reserved");
  await startEffect(f, command.attemptId);
  expect(
    await recordOrdinaryCheck(
      await f.observe(command.attemptId, true, false),
      f.port,
    ),
  ).toMatchObject({ kind: "recorded", disposition: "passed" });
}

async function checkOnRoute(
  route: Route,
  f: Fixture,
  port: OrdinaryCheckPort,
  command: CheckCommand,
) {
  const id = command.attemptId;
  const reservation = await reserveOnRoute(route, command, f.digest, port);
  expect(reservation.kind).toBe("reserved");
  if (reservation.kind !== "reserved")
    throw Error("expected checker reservation");
  expect(reservation.effect).toEqual(f.slots.get(id)?.reservation);
  expect(reservation.effect.target).toEqual({
    kind: "ordinary-check",
    attempt: reservation.attempt,
  });
  expect(reservation.attempt.subject).toEqual(command.subject);
  expect((await reserveOnRoute(route, command, f.digest, port)).kind).toBe(
    "rejected",
  );

  // when: a pass appears before the shared dispatcher starts the checker
  const unstarted = await f.observe(id, true, false);
  expect(await recordOrdinaryCheck(unstarted, port)).toMatchObject({
    kind: "rejected",
    reason: "ordinary-check-start-unverified",
  });
  expect(f.records.size).toBe(0);
  await startEffect(f, reservation.effect.id);
  expect(
    (await recordEffect(f.startCommand(id), f.effectFacts(id), f.effectPort))
      .kind,
  ).toBe("paused");

  // and: interruption has no proof of absence and may not start a replacement checker
  const unknown = {
    id: "interrupted-check",
    reservationId: id,
    owner: f.owner,
    target: reservation.effect.target,
    status: "unknown" as const,
  };
  f.setEffectObservation(id, unknown);
  expect(
    await recordEffect(
      {
        kind: "recover",
        expectedVersion: f.run().version,
        reservation: reservation.effect,
        observation: unknown,
      },
      f.effectFacts(id),
      f.effectPort,
    ),
  ).toMatchObject({ state: "uncertain", disposition: "pause" });
  expect(
    (
      await reserveOnRoute(
        route,
        f.request("unapproved-replacement"),
        f.digest,
        port,
      )
    ).kind,
  ).toBe("rejected");

  // then: only a separately observed exact result settles that started effect
  const completion = await f.observe(id, true, false);
  const observed = f.execution();
  for (const receipt of [
    { ...observed.receipt, observedDigest: null },
    { ...observed.receipt, recipeId: "foreign-recipe" },
    { ...observed.receipt, attemptId: "foreign-attempt" },
    { ...observed.receipt, candidate: command.subject.head },
  ]) {
    f.changeExecution({ ...observed, receipt });
    expect((await recordOrdinaryCheck(completion, port)).kind).toBe("rejected");
  }
  expect(f.records.size).toBe(0);
  f.changeExecution(observed);
  expect(await recordOrdinaryCheck(completion, port)).toMatchObject({
    kind: "recorded",
    disposition: "passed",
    receiptId: observed.receipt.id,
  });
  expect(await recordOrdinaryCheck(completion, port)).toEqual({
    kind: "duplicate",
    receiptId: observed.receipt.id,
  });
  expect([...f.records.keys()]).toEqual([id]);
  expect(f.run().checkerEffect).toBeNull();
  expect(f.slots.get(id)?.state).toBe("observed");
  expect(f.events).toEqual([`reserved-${id}`, `recorded-${id}`]);
  return observed.receipt;
}
