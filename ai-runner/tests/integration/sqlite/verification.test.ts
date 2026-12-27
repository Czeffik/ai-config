import { worktreeCustodyKeys } from "../../../src/domain/coordination/identity.js";
import {
  recordSyncCheck,
  stageCheckKey,
} from "../../../src/domain/conflicts/checks.js";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import { recordRoleCompletion } from "../../../src/domain/coordination/roles.js";
import { machineReceipt } from "../../../src/domain/evidence.js";
import {
  decideSyncCheck,
  decideSyncReview,
  recordSyncHead,
  recordSyncReview,
  recordSyncedStageVerification,
  type SyncHeadReceipt,
} from "../../../src/domain/conflicts/sync.js";

import { expect, it } from "vitest";
import {
  decideOrdinaryVerification,
  finishOrdinaryStage,
  recordOrdinaryVerification,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import {
  ordinaryCheckKey,
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { holds } from "../../../src/infrastructure/sqlite/effects.js";
import { readCurrentSyncReview } from "../../../src/infrastructure/sqlite/sync.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { fixture } from "../../unit/coordination/ordinary-check-fixtures.js";
import { temporaryHome } from "./fixtures.js";

it("keeps prior ordinary verification and fences its ready position during replacement", async () => {
  // given: the domain fixture's checked and independently reviewed ordinary stage
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  using seed = openStorage(temp.home);
  const f = fixture("stage");
  const fixtureCommand = f.request("stage-attempt");
  expect(
    await reserveOrdinaryCheck(fixtureCommand, f.digest, f.port),
  ).toMatchObject({ kind: "reserved" });
  expect(
    await recordOrdinaryCheck(await f.observe("stage-attempt", true), f.port),
  ).toMatchObject({ kind: "recorded" });
  f.updateRun({ phase: "reviewed", version: f.run().version + 1 });
  const {
    state,
    version,
    phase,
    refEffect: _ref,
    checkerEffect: _checker,
    liveRole: _role,
    ...view
  } = f.run();
  const key = [f.owner.runId, f.owner.planRef];
  const active = state.history.at(-1)!;
  const checked = f.records.get("stage-attempt")!;
  const receipts = [checked.execution.receipt];
  const proof = ordinaryCheckProof(f.owner, version, f.digest, f.port)!;
  expect(proof).toBeTruthy();
  const contributors = f.port.contributors();
  expect(
    seed.write((tx) => {
      tx.insert("run", [f.owner.runId], {
        state,
        version,
        phase,
        sessionsStarted: 4,
        spentUsd: "0",
      });
      tx.insert("ordinary-subject", key, view);
      tx.insert("links", key, view.links);
      tx.insert("contributors", key, contributors);
      tx.insert("authority", [f.owner.runId, f.authority.proofId], f.authority);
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
      tx.insert("ordinary-check", [checked.attempt.id], checked);
      tx.insert("verification-position", key, {
        currentId: null,
        readyId: null,
      });
      for (const link of view.links)
        tx.insert("integration", [link.id], f.port.integration!(link.id));
    }),
  ).toBe("recorded");
  const fence = store.claimSupervisor(f.owner.runId, null)!;
  const port = store.run(fence).ordinary.port;
  const common = {
    state,
    digest: f.digest,
    planRef: f.owner.planRef,
    operator: f.operator,
    authority: f.authority,
    observedHead: f.subject.head,
    observedTree: f.subject.tree,
    observedRef: f.subject.ref,
    clean: true,
  };
  function review(label: string, version: number) {
    const code = {
      ...f.a.review,
      scope: "stage",
      id: `stage-review-${label}`,
      attemptId: `stage-review-attempt-${label}`,
      reviewedRef: f.subject.ref,
      reviewer: `reviewer-${label}`,
      candidate: f.subject.tree,
      findings: [],
    };
    const subject = {
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      phase: "reviewed",
      cardId: null,
      worker: code.worker,
      head: f.subject.head,
      candidate: code.candidate,
      ref: f.subject.ref,
      workerAttemptId: null,
      workerGeneration: null,
      correctionAttemptId: null,
      checkReceipts: receipts,
      reviewId: code.id,
      reviewAttemptId: code.attemptId,
    };
    expect(
      seed.write((tx) => {
        tx.put("run", [f.owner.runId], {
          ...store.readRun(f.owner.runId),
          version,
          phase: "reviewed",
        });
        tx.put("review-subject", key, subject);
        tx.insert("ordinary-review", [code.attemptId], {
          intent: { attemptId: code.attemptId },
          expected: proof,
        });
        tx.insert("code-review", [code.id], {
          kind: "code-review",
          runId: f.owner.runId,
          cardId: null,
          head: f.subject.head,
          workerAttemptId: null,
          workerGeneration: null,
          review: code,
          checkReceipts: receipts,
          outcome: "passed",
        });
      }),
    ).toBe("recorded");
    return {
      ...common,
      expectedVersion: version,
      phase: "reviewed",
      candidate: f.subject.tree,
      links: view.links,
      workerEffects: [],
      checkBindings: receipts.map((check) => ({
        recipeId: check.recipeId,
        receiptId: check.id,
      })),
      attempts: Object.fromEntries(
        receipts.map((check) => [check.recipeId, check.attemptId]),
      ),
      checkReceipts: receipts,
      review: code,
      verificationId: `verified-${label}`,
      eventId: `verified-event-${label}`,
    };
  }
  const first = review("old", version);
  expect(await recordOrdinaryVerification(first, f.digest, port)).toMatchObject(
    { kind: "verified" },
  );
  const original = port.ordinaryVerification(first.verificationId)!;
  expect(
    await finishOrdinaryStage(
      {
        ...common,
        expectedVersion: version + 1,
        phase: "verified",
        action: "ready",
        verification: original.verification,
        acceptance: null,
        eventId: "first-ready",
      },
      f.digest,
      port,
    ),
  ).toMatchObject({ kind: "ready" });
  // when: a newer proof replaces the ready receipt in one transaction
  const second = review("new", version + 3);
  const intent = decideOrdinaryVerification(second, f.digest, port);
  expect(intent.kind).toBe("eligible");
  if (intent.kind !== "eligible")
    throw Error("Missing replacement verification decision");
  expect(await port.recordVerification(intent.intent)).toEqual({
    kind: "recorded",
  });
  expect(await port.recordVerification(intent.intent)).toEqual({
    kind: "conflict",
  });
  using reopened = openSqliteRunner(temp.home);
  const reopenedPort = reopened.run(fence).ordinary.port;
  // then: the original evidence is retained and cannot authorize handoff again
  expect(reopenedPort.ordinaryVerification(first.verificationId)).toEqual(
    original,
  );
  expect(reopenedPort.verificationPosition(f.owner)).toEqual({
    currentId: second.verificationId,
    readyId: null,
  });
  expect(
    await finishOrdinaryStage(
      {
        ...common,
        expectedVersion: version + 4,
        phase: "verified",
        action: "ready",
        verification: original.verification,
        acceptance: null,
        eventId: "stale-ready",
      },
      f.digest,
      reopenedPort,
    ),
  ).toMatchObject({ kind: "rejected" });
});

it.each(["accepted", "retired"] as const)(
  "records synced verification and recovers a clean reviewer view when %s",
  async (lifecycle) => {
    // given: an ordinary ready receipt and an observed two-parent sync effect
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    using seed = openStorage(temp.home);
    const f = fixture("stage", false, true);
    const { state, version, links } = f.run();
    const active = state.history.at(-1)!;
    const key = [f.owner.runId, f.owner.planRef];
    const head = "1".repeat(40);
    const mainTip = "2".repeat(40);
    const binding = {
      repository: f.owner.repository,
      taskRef: `refs/heads/${f.subject.ref}`,
      taskHead: f.subject.head,
      mainRef: "refs/heads/main",
      mainTip,
      previewId: "preview",
      targetPinId: "pin",
    };
    const tree = f.subject.tree;
    const stageReview = {
      subject: {
        owner: f.owner,
        binding,
        tree,
        phase: "pre-sync",
        sourceId: "preview",
        generation: version - 2,
      },
      checks: [],
    };
    const reservation = {
      id: "sync-effect",
      expectedVersion: version - 2,
      owner: f.owner,
      target: {
        kind: "sync",
        binding,
        update: {
          ref: binding.taskRef,
          commit: head,
          tree,
          parents: [binding.taskHead, mainTip],
          mainTip,
        },
        stageReview,
      },
    };
    const recordedCardHead = links.at(-1)?.commit;
    expect(recordedCardHead).toBe(binding.taskHead);
    const ordinary = {
      verification: {
        id: "ordinary",
        runId: f.owner.runId,
        planRef: f.owner.planRef,
        head: f.subject.head,
        candidate: tree,
      },
      recordedVersion: version - 2,
    };
    expect(
      seed.write((tx) => {
        tx.insert("run", [f.owner.runId], {
          state,
          version,
          phase: "ready",
          sessionsStarted: 5,
          spentUsd: "0",
        });
        tx.insert("plan-approval", [f.owner.runId, active.approval!.proofId], {
          owner: f.owner,
          reviewId: active.review!.receiptId,
          authority: { actor: state.owner, proofId: active.approval!.proofId },
        });
        tx.insert("links", key, links);
        tx.insert("execution-head", key, recordedCardHead);
        for (const link of links)
          tx.insert("integration", [link.id], f.port.integration!(link.id));
        tx.insert("verification-position", key, {
          currentId: "ordinary",
          readyId: "ordinary",
        });
        tx.insert("verification-owner", ["ordinary"], f.owner);
        tx.insert("ordinary-verification", ["ordinary"], ordinary);
        tx.insert("effect", [reservation.id], {
          reservation,
          state: "observed",
        });
        tx.insert("sync-commit-intent", [reservation.id], {
          reservation,
          expected: {
            candidate: {
              ...binding,
              owner: f.owner,
              tree,
              base: active.head,
              previewVersion: version - 2,
              resolution: null,
            },
            checks: { bindings: [] },
            review: {
              id: "review",
              approval: {
                binding,
                stageReview,
                assignment: { attemptId: "review-attempt" },
              },
            },
          },
        });
      }),
    ).toBe("recorded");
    const fence = store.claimSupervisor(f.owner.runId, null)!;
    const s = store.run(fence);
    const observation = {
      ...binding,
      taskHead: head,
      commit: head,
      tree,
      parents: [binding.taskHead, mainTip],
      clean: true,
    };
    expect(s.sync.observeCommit(reservation.id, observation)).toBe("recorded");
    // when: recording the verified ref update through the domain recovery command
    expect(
      await recordSyncHead(
        {
          expectedVersion: version,
          reservationId: reservation.id,
          receiptId: "synced-head",
        },
        { version, sync: s.sync.stored(reservation.id), observed: observation },
        s.sync.head,
      ),
    ).toMatchObject({ kind: "recorded" });
    // then: a synced verification starts with a clear position and retains original proof by ID
    expect(seed.read((tx) => tx.get("execution-head", key))).toBe(head);
    const reopened = store.run(fence);
    expect(
      reopened.sync.verification.verificationPosition?.(
        ...([f.owner.runId, f.owner.planRef] as const),
      ),
    ).toEqual({ currentId: null, readyId: null });
    expect(reopened.ordinary.port.ordinaryVerification("ordinary")).toEqual(
      ordinary,
    );

    const now = () => store.readRun(f.owner.runId)!.version;
    const post = { ...binding, taskHead: head };
    const pin = {
      ...binding,
      id: binding.targetPinId,
      owner: f.owner,
      approvedMainTip: active.profile.target.mainTip,
      previousMainTip: active.profile.target.mainTip,
      planReviewId: active.review!.receiptId,
      approvalProofId: active.approval!.proofId,
    };
    expect(seed.write((tx) => tx.insert("target-pin", key, pin))).toBe(
      "recorded",
    );
    expect(s.sync.observeBinding(f.owner, now(), null, post)).toBe("recorded");
    const current = s.sync.stored(reservation.id)!;
    const candidate = { ...current.intent.expected.candidate, taskHead: head };
    const request = {
      plan: {
        state,
        operator: f.operator,
        digest: f.digest,
        planRef: f.owner.planRef,
      },
      branch: binding,
      links,
      targetPinId: pin.id,
      planTaskIntent: active.plan.goal,
    };
    const facts = () => ({
      ...post,
      targetPin: pin,
      uncertain: false,
      stateVersion: now(),
      conflictsStarted: 0,
      sessionsStarted: store.readRun(f.owner.runId)!.sessionsStarted,
      spentUsd: store.readRun(f.owner.runId)!.spentUsd,
      preview: null,
      ancestors: null,
      workerEffects: [],
      reviewSlot: null,
      syncHead: current,
      observedSync: observation,
      candidate,
      checks: null,
    });
    const recipe = active.profile.checks.find((r) => r.scope === "stage")!;
    const decision = decideSyncCheck(
      {
        request,
        purpose: "post-sync",
        expectedVersion: now(),
        attemptId: "post-check",
        recipeId: recipe.recipeId,
      },
      { ...facts(), checkSlot: null },
      s.sync.checkLookup,
    );
    expect(decision.kind).toBe("eligible");
    if (decision.kind !== "eligible")
      throw Error("No post-sync checker reservation");
    expect(s.sync.reserveCheck(decision)).toBe("recorded");

    // when: a start substitutes the previously approved main tip in the reserved subject
    const mismatchedStart = s.sync.startCheck(
      {
        ...decision.attempt,
        subject: {
          ...decision.attempt.subject,
          binding: { ...post, mainTip: active.profile.target.mainTip },
        },
      },
      now(),
    );

    // then: the start is rejected without installing a checker hold
    expect(mismatchedStart).toBe("conflict");
    expect(seed.read((tx) => holds(tx, f.owner).checker)).toBeNull();

    // when: the exact reserved attempt starts
    const exactStart = s.sync.startCheck(decision.attempt, now());

    // then: the matching start succeeds
    expect(exactStart).toBe("recorded");
    const generation = now();
    const movedMain = { ...post, mainTip: "8".repeat(40) };
    const advancement = {
      from: post.mainTip,
      to: movedMain.mainTip,
      ancestry: "forward" as const,
    };
    const pending = () =>
      s.sync.checkLookup.stageCheckGate(
        stageCheckKey(decision.attempt.subject),
      );
    const retire = (observed = movedMain) =>
      s.sync.retireUndispatchedCheck(decision.attempt, generation, now(), {
        observed,
        advancement,
      });

    // when: retirement is requested for a different task tip or under an unrelated epoch
    expect(retire({ ...movedMain, taskHead: "7".repeat(40) })).toBe("conflict");
    expect(
      s.sync.retireUndispatchedCheck(decision.attempt, generation, now(), {
        observed: movedMain,
        advancement: { ...advancement, ancestry: "rewritten" },
      }),
    ).toBe("conflict");
    const otherFence = store.claimSupervisor(f.owner.runId, fence)!;
    expect(otherFence).toBeTruthy();
    const unrelated = store.run(otherFence);
    expect(
      unrelated.sync.retireUndispatchedCheck(
        decision.attempt,
        generation,
        now(),
        { observed: movedMain, advancement },
      ),
    ).toBe("conflict");
    expect(retire()).toBe("conflict");
    expect(
      seed.write((tx) => {
        tx.expect("supervisor", [f.owner.runId], otherFence);
        tx.put("supervisor", [f.owner.runId], fence);
      }),
    ).toBe("recorded");
    const startedHolds = seed.read((tx) => holds(tx, f.owner));
    for (const checker of [
      { ...startedHolds.checker!, state: "uncertain" },
      { ...startedHolds.checker!, attemptId: "unrelated" },
      { ...startedHolds.checker!, generation: generation + 1 },
    ]) {
      const changed = { ...startedHolds, checker };
      expect(seed.write((tx) => tx.put("holds", key, changed))).toBe(
        "recorded",
      );
      expect(retire()).toBe("conflict");
      expect(seed.read((tx) => holds(tx, f.owner))).toEqual(changed);
    }
    expect(seed.write((tx) => tx.put("holds", key, startedHolds))).toBe(
      "recorded",
    );
    // given: an observation for the started attempt
    if (recipe.name !== "npm-test") throw new Error("Expected npm fixture");
    const receipt = machineReceipt.parse({
      version: 1,
      kind: "check",
      id: "post-check-receipt",
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      scope: "stage",
      recipeId: recipe.recipeId,
      attemptId: decision.attempt.id,
      candidate: tree,
      checkerDigest: active.profile.checker.digest,
      imageId: active.profile.checker.imageId,
      checkId: recipe.name,
      argv: recipe.argv,
      assertions: recipe.assertions,
      observedExitCode: 0,
      observedDigest: recipe.assertions[1].digest,
      passed: true,
    });
    const execution = {
      id: "post-check-observation",
      attemptId: decision.attempt.id,
      subject: decision.attempt.subject,
      startedVersion: now(),
      observedVersion: now(),
      receipt,
    };
    const measurement = () =>
      seed.read((tx) =>
        tx.get("checker-measurement", [...key, decision.attempt.id]),
      );

    // then: no measurement can be attached before dispatch is authorized
    expect(s.sync.observeCheck(execution, 24)).toBe("conflict");
    expect(measurement()).toBeNull();

    // when: the exact generation has been admitted to dispatch
    expect(
      s.sync.authorizeCheckDispatch(decision.attempt, generation, now()),
    ).toBe("recorded");
    expect(
      s.sync.authorizeCheckDispatch(decision.attempt, generation, now()),
    ).toBe("conflict");
    expect(retire()).toBe("conflict");

    // then: the original custody remains until the independent observation
    expect(seed.read((tx) => holds(tx, f.owner))).toEqual(startedHolds);
    expect(pending()?.pending).toEqual([decision.attempt]);
    expect(s.sync.observeCheck(execution, 24)).toBe("recorded");
    expect(measurement()).toEqual({ receiptId: receipt.id, durationMs: 24 });
    const settle = () =>
      recordSyncCheck(
        {
          attemptId: execution.attemptId,
          observationId: execution.id,
          expectedVersion: now(),
        },
        {
          version: now(),
          attempt: decision.attempt,
          execution,
          previous: null,
          stageCheckGate: s.sync.checkLookup.stageCheckGate(
            stageCheckKey(decision.attempt.subject),
          ),
        },
        s.sync.check,
      );
    const started = seed.read((tx) => holds(tx, f.owner));
    for (const checker of [
      { ...started.checker!, generation: execution.startedVersion + 1 },
      { ...started.checker!, state: "uncertain" },
    ]) {
      const wrongHold = { ...started, checker };
      expect(seed.write((tx) => tx.put("holds", key, wrongHold))).toBe(
        "recorded",
      );
      // when: the observation is settled against a mismatched or uncertain hold
      const rejected = await settle();

      // then: the hold is preserved and the check is not recorded
      expect(rejected).toMatchObject({ kind: "rejected" });
      expect(seed.read((tx) => holds(tx, f.owner))).toEqual(wrongHold);
      expect(s.sync.checkLookup.syncCheck(decision.attempt.id)).toBeNull();
    }
    expect(seed.write((tx) => tx.put("holds", key, started))).toBe("recorded");

    // when: the same observation is settled against the original executing hold
    const recorded = await settle();

    // then: the check is recorded and its hold is released
    expect(recorded).toMatchObject({ kind: "recorded" });
    expect(seed.read((tx) => holds(tx, f.owner))).toEqual({
      ...started,
      checker: null,
    });
    const check = s.sync.checkLookup.syncCheck(decision.attempt.id)!;
    const checks = {
      candidate,
      bindings: [{ recipeId: recipe.recipeId, receiptId: receipt.id }],
      receipts: [receipt],
      attempts: { [recipe.recipeId]: check.attempt.id },
    };
    const worktree = {
      ...f.owner,
      id: "post-review-view",
      claimId: "post-review-claim",
      generation: 1,
      attemptId: "post-review",
      path: "/workers/post-review",
      ref: "refs/heads/codex/post-review",
      head,
      access: "read" as const,
    };
    const assignment = {
      ...f.owner,
      id: "post-assignment",
      attemptId: worktree.attemptId,
      generation: 1,
      role: "reviewer" as const,
      scope: { kind: "stage" as const },
      actor: "post-reviewer",
      sessionId: "post-session",
      profileId: active.profile.id,
      requested: active.profile.roles.reviewer,
      worktree,
      files: [],
      input: tree,
      reviewId: "post-review-receipt",
      reviewSubject: {
        worker: f.operator,
        ref: post.taskRef,
        head,
        claimId: null,
        generation: null,
        workerAttemptId: null,
      },
      toolPolicy: "restricted-v1" as const,
    };
    const approvedReview = decideSyncReview(
      { request, purpose: "post-sync", expectedVersion: now(), assignment },
      { ...facts(), checks },
      s.sync.checkLookup,
    );
    expect(approvedReview.kind).toBe("eligible");
    if (approvedReview.kind !== "eligible")
      throw Error("No post-sync reviewer reservation");
    expect(s.sync.reserveReview(approvedReview)).toBe("recorded");
    // The effect index predates the task history index and also supports the first merge of an older run.
    expect(
      seed.write((tx) => tx.delete("sync-head-by-task", [...key, head])),
    ).toBe("recorded");
    for (const observed of [undefined, post])
      expect(
        seed.read((tx) =>
          readCurrentSyncReview(tx, f.owner, current.receipt, observed),
        ),
      ).toMatchObject({
        purpose: "post-sync",
        synced: current.receipt,
        reviewSlot: approvedReview.approval,
      });
    expect(
      seed.write((tx) => {
        tx.insert("worktree", [worktree.id], worktree);
        tx.insert("worktree-proposal", [worktree.attemptId], worktree);
        for (const key of worktreeCustodyKeys(worktree, "/fixture/repo/.git"))
          tx.insert("worktree-custody", key, {
            state: "linked",
            worktree,
            gitCommonDirectory: "/fixture/repo/.git",
          });
      }),
    ).toBe("recorded");
    expect(s.roles.bindAssignment(assignment)).toBe("recorded");
    expect(
      s.roles.reserveLaunch({
        assignment,
        expectedVersion: now(),
        reservationId: "post-launch",
        observedHead: head,
        environment: {
          assignmentId: assignment.id,
          settings: assignment.requested,
          worktree,
          input: assignment.input,
          mode: "isolated",
          gitWrite: false,
          stateWrite: false,
          restricted: true,
        },
      }),
    ).toBe("recorded");
    const effectAuthority = {
      owner: f.owner,
      reservationId: "post-launch",
      executor: "executor",
      leaseId: "post-lease",
      until: 10,
    };
    expect(s.effects.authorize(effectAuthority)).toBe("recorded");
    const effect = s.effects.facts("post-launch")!;
    expect(
      await recordEffect(
        {
          kind: "start",
          expectedVersion: now(),
          reservation: effect.reservation,
          observation: null,
          authority: effectAuthority,
          now: 1,
        },
        effect,
        s.effects.port,
      ),
    ).toMatchObject({ kind: "started" });
    const roleObservation = {
      assignment,
      reservationId: "post-launch",
      observationId: "post-review-observation",
      exit: "stopped" as const,
      observed: { model: null, effort: null },
      result: {
        kind: "review" as const,
        submission: {
          reviewId: assignment.reviewId,
          ref: post.taskRef,
          tree,
          reviewer: assignment.actor,
          findings: [],
        },
      },
    };
    expect(s.roles.observe(roleObservation)).toBe("recorded");
    const completion = {
      assignment,
      expectedVersion: now(),
      reservationId: roleObservation.reservationId,
      observationId: roleObservation.observationId,
      transitionId: "post-result",
      eventId: "post-completed",
    };
    expect(
      await recordRoleCompletion(
        completion,
        s.roles.completionFacts(completion)!,
        s.roles.completionPort(),
      ),
    ).toMatchObject({ kind: "recorded" });
    expect(
      await recordSyncReview(
        { expectedVersion: now(), reviewId: assignment.reviewId },
        {
          version: now(),
          approval: approvedReview.approval,
          completion: s.roles.result(f.owner, assignment.attemptId)!,
          effect: s.effects.effect(completion.reservationId),
          previous: null,
        },
        s.sync.review,
      ),
    ).toMatchObject({ kind: "recorded" });
    const review = seed.read((tx) =>
      tx.get<import("../../../src/domain/conflicts/sync.js").SyncReviewRecord>(
        "sync-review",
        [assignment.reviewId],
      ),
    );
    expect(s.effects.worktreeRelease(worktree.id)).toBeNull();
    expect(
      await recordSyncedStageVerification(
        {
          request,
          expectedVersion: now(),
          eventId: "post-verified",
          verificationId: "synced",
        },
        { ...facts(), checks, review },
        s.sync.checkLookup,
        s.sync.verification,
      ),
    ).toMatchObject({ kind: "recorded" });
    expect(
      reopened.sync.verification.verificationPosition?.(
        f.owner.runId,
        f.owner.planRef,
      ),
    ).toEqual({ currentId: "synced", readyId: null });
    expect(reopened.ordinary.port.ordinaryVerification("ordinary")).toEqual(
      ordinary,
    );

    // and: the stopped reviewer view is disposable only after the exact tree is retained by stage verification
    const proof = s.effects.worktreeRelease(worktree.id);
    expect(proof).toMatchObject({
      kind: "integrated",
      id: "synced",
      worktree,
      candidate: tree,
    });
    const previous = store.readRun(f.owner.runId)!;
    const retired = lifecycle === "retired";
    const acceptedEvidence = { verified: "synced", head };
    expect(
      seed.write((tx) => {
        if (!retired) tx.insert("accepted", key, acceptedEvidence);
        tx.put("run", [f.owner.runId], {
          ...previous,
          phase: retired ? "implementing" : "accepted",
          state: retired
            ? {
                ...previous.state,
                revision: previous.state.revision + 1,
                history: [
                  {
                    ...active,
                    status: "invalidated",
                    invalidation: {
                      reason: "Update plan",
                      at: "2026-01-02T00:00:00Z",
                    },
                  },
                  { ...active, ref: "replacement", status: "approved" },
                ],
              }
            : previous.state,
        });
      }),
    ).toBe("recorded");
    const observed = {
      kind: "linked" as const,
      worktree,
      canonicalPath: worktree.path,
      gitCommonDirectory: "/fixture/repo/.git",
      worker: "stopped" as const,
      dirtyPaths: [],
      unsafePaths: [],
    };
    const cleanup = {
      kind: "cleanup" as const,
      owner: f.owner,
      worktree,
      expectedVersion: now(),
      reservationId: "remove-review",
      observed,
      proof,
    };
    expect(
      s.effects.reserveWorktree(
        { ...cleanup, observed: { ...observed, dirtyPaths: ["private-file"] } },
        "/workers",
        "/fixture/repo/.git",
      ),
    ).toBe("conflict");
    expect(
      s.effects.reserveWorktree(
        { ...cleanup, observed: { ...observed, worker: "unknown" } },
        "/workers",
        "/fixture/repo/.git",
      ),
    ).toBe("conflict");
    expect(
      s.effects.reserveWorktree(
        { ...cleanup, owner: { ...cleanup.owner, planRef: "foreign-plan" } },
        "/workers",
        "/fixture/repo/.git",
      ),
    ).toBe("conflict");
    expect(
      s.effects.reserveWorktree(cleanup, "/workers", "/fixture/repo/.git"),
    ).toBe("recorded");
    const removalAuthority = {
      owner: f.owner,
      reservationId: cleanup.reservationId,
      executor: "remover",
      leaseId: "cleanup-lease",
      until: 10,
    };
    expect(s.effects.authorize(removalAuthority)).toBe("recorded");
    const removal = s.effects.facts(cleanup.reservationId)!;
    expect(
      await recordEffect(
        {
          kind: "start",
          reservation: removal.reservation,
          expectedVersion: now(),
          authority: removalAuthority,
          now: 1,
          observation: null,
        },
        removal,
        s.effects.port,
      ),
    ).toMatchObject({ kind: "started" });
    using afterCrash = openSqliteRunner(temp.home);
    const resumed = afterCrash.run(
      afterCrash.claimSupervisor(f.owner.runId, fence)!,
    );
    const removed = {
      id: "review-removed",
      reservationId: cleanup.reservationId,
      owner: f.owner,
      target: removal.reservation.target,
      status: "observed" as const,
      result: { kind: "worktree-removed" as const, worktree },
    };
    expect(resumed.effects.observe(removed)).toBe("recorded");
    expect(
      await recordEffect(
        {
          kind: "recover",
          reservation: removal.reservation,
          expectedVersion: now(),
          observation: removed,
        },
        resumed.effects.facts(cleanup.reservationId),
        resumed.effects.port,
      ),
    ).toMatchObject({ kind: "reconciled", state: "observed" });
    expect(
      resumed.sync.verification.syncedVerification?.("synced"),
    ).toMatchObject({ verification: { head } });
    expect(seed.read((tx) => tx.get("accepted", key))).toEqual(
      retired ? null : acceptedEvidence,
    );
    expect(seed.read((tx) => tx.get("worktree", [worktree.id]))).toBeNull();
    expect(store.readRun(f.owner.runId)?.phase).toBe(
      retired ? "implementing" : "accepted",
    );
  },
);

it("selects a new pre-sync review while an earlier merge remains recorded", () => {
  using temp = temporaryHome();
  using db = openStorage(temp.home);
  const { owner, subject } = fixture("stage", false, true);
  const key = [owner.runId, owner.planRef];
  const previous = {
    id: "earlier-merge",
    reservationId: "earlier-effect",
    recordedVersion: 12,
    owner,
    taskRef: `refs/heads/${subject.ref}`,
    head: "1".repeat(40),
    candidate: subject.tree,
    parents: [subject.head, "2".repeat(40)],
    previewId: "earlier-preview",
    targetPinId: "earlier-pin",
    checkReceiptIds: ["earlier-check"],
    reviewId: "earlier-review",
    reviewAttemptId: "earlier-attempt",
    checkAttemptIds: ["earlier-check-attempt"],
  } satisfies SyncHeadReceipt;
  const binding = {
    repository: owner.repository,
    taskRef: previous.taskRef,
    taskHead: previous.head,
    mainRef: "refs/heads/main",
    mainTip: "3".repeat(40),
    previewId: "new-preview",
    targetPinId: "new-pin",
  };
  const slot = {
    kind: "sync-review",
    purpose: "pre-sync",
    subjectId: binding.previewId,
    binding,
    assignment: { ...owner, attemptId: "new-attempt", reviewId: "new-review" },
  };
  // given: the current preview follows a new main pin on the earlier merge
  expect(
    db.write((tx) => {
      tx.insert("sync-head-current", key, previous);
      tx.insert("sync-head-by-effect", [previous.reservationId], previous);
      tx.insert("sync-binding", key, binding);
      tx.insert("target-pin", key, {
        ...binding,
        owner,
        id: binding.targetPinId,
      });
      tx.insert(
        "sync-review-slot",
        [...key, slot.purpose, slot.subjectId],
        slot,
      );
      tx.insert("role-approval", [slot.assignment.attemptId], slot);
    }),
  ).toBe("recorded");
  // when: reading the current review from durable state or live refs
  // then: both the durable checkpoint and the live refs identify the new preview
  for (const observed of [undefined, binding])
    expect(
      db.read((tx) => readCurrentSyncReview(tx, owner, previous, observed)),
    ).toMatchObject({
      purpose: "pre-sync",
      synced: null,
      reviewSlot: slot,
    });
});
