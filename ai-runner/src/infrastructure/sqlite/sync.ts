import { releaseRetainedReview } from "./worktree-release.js";
import {
  checkBinding,
  executionMatches,
  settleCheck,
  stageCheckAllowsReview,
  stageCheckKey,
  type StageCheckGate,
  type SyncCheckAttempt,
  type SyncCheckLookup,
  type SyncCheckPort,
  type SyncCheckRecord,
} from "../../domain/conflicts/checks.js";
import {
  type ConflictRecoveryPort,
  type FormerResolverWork,
  type StageRetryPort,
  type SyncCommitPort,
  type SyncHeadPort,
  type SyncReviewPort,
  type SyncedFinishPort,
  type SyncedStagePort,
  type SyncedVerificationRecord,
  decideSyncCheck,
  decideSyncHead,
  decideSyncPreview,
  decideSyncReview,
  decideTargetPin,
  reserveConflictRole,
} from "../../domain/conflicts/sync.js";
import { budgetStatus } from "../../domain/delivery/limits.js";
import {
  same,
  sameOwner,
  type Owner,
  type SyncBinding,
} from "../../domain/coordination/identity.js";
import {
  effectKey,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import { reserveAttempt } from "./attempts.js";
import { effectSlot, holds, reserveEffect, updateHolds } from "./effects.js";
import {
  authority,
  bump,
  digest,
  requireApproval,
  requireRun,
  runEvent,
  uniqueEvidence,
  verdict,
  writeRun,
  type Reader,
  type Supervisor,
} from "./ledger.js";
import {
  comparePosition,
  recordVerification,
  retireVerification,
  verificationPosition,
} from "./ordinary.js";
import { requireCurrent, type Storage, type Transaction } from "./storage.js";

const scope = (o: Owner) => [o.runId, o.planRef];
type CheckReservation = Extract<
  ReturnType<typeof decideSyncCheck>,
  { kind: "eligible" }
>;
type ReviewReservation = Extract<
  ReturnType<typeof decideSyncReview>,
  { kind: "eligible" }
>;
type ConflictReservation = Extract<
  ReturnType<typeof reserveConflictRole>,
  { kind: "eligible" }
>;
type Pin = Extract<ReturnType<typeof decideTargetPin>, { kind: "eligible" }>;
type Head = Parameters<SyncHeadPort["apply"]>[0];
type SyncIntent = Parameters<SyncCommitPort["apply"]>[0];
type Review = Parameters<SyncReviewPort["apply"]>[0];
type PreviewRequest = Parameters<typeof decideSyncPreview>[0];
type PreviewFacts = Parameters<typeof decideSyncPreview>[1];
type StageEvidence = Parameters<SyncedStagePort["apply"]>[0]["expected"];

function checkRecords(tx: Reader, records: readonly SyncCheckRecord[]) {
  for (const record of records)
    tx.expect("sync-check", [record.attempt.id], record);
}

function conflictWork(
  tx: Reader,
  permit: NonNullable<StageCheckGate["conflictRecovery"]>["permit"],
): FormerResolverWork {
  return {
    reservation: tx.get("conflict-reservation", [permit.attemptId]),
    roleSlot: tx.get("conflict-slot", [
      ...scope(permit.owner),
      permit.binding.previewId,
    ]),
    effect: effectSlot(tx, [permit.owner.runId, "model", permit.attemptId]),
    completion: tx.get("role-result", [permit.owner.runId, permit.attemptId]),
  };
}

function compareReview(
  tx: Reader,
  owner: Owner,
  review: Review,
  gate: StageCheckGate,
) {
  tx.expect("stage-gate", stageCheckKey(gate.subject), gate);
  tx.expect(
    "role-approval",
    [review.approval.assignment.attemptId],
    review.approval,
  );
  tx.expect("effect", [review.effect.reservation.id], review.effect);
  tx.expect(
    "role-result",
    [owner.runId, review.approval.assignment.attemptId],
    review.completion,
  );
  checkRecords(tx, review.approval.checkRecords);
  requireCurrent(stageCheckAllowsReview(gate, review.approval.stageReview));
}

function storedSync(tx: Reader, id: string): Head["expected"] | null {
  const intent = tx.get<SyncIntent>("sync-commit-intent", [id]);
  const effect = tx.get<EffectSlot>("effect", [id]);
  if (!intent || !effect) return null;
  const receipt = tx.get<Head["receipt"]>("sync-head-by-effect", [id]);
  const status = receipt
    ? ("recorded" as const)
    : effect.state === "observed"
      ? ("executing" as const)
      : effect.state;
  return { intent, status, receipt };
}

function compareStage(tx: Reader, owner: Owner, evidence: StageEvidence) {
  const receipt = evidence.syncHead?.receipt;
  requireCurrent(
    receipt &&
      sameOwner(receipt.owner, owner) &&
      same(storedSync(tx, receipt.reservationId), evidence.syncHead) &&
      same(
        tx.get("sync-observed", [receipt.reservationId]),
        evidence.observed,
      ) &&
      same(tx.get("sync-head-current", scope(owner)), receipt) &&
      same(tx.get("links", scope(owner)) ?? [], evidence.links) &&
      evidence.stageCheckGate &&
      evidence.review &&
      evidence.checks &&
      same(
        evidence.stageCheckGate.current,
        evidence.review.approval.checkRecords.map(checkBinding),
      ),
  );
  tx.expect("sync-review", [evidence.review.id], evidence.review);
  tx.expect(
    "sync-binding",
    scope(owner),
    evidence.stageCheckGate.subject.binding,
  );
  compareReview(tx, owner, evidence.review, evidence.stageCheckGate);
}

function clearReadiness(tx: Transaction, owner: Owner) {
  const position = verificationPosition(tx, owner.runId, owner.planRef);
  if (position)
    tx.put("verification-position", scope(owner), {
      ...position,
      readyId: null,
    });
}

export function sync(store: Storage, supervisor: Supervisor) {
  const write = (change: (tx: Transaction) => void) =>
    writeRun(store, supervisor, supervisor.runId, change);
  const checkLookup = {
    syncCheck: (id: string) =>
      store.read((tx) => tx.get<SyncCheckRecord>("sync-check", [id])),
    stageCheckGate: (
      key: Parameters<NonNullable<SyncCheckLookup["stageCheckGate"]>>[0],
    ) => store.read((tx) => tx.get<StageCheckGate>("stage-gate", key)),
    checkReservation: (id: string) =>
      store.read((tx) => tx.get<SyncCheckAttempt>("sync-check-attempt", [id])),
    conflictRecoveryWork: (
      permit: NonNullable<StageCheckGate["conflictRecovery"]>["permit"],
    ) => store.read((tx) => conflictWork(tx, permit)),
    integration: (id: string) =>
      store.read((tx) => tx.get("integration", [id])),
  };
  const verificationLookup = {
    syncedVerification: (id: string) =>
      store.read((tx) =>
        tx.get<SyncedVerificationRecord>("synced-verification", [id]),
      ),
    verificationPosition: (runId: string, ref: string) =>
      store.read((tx) => verificationPosition(tx, runId, ref)),
  };
  const check: SyncCheckPort = {
    async apply(record, version, stage) {
      return write((tx) => {
        const { attempt, execution } = record;
        const owner = attempt.subject.owner;
        const run = requireRun(tx, owner, version);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            executionMatches(attempt, execution) &&
            record.recordedVersion === version + 1 &&
            execution.observedVersion <= version &&
            stage.expected.pending.some((entry) => same(entry, attempt)) &&
            same(settleCheck(record, stage.expected), stage.next),
        );
        const key = stageCheckKey(attempt.subject);
        tx.expect("stage-gate", key, stage.expected);
        tx.expect("sync-check-attempt", [attempt.id], attempt);
        tx.expect("sync-check-execution", [execution.id], execution);
        tx.expect("sync-check-start", [attempt.id], execution.startedVersion);
        tx.insert("sync-check", [attempt.id], record);
        tx.insert("sync-check-execution-used", [execution.id], attempt.id);
        uniqueEvidence(
          tx,
          "check-receipt",
          execution.receipt.id,
          execution.receipt,
        );
        tx.put("stage-gate", key, stage.next);
        updateSyncCheckHold(tx, owner, attempt.id, null);
        runEvent(
          tx,
          owner,
          `sync-check:${attempt.id}`,
          "sync-check-recorded",
          record,
        );
        const recipes = run.state.history
          .at(-1)
          ?.profile.checks.filter((recipe) => recipe.scope === "stage");
        const complete =
          !stage.next.pending.length &&
          recipes?.every((recipe) =>
            stage.next.current.some(
              (entry) => entry.recipeId === recipe.recipeId,
            ),
          );
        bump(
          tx,
          run,
          stage.next.failures.length
            ? { phase: "paused" }
            : complete
              ? { phase: "checked" }
              : {},
        );
      });
    },
  };
  const retry: StageRetryPort = {
    async apply(intent) {
      return write((tx) => {
        const owner = intent.decision.subject.owner;
        const run = requireRun(tx, owner, intent.expectedVersion);
        const key = stageCheckKey(intent.decision.subject);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            intent.decision.actor === run.state.owner,
        );
        tx.expect("authority", [owner.runId, intent.decision.proofId], {
          actor: run.state.owner,
          proofId: intent.decision.proofId,
        });
        tx.expect("stage-gate", key, intent.expected);
        tx.expect(
          "sync-binding",
          scope(owner),
          intent.decision.subject.binding,
        );
        tx.expect("attempt", [intent.decision.attemptId], null);
        tx.insert("sync-retry", [intent.decision.id], intent);
        tx.put("stage-gate", key, intent.next);
        bump(tx, run);
      });
    },
  };
  const conflictRecovery: ConflictRecoveryPort = {
    async apply(intent) {
      return write((tx) => {
        const owner = intent.next.subject.owner;
        const run = requireRun(tx, owner, intent.expectedVersion);
        const key = stageCheckKey(intent.next.subject);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            intent.decision.actor === run.state.owner,
        );
        tx.expect("authority", [owner.runId, intent.decision.proofId], {
          actor: run.state.owner,
          proofId: intent.decision.proofId,
        });
        tx.expect("stage-gate", key, intent.expected);
        tx.expect("sync-check", [intent.failure.attempt.id], intent.failure);
        tx.expect("target-pin", scope(owner), intent.pin);
        comparePreview(tx, owner, intent.preview);
        for (const retired of intent.retired) {
          if (retired.kind === "unstarted-check-retry") {
            tx.expect(
              "sync-check-attempt",
              [retired.authorization.attemptId],
              null,
            );
            tx.expect("sync-check", [retired.authorization.attemptId], null);
            tx.insert("retired-stage", [retired.authorization.id], retired);
          } else {
            const permit = retired.authorization.permit;
            requireCurrent(same(conflictWork(tx, permit), retired.observation));
            tx.expect(
              "sync-check-attempt",
              [permit.checkAttemptId],
              retired.followup.reservation,
            );
            tx.expect(
              "sync-check",
              [permit.checkAttemptId],
              retired.followup.receipt,
            );
            tx.insert("retired-stage", [permit.id], retired);
            tx.insert(
              "retired-conflict-slot",
              [...scope(owner), permit.binding.previewId],
              permit,
            );
          }
        }
        tx.insert("sync-recovery", [intent.decision.id], intent);
        tx.put("stage-gate", key, intent.next);
        bump(tx, run);
      });
    },
  };
  const review: SyncReviewPort = {
    ...checkLookup,
    async apply(record, version, gate) {
      return write((tx) => {
        const owner = record.approval.assignment;
        const run = requireRun(tx, owner, version);
        requireCurrent(run.state.runId === supervisor.runId);
        compareReview(tx, owner, record, gate);
        tx.expect("sync-binding", scope(owner), record.approval.binding);
        uniqueEvidence(tx, "sync-review", record.id, record);
        bump(tx, run, { phase: "reviewed" });
      });
    },
  };
  const commit: SyncCommitPort = {
    async apply(intent) {
      return write((tx) => {
        const { reservation, expected } = intent;
        const owner = reservation.owner;
        const run = requireRun(tx, owner, reservation.expectedVersion);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            expected.stageCheckGate &&
            same(intent.effectKey, effectKey(reservation)) &&
            same(expected.candidate, expected.checks.candidate) &&
            same(expected.review.approval.checkRecords, expected.checkRecords),
        );
        tx.expect("sync-binding", scope(owner), reservation.target.binding);
        tx.expect("target-pin", scope(owner), expected.pin);
        tx.expect("sync-review", [expected.review.id], expected.review);
        compareReview(tx, owner, expected.review, expected.stageCheckGate);
        reserveEffect(tx, reservation, expected.effectSlot);
        tx.insert("sync-commit-intent", [reservation.id], intent);
        runEvent(
          tx,
          owner,
          `sync-reserved:${reservation.id}`,
          "sync-commit-reserved",
          reservation,
        );
        bump(tx, run);
      });
    },
  };
  const head: SyncHeadPort = {
    async apply(intent) {
      return write((tx) => {
        const { receipt, expected } = intent;
        const owner = receipt.owner;
        const run = requireRun(tx, owner, intent.expectedVersion);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            receipt.recordedVersion === run.version + 1 &&
            same(storedSync(tx, receipt.reservationId), expected),
        );
        tx.expect("sync-observed", [receipt.reservationId], intent.observation);
        const decision = decideSyncHead(
          {
            expectedVersion: run.version,
            reservationId: receipt.reservationId,
            receiptId: receipt.id,
          },
          {
            version: run.version,
            sync: expected,
            observed: intent.observation,
          },
        );
        requireCurrent(decision.kind === "eligible" && same(decision, intent));
        const slot = tx.get<EffectSlot>("effect", [receipt.reservationId]);
        requireCurrent(
          slot?.state === "observed" &&
            same(slot.reservation, expected.intent.reservation),
        );
        uniqueEvidence(tx, "sync-head", receipt.id, receipt);
        tx.insert("sync-head-by-effect", [receipt.reservationId], receipt);
        tx.put("sync-head-current", scope(owner), receipt);
        tx.put("execution-head", scope(owner), receipt.head);
        releaseRetainedReview(
          tx,
          owner,
          receipt.reviewAttemptId,
          "sync-head",
          receipt.id,
          receipt.candidate,
        );
        tx.delete("review-subject", scope(owner));
        retireVerification(tx, owner, receipt.head, receipt.id);
        runEvent(
          tx,
          owner,
          `sync-head:${receipt.id}`,
          "sync-head-recorded",
          receipt,
        );
        bump(tx, run, { phase: "checking" });
      });
    },
  };
  const verification: SyncedStagePort = {
    ...verificationLookup,
    async apply(intent) {
      return write((tx) => {
        const { record, expected } = intent;
        const owner = expected.syncHead?.receipt?.owner;
        requireCurrent(owner && owner.runId === supervisor.runId);
        const run = requireRun(tx, owner, intent.expectedVersion);
        requireCurrent(
          run.phase !== "accepted" &&
            same(record.evidence, expected) &&
            record.recordedVersion === run.version + 1 &&
            same(record.verification, intent.verification) &&
            same(intent.nextPosition, {
              currentId: record.verification.id,
              readyId: null,
            }),
        );
        compareStage(tx, owner, expected);
        comparePosition(tx, owner, intent.expectedPosition);
        recordVerification(tx, owner, record, "synced-verification");
        const reviewer = expected.review?.approval.assignment.attemptId;
        requireCurrent(reviewer);
        releaseRetainedReview(
          tx,
          owner,
          reviewer,
          "synced-verification",
          record.verification.id,
          record.verification.candidate,
        );
        bump(tx, run, { phase: "verified" });
      });
    },
  };
  const finish: SyncedFinishPort = {
    ...verificationLookup,
    async apply(intent, expected) {
      return verdict(
        write((tx) => {
          const owner = expected.evidence.syncHead?.receipt?.owner;
          requireCurrent(owner && owner.runId === supervisor.runId);
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            run.phase === intent.phase &&
              same(expected.record.verification, intent.verification) &&
              same(expected.record.evidence, expected.evidence) &&
              expected.position.currentId === intent.verification.id,
          );
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          compareStage(tx, owner, expected.evidence);
          comparePosition(tx, owner, expected.position);
          tx.expect(
            "synced-verification",
            [intent.verification.id],
            expected.record,
          );
          if (intent.action === "accept") {
            requireCurrent(
              intent.acceptance &&
                expected.position.readyId === intent.verification.id,
            );
            tx.expect(
              "human-acceptance",
              [intent.acceptance.id],
              intent.acceptance,
            );
            tx.insert("accepted", scope(owner), intent.acceptance);
          } else requireCurrent(expected.position.readyId === null);
          tx.put("verification-position", scope(owner), {
            currentId: intent.verification.id,
            readyId: intent.verification.id,
          });
          runEvent(
            tx,
            owner,
            intent.eventId,
            intent.action === "accept" ? "stage-accepted" : "stage-ready",
            intent.verification,
          );
          bump(tx, run, {
            phase: intent.action === "accept" ? "accepted" : "ready",
          });
        }),
      );
    },
  };
  return {
    checkLookup,
    check,
    retry,
    conflictRecovery,
    review,
    commit,
    head,
    verification,
    finish,
    stored: (id: string) => store.read((tx) => storedSync(tx, id)),
    reserveCheck(intent: CheckReservation) {
      return write((tx) => {
        const { attempt, expectedGate, stageKey, stageCheckGate } = intent;
        const owner = attempt.subject.owner;
        const run = requireRun(tx, owner, attempt.expectedVersion);
        const profile = run.state.history.at(-1)?.profile;
        requireCurrent(
          run.state.runId === supervisor.runId &&
            run.phase !== "accepted" &&
            same(stageKey, stageCheckKey(attempt.subject)) &&
            stageCheckGate.pending.some((entry) => same(entry, attempt)) &&
            attempt.reservedVersion === run.version + 1 &&
            same(profile?.checker, attempt.checker) &&
            profile?.checks.some((recipe) => same(recipe, attempt.recipe)),
        );
        tx.expect("sync-binding", scope(owner), attempt.subject.binding);
        tx.expect("stage-gate", stageKey, expectedGate);
        reserveAttempt(tx, owner, attempt.id, "sync-check");
        tx.insert("sync-check-attempt", [attempt.id], attempt);
        tx.put("stage-gate", stageKey, stageCheckGate);
        clearReadiness(tx, owner);
        bump(tx, run);
      });
    },
    startCheck(attempt: SyncCheckAttempt, version: number) {
      return write((tx) => {
        const owner = attempt.subject.owner;
        const run = requireRun(tx, owner, version);
        const gate = tx.get<StageCheckGate>(
          "stage-gate",
          stageCheckKey(attempt.subject),
        );
        const active = holds(tx, owner);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            gate?.pending.some((entry) => same(entry, attempt)) &&
            active.role === "none" &&
            active.checker === null &&
            active.ref?.state !== "executing" &&
            active.ref?.state !== "uncertain",
        );
        tx.expect("sync-binding", scope(owner), attempt.subject.binding);
        tx.expect("sync-check-attempt", [attempt.id], attempt);
        tx.insert("sync-check-start", [attempt.id], version + 1);
        updateSyncCheckHold(tx, owner, attempt.id, version + 1);
        bump(tx, run);
      });
    },
    observeCheck(execution: SyncCheckRecord["execution"]) {
      return write((tx) => {
        const owner = execution.subject.owner;
        const run = requireRun(tx, owner);
        const attempt = tx.get<SyncCheckAttempt>("sync-check-attempt", [
          execution.attemptId,
        ]);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            attempt &&
            executionMatches(attempt, execution) &&
            execution.observedVersion <= run.version,
        );
        tx.expect("sync-check-start", [attempt.id], execution.startedVersion);
        uniqueEvidence(tx, "sync-check-execution", execution.id, execution);
      });
    },
    reserveReview(intent: ReviewReservation) {
      return write((tx) => {
        const { approval, expected } = intent;
        const owner = approval.assignment;
        const run = requireRun(tx, owner, expected.version);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            expected.stageCheckGate &&
            stageCheckAllowsReview(
              expected.stageCheckGate,
              approval.stageReview,
            ) &&
            expected.slot === null &&
            run.sessionsStarted === expected.sessionsStarted &&
            run.spentUsd === expected.spentUsd &&
            same(expected.candidate, expected.checks.candidate),
        );
        const active = run.state.history.at(-1);
        requireCurrent(
          active &&
            run.sessionsStarted < active.profile.limits.sessions &&
            budgetStatus(run.spentUsd, active.profile.limits.budgetUsd) ===
              "available",
        );
        tx.expect("sync-binding", scope(owner), approval.binding);
        tx.expect(
          "stage-gate",
          stageCheckKey(expected.stageCheckGate.subject),
          expected.stageCheckGate,
        );
        checkRecords(tx, approval.checkRecords);
        reserveAttempt(tx, owner, owner.attemptId, "role");
        tx.insert(
          "sync-review-slot",
          [...scope(owner), approval.purpose, approval.subjectId],
          approval,
        );
        tx.insert("role-approval", [owner.attemptId], approval);
        bump(tx, run, { sessionsStarted: run.sessionsStarted + 1 });
      });
    },
    reserveConflict(intent: ConflictReservation, version: number) {
      return write((tx) => {
        const { reservation } = intent;
        const { approval } = reservation;
        const owner = approval.owner;
        const run = requireRun(tx, owner, version);
        const active = run.state.history.at(-1);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            active &&
            run.sessionsStarted < active.profile.limits.sessions &&
            budgetStatus(run.spentUsd, active.profile.limits.budgetUsd) ===
              "available",
        );
        const slotKey = [...scope(owner), approval.previewId];
        tx.expect("retired-conflict-slot", slotKey, null);
        tx.expect("conflict-slot", slotKey, intent.expectedSlot);
        tx.expect("sync-binding", scope(owner), approval.binding);
        tx.expect("conflict-packet", scope(owner), approval.packet);
        comparePreview(tx, owner, reservation.expected);
        requireCurrent(reservation.expected.limits.version === version);
        const priorConflicts =
          tx.get<number>("conflict-count", [owner.runId]) ?? 0;
        requireCurrent(
          priorConflicts === reservation.expected.limits.conflictsStarted &&
            priorConflicts < active.profile.limits.conflictAttempts &&
            run.sessionsStarted ===
              reservation.expected.limits.sessionsStarted &&
            run.spentUsd === reservation.expected.limits.spentUsd,
        );
        tx.put("conflict-count", [owner.runId], priorConflicts + 1);
        const stage = stageCheckKey({ owner, phase: "pre-sync" });
        tx.expect("stage-gate", stage, intent.expectedStageCheckGate);
        reserveAttempt(tx, owner, approval.attemptId, "role");
        tx.insert("conflict-reservation", [approval.attemptId], reservation);
        tx.insert("role-approval", [approval.attemptId], approval);
        tx.put("conflict-slot", slotKey, {
          reservation,
          retry: null,
          status: "reserved",
        });
        if (intent.nextStageCheckGate)
          tx.put("stage-gate", stage, intent.nextStageCheckGate);
        bump(tx, run, { sessionsStarted: run.sessionsStarted + 1 });
      });
    },
    observePreview(
      request: PreviewRequest,
      observed: Pick<PreviewFacts, "preview" | "ancestors">,
      version: number,
    ) {
      return write((tx) => {
        const owner = {
          runId: request.plan.state.runId,
          planRef: request.plan.planRef,
          repository: request.branch.repository,
        };
        const run = requireRun(tx, owner, version);
        const active = holds(tx, owner);
        const key = scope(owner);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            run.phase !== "accepted" &&
            same(run.state, request.plan.state) &&
            same(tx.get("links", key) ?? [], request.links),
        );
        const facts: PreviewFacts = {
          ...request.branch,
          ...observed,
          stateVersion: version,
          sessionsStarted: run.sessionsStarted,
          spentUsd: run.spentUsd,
          conflictsStarted:
            tx.get<number>("conflict-count", [owner.runId]) ?? 0,
          targetPin: tx.get<NonNullable<PreviewFacts["targetPin"]>>(
            "target-pin",
            key,
          ),
          uncertain:
            active.role === "uncertain" ||
            active.checker?.state === "uncertain" ||
            active.ref?.state === "uncertain",
        };
        const decision = decideSyncPreview(
          { ...request, plan: { ...request.plan, digest } },
          facts,
          { integration: (id) => tx.get("integration", [id]) },
        );
        requireCurrent(
          decision.kind === "prepare-checks" || decision.kind === "resolve",
        );
        const { candidate } = decision;
        const binding: SyncBinding = {
          ...request.branch,
          previewId: candidate.previewId,
          targetPinId: candidate.targetPinId,
        };
        tx.put("sync-binding", key, binding);
        tx.put("sync-preview", key, decision);
        tx.put("sync-preview-observation", key, observed);
        if (decision.kind === "resolve") {
          tx.put("conflict-packet", key, decision.packet);
          tx.put("conflict-chain", key, {
            state: run.state,
            operator: run.state.owner,
            links: request.links,
          });
        } else {
          tx.delete("conflict-packet", key);
          tx.delete("conflict-chain", key);
        }
        clearReadiness(tx, owner);
        bump(tx, run);
      });
    },
    preview: (owner: Owner) =>
      store.read((tx) =>
        tx.get<ReturnType<typeof decideSyncPreview>>(
          "sync-preview",
          scope(owner),
        ),
      ),
    observeBinding(
      owner: Owner,
      version: number,
      previous: SyncBinding | null,
      binding: SyncBinding,
    ) {
      return write((tx) => {
        const run = requireRun(tx, owner, version);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            run.phase !== "accepted" &&
            binding.repository === owner.repository &&
            binding.taskRef ===
              `refs/heads/${run.state.history.at(-1)?.profile.target.branch}`,
        );
        tx.expect("sync-binding", scope(owner), previous);
        tx.put("sync-binding", scope(owner), binding);
        clearReadiness(tx, owner);
        bump(tx, run);
      });
    },
    observeAdvancement(
      owner: Owner,
      version: number,
      taskHead: string,
      proof: Pin["expected"]["advancement"],
    ) {
      return write((tx) => {
        const run = requireRun(tx, owner, version);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            run.phase !== "accepted" &&
            taskHead ===
              (tx.get("execution-head", scope(owner)) ??
                run.state.history.at(-1)?.head),
        );
        tx.put("target-advancement", scope(owner), { proof, taskHead });
      });
    },
    recordPin(intent: Pin) {
      return write((tx) => {
        const { pin, expected } = intent;
        const owner = pin.owner;
        const run = requireRun(tx, owner, expected.version);
        requireCurrent(
          owner.runId === supervisor.runId &&
            expected.authority.operator === run.state.owner &&
            same(authority(tx, owner.runId, expected.authority.leaseId), {
              actor: run.state.owner,
              proofId: expected.authority.leaseId,
            }),
        );
        tx.expect("target-pin", scope(owner), expected.previous);
        tx.expect("target-advancement", scope(owner), {
          proof: expected.advancement,
          taskHead: pin.taskHead,
        });
        uniqueEvidence(tx, "target-pin-history", pin.id, pin);
        tx.put("target-pin", scope(owner), pin);
        clearReadiness(tx, owner);
        bump(tx, run);
      });
    },
    observeCommit(id: string, observation: Head["observation"]) {
      return write((tx) => {
        const pending = storedSync(tx, id);
        requireCurrent(
          pending &&
            pending.intent.reservation.owner.runId === supervisor.runId &&
            pending.status !== "verified-absent",
        );
        tx.insert("sync-observed", [id], observation);
      });
    },
  };
}

function updateSyncCheckHold(
  tx: Transaction,
  owner: Owner,
  attemptId: string,
  generation: number | null,
) {
  if (generation === null)
    requireCurrent(holds(tx, owner).checker?.attemptId === attemptId);
  updateHolds(tx, owner, {
    checker:
      generation === null
        ? null
        : { attemptId, generation, state: "executing" },
  });
}

function comparePreview(
  tx: Reader,
  owner: Owner,
  expected: ConflictReservation["reservation"]["expected"],
) {
  const stored = tx.get<ConflictReservation["reservation"]["expected"]>(
    "sync-preview",
    scope(owner),
  );
  requireCurrent(
    stored &&
      stored.kind === "resolve" &&
      same({ ...stored, limits: expected.limits }, expected),
  );
}
