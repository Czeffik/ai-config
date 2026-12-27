import { pauseDisputedCorrection } from "./correction-outcome.js";
import {
  assessCorrectionOutput,
  correctionMode,
  recordedOutput,
  recordCorrectionOutput,
  requiredOutputMode,
  type CorrectionMode,
  type CorrectionOutput,
  type RejectedCorrectionOutput,
} from "./role-output.js";
import {
  decideRoleCompletion,
  decideRoleLaunch,
  type RoleCompletionIntent,
  type RoleCompletionPort,
} from "../../domain/coordination/roles.js";
import {
  effectKey,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import {
  gitObject,
  id,
  same,
  sameOwner,
  type ModelAssignment,
  type Owner,
  type Worktree,
  validVersion,
} from "../../domain/coordination/identity.js";
import { pathsWithinScope } from "../../domain/coordination/worktrees.js";
import {
  ordinaryCheckCurrent,
  ordinaryCheckKey,
  type OrdinaryCheckGate,
} from "../../domain/coordination/ordinary-checks.js";
import {
  stageCheckKey,
  type StageCheckGate,
} from "../../domain/conflicts/checks.js";
import type { Blocker } from "../../domain/delivery/blocker.js";
import type { Contributor } from "../../domain/delivery/contributors.js";
import type { WorkerReservation } from "../../domain/delivery/worker.js";
import {
  assessReview,
  type ReviewFacts,
} from "../../domain/review/contract.js";
import { decideDelivery } from "../../domain/coordination/delivery.js";
import { reconcileSegments } from "../../domain/usage/accounting.js";
import {
  advanceRoleStep,
  setWorkerEffect,
  type RoleApproval,
} from "./attempts.js";
import {
  effectSlot,
  holds,
  markEffect,
  ordinaryRun,
  reserveEffect,
  updateHolds,
} from "./effects.js";
import {
  bump,
  currentRun,
  digest,
  requireRun,
  runEvent,
  runOwner,
  uniqueEvidence,
  writeRun,
  type Reader,
  type Run,
  type Supervisor,
} from "./ledger.js";
import {
  projectUsage,
  publishCompletion,
  type UsageInventory,
  type UsageProjection,
} from "./outbox.js";
import { requireCurrent, type Storage, type Transaction } from "./storage.js";

type Launch = Parameters<typeof decideRoleLaunch>[0];
type LaunchFacts = NonNullable<Parameters<typeof decideRoleLaunch>[1]>;
type Completion = Parameters<typeof decideRoleCompletion>[0];
type CompletionFacts = Parameters<typeof decideRoleCompletion>[1];
type Observation = NonNullable<CompletionFacts["observation"]>;

function launchFacts(tx: Reader, a: ModelAssignment): LaunchFacts | null {
  const run = currentRun(tx, a.runId);
  const registered = tx.get<Worktree>("worktree", [a.worktree.id]);
  const approval = tx.get<RoleApproval>("role-approval", [a.attemptId]);
  const assignment = tx.get<ModelAssignment>("model-assignment", [a.attemptId]);
  const active = run?.state.history.at(-1);
  const resolvingTargetDrift =
    (run?.phase === "checking" ||
      run?.phase === "ready" ||
      run?.phase === "verified") &&
    a.role === "conflict-resolution" &&
    approval?.kind === "conflict";
  if (
    !run ||
    !registered ||
    !approval ||
    !assignment ||
    !active?.review ||
    !active.approval ||
    active.status !== "approved" ||
    !sameOwner(runOwner(run), a) ||
    (!resolvingTargetDrift &&
      !["implementing", "fixing", "checked", "reviewed", "paused"].includes(
        run.phase,
      ))
  )
    return null;
  const stage =
    approval.kind === "conflict"
      ? ("pre-sync" as const)
      : approval.kind === "sync-review"
        ? approval.stageReview.subject.phase
        : null;
  if (
    approval.kind === "conflict" &&
    tx.get("retired-conflict-slot", [a.runId, a.planRef, approval.previewId])
  )
    return null;
  const source = ordinaryRun(tx, a);
  const scope = [a.runId, a.planRef];
  return {
    approval,
    assignment,
    registered,
    stateVersion: run.version,
    effectSlot: effectSlot(tx, [a.runId, "model", a.attemptId]),
    approvalProofId: active.approval.proofId,
    planReviewId: active.review.receiptId,
    ...(source
      ? {
          ordinaryCheck: {
            run: source,
            gate: tx.get<OrdinaryCheckGate>(
              "ordinary-gate",
              ordinaryCheckKey(source.subject),
            ),
          },
        }
      : {}),
    ...(stage
      ? {
          stageCheckGate: tx.get<StageCheckGate>(
            "stage-gate",
            stageCheckKey({ owner: a, phase: stage }),
          ),
          sync: tx.get<NonNullable<LaunchFacts["sync"]>>("sync-binding", scope),
        }
      : {}),
    ...(approval.kind === "conflict"
      ? {
          conflictPacket: tx.get<NonNullable<LaunchFacts["conflictPacket"]>>(
            "conflict-packet",
            scope,
          ),
          conflictChain: tx.get<NonNullable<LaunchFacts["conflictChain"]>>(
            "conflict-chain",
            scope,
          ),
        }
      : {}),
  };
}

function reviewFacts(
  tx: Reader,
  assignment: ModelAssignment,
  observed: Observation,
): ReviewFacts {
  const subject = assignment.reviewSubject;
  return {
    reviewSubmissionBound: (id, value) =>
      observed.result.kind === "review" &&
      id === assignment.reviewId &&
      same(observed.result.submission, value),
    correctionSubmissionBound: () => false,
    reviewAssignment: (id) =>
      id === assignment.reviewId && subject
        ? {
            worker: subject.worker,
            reviewer: assignment.actor,
            ref: subject.ref,
            tree: assignment.input,
            scope: assignment.scope.kind,
          }
        : null,
    reviewRecorded: (id) => tx.get("code-review", [id]) !== null,
    correctionAssignment: () => null,
    correctionRecorded: () => false,
    requirementChanged: () => false,
  };
}

function captureBlocker(tx: Transaction, observation: Observation) {
  const { assignment: a, result } = observation;
  if (result.kind !== "blocker") return;
  requireCurrent(
    observation.exit === "stopped" &&
      a.scope.kind === "card" &&
      a.role !== "conflict-resolution",
  );
  const attempt =
    a.role === "reviewer" ? a.reviewSubject?.workerAttemptId : a.attemptId;
  requireCurrent(attempt);
  const claim = tx.get<WorkerReservation>("worker-reservation", [attempt]);
  const worker = tx.get<ModelAssignment>("model-assignment", [attempt]);
  requireCurrent(
    claim?.status === "registered" &&
      worker &&
      claim.runId === a.runId &&
      claim.planRef === a.planRef,
  );
  const reservation = {
    runId: a.runId,
    planRef: a.planRef,
    cardId: a.scope.cardId,
    claimId: claim.claimId,
    claimGeneration: claim.generation,
    ownerAttemptId: attempt,
    ownerActor: worker.actor,
    actor: a.actor,
    attemptId: a.attemptId,
    role: a.role,
    head: claim.head,
  };
  const contributors = (
    tx.get<Contributor[]>("contributors", [a.runId, a.planRef]) ?? []
  ).filter((c) => c.cardId === claim.cardId);
  tx.insert("blocker", [a.attemptId], {
    reservation,
    contributors,
    result: {
      ...reservation,
      kind: "blocker",
      questionId: result.question.id,
      generation: result.question.generation,
      questionText: result.question.text,
      consequence: result.question.consequence,
      recommendation: result.question.recommendation,
      affectedIds: [...result.question.affectedIds],
      output: observation.observationId,
    },
    effect: { attemptId: a.attemptId, status: "verified-stopped" },
  } satisfies Blocker);
}

type PendingStructuredOutput = Readonly<{
  observation: Observation;
}>;

type RejectedStructuredOutput = Readonly<{
  observation: Observation;
  rejection:
    | RejectedCorrectionOutput
    | Readonly<{
        reason: "invalid-review-output";
        failure: Extract<
          ReturnType<typeof assessReview>,
          { kind: "invalid" }
        >["failure"];
        output: CorrectionOutput | null;
      }>;
}>;

type RolePause = Readonly<{
  reservationId: string;
  observationId: string;
  previousPhase: Run["phase"];
}>;

function pauseForObservation(
  tx: Transaction,
  run: Run,
  { reservationId, observationId }: Observation,
  changes: Partial<Pick<Run, "spentUsd">> = {},
) {
  const key = [run.state.runId];
  const previous = tx.get<RolePause>("role-pause", key);
  if (run.phase === "paused" && previous?.reservationId === reservationId) {
    bump(tx, run, changes);
    return;
  }
  bump(tx, run, { ...changes, phase: "paused" });
  if (run.phase !== "paused")
    tx.insert("role-pause", key, {
      reservationId,
      observationId,
      previousPhase: run.phase,
    } satisfies RolePause);
}

function ordinaryCheckObservation(tx: Reader, owner: Owner) {
  const run = ordinaryRun(tx, owner);
  if (!run) return undefined;
  return {
    run,
    gate: tx.get<OrdinaryCheckGate>(
      "ordinary-gate",
      ordinaryCheckKey(run.subject),
    ),
  };
}

function pendingOutput(tx: Reader, id: string) {
  return tx.get<PendingStructuredOutput>("pending-role-output", [id]);
}

function settleRejectedOutput(
  tx: Transaction,
  run: Run,
  slot: EffectSlot,
  record: RejectedStructuredOutput,
) {
  const { observation, rejection } = record;
  const { assignment: a, reservationId } = observation;
  tx.insert("rejected-role-output", [reservationId], record);
  tx.insert("role-stopped-output", [reservationId], observation.observationId);
  tx.delete("pending-role-output", [reservationId]);
  markEffect(tx, slot, "observed");
  advanceRoleStep(tx, a.attemptId, "completed");
  let role: ReturnType<typeof holds>["role"] = "none";
  for (const { reservation, state } of tx.all<EffectSlot>("effect")) {
    if (
      !sameOwner(reservation.owner, a) ||
      reservation.target.kind !== "model" ||
      !["executing", "uncertain", "observed"].includes(state) ||
      tx.get("rejected-role-output", [reservation.id])
    )
      continue;
    const completion = tx.get<RoleCompletionIntent>("role-result", [
      a.runId,
      reservation.target.assignment.attemptId,
    ]);
    if (state === "uncertain" || completion?.state === "uncertain") {
      role = "uncertain";
      break;
    }
    if (!completion) role = "running";
  }
  updateHolds(tx, a, { role });
  if (a.role === "correction" && a.scope.kind === "card")
    setWorkerEffect(tx, a, a.scope.cardId, null);
  tx.put("execution-charge", [a.runId, a.attemptId], { charge: null });
  runEvent(
    tx,
    a,
    `role-output-rejected:${reservationId}`,
    "role-output-rejected",
    {
      observationId: observation.observationId,
      reason: rejection.reason,
      ...(rejection.reason === "invalid-review-output"
        ? { failure: rejection.failure }
        : { requiredFindingIds: rejection.requiredFindingIds }),
    },
  );
  bump(tx, run, { phase: "paused", spentUsd: null });
}

function completionFacts(tx: Reader, c: Completion): CompletionFacts | null {
  const a = c.assignment;
  const run = currentRun(tx, a.runId);
  const slot = tx.get<EffectSlot>("effect", [c.reservationId]);
  const observation = tx.get<Observation>("role-observation", [
    c.observationId,
  ]);
  const previous = tx.get<RoleCompletionIntent>("role-result", [
    a.runId,
    a.attemptId,
  ]);
  if (
    !run ||
    !slot ||
    !observation ||
    (requiredOutputMode(tx, observation) && !recordedOutput(tx, observation)) ||
    slot.reservation.target.kind !== "model" ||
    (slot.state !== "executing" &&
      slot.state !== "uncertain" &&
      slot.state !== "observed")
  )
    return null;
  const role: CompletionFacts["role"] = {
    reservation: { ...slot.reservation, target: slot.reservation.target },
    state: slot.state,
  };
  const chain =
    tx.get<readonly string[]>("integrated-attempts", [a.runId, a.planRef]) ??
    [];
  return {
    version: run.version,
    role,
    observation,
    previous,
    ...(a.role === "reviewer"
      ? { review: reviewFacts(tx, a, observation) }
      : {}),
    ...(chain
      ? {
          blocker: {
            integratedAttempts: chain,
            lookup: { blocker: (id: string) => tx.get("blocker", [id]) },
          },
        }
      : {}),
  };
}

function addUsd(amounts: readonly string[]) {
  const scale = amounts.reduce(
    (maximum, v) => Math.max(maximum, v.split(".")[1]?.length ?? 0),
    0,
  );
  const units = amounts.reduce((total, v) => {
    const [whole = "0", fraction = ""] = v.split(".");
    return total + BigInt(whole + fraction.padEnd(scale, "0"));
  }, 0n);
  if (!scale) return String(units);
  const digits = String(units).padStart(scale + 1, "0");
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function completionInventory(
  completion: RoleCompletionIntent,
  usage: UsageInventory,
) {
  const { event, state } = completion;
  const lease = {
    eventId: event.id,
    consumer: "usage" as const,
    leaseId: "usage",
    worker: "usage",
    now: 0,
  };
  const basis = {
    completion,
    event,
    result: state,
    enabled: true,
    usage,
    usageInventory: usage,
  };
  const claim = decideDelivery(
    { ...lease, kind: "claim", until: 1 },
    { ...basis, row: null },
  );
  requireCurrent(claim.kind === "eligible");
  const ack = decideDelivery(
    { ...lease, kind: "finish", outcome: "acknowledged", generation: 1 },
    { ...basis, row: claim.intent.next },
  );
  requireCurrent(ack.kind === "eligible" && ack.intent.usage);
  return ack.intent.usage;
}

function inventoryCharge(
  segments: readonly Readonly<{ chargeUsd: string | null }>[],
  unavailable: boolean,
) {
  const amounts = segments.map(({ chargeUsd }) => chargeUsd);
  return unavailable || amounts.includes(null)
    ? null
    : addUsd(amounts.filter((a): a is string => a !== null));
}

function validateRejectedInventory(inventory: UsageInventory) {
  const { assignment: a, observations, segments } = inventory;
  requireCurrent(
    a.scope.kind !== "sync" &&
      id.safeParse(inventory.id).success &&
      inventory.phase === "closed" &&
      segments.length > 0,
  );
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  const observed = new Set(
    observations.map(({ identity }) => identity.segmentId),
  );
  const scope = a.scope.kind;
  const scopeId = a.scope.kind === "card" ? a.scope.cardId : "stage";
  requireCurrent(
    byId.size === segments.length &&
      segments.every(
        (segment) =>
          segment.sessionId === a.sessionId &&
          id.safeParse(segment.id).success &&
          id.safeParse(segment.evidenceId).success &&
          (segment.state === "observed"
            ? observed.has(segment.id)
            : segment.state === "unavailable" && !observed.has(segment.id)),
      ) &&
      observations.every(
        ({ identity }) =>
          identity.runId === a.runId &&
          identity.approvedRef === a.planRef &&
          identity.attemptId === a.attemptId &&
          identity.assignmentId === a.id &&
          identity.role === a.role &&
          identity.scope === scope &&
          identity.scopeId === scopeId &&
          byId.has(identity.segmentId),
      ),
  );
  return { observations, segments };
}

function rejectedInventory(inventory: UsageInventory): UsageProjection {
  const { observations, segments } = validateRejectedInventory(inventory);
  const result = reconcileSegments({ observations });
  requireCurrent(result.kind === "reconciled");
  return {
    result,
    unavailableSegments: segments
      .filter(({ state }) => state === "unavailable")
      .map(({ id }) => id),
  };
}

function saveInventory(
  tx: Transaction,
  inventory: UsageInventory,
  verified: UsageProjection,
) {
  const a = inventory.assignment;
  tx.insert("usage-inventory-id", [inventory.id], a.attemptId);
  tx.insert("usage-inventory", [a.attemptId], inventory);
  for (const observation of inventory.observations) {
    const previous = tx.get("usage-observation", [observation.receiptId]);
    if (previous) requireCurrent(same(previous, observation));
    else
      uniqueEvidence(
        tx,
        "usage-observation",
        observation.receiptId,
        observation,
      );
  }
  return inventoryCharge(
    verified.result.segments,
    verified.unavailableSegments.length > 0,
  );
}

function executionSpend(tx: Reader, owner: Owner) {
  const charges = tx.all<{ charge: string | null }>("execution-charge", [
    owner.runId,
  ]);
  if (charges.some(({ charge }) => charge === null)) return null;
  return addUsd(
    charges.flatMap(({ charge }) => (charge === null ? [] : [charge])),
  );
}

function validateStoppedObservation(
  tx: Transaction,
  observation: Observation,
  slot: EffectSlot,
) {
  const { assignment: a, observed, result } = observation;
  const previous = tx.get<RoleCompletionIntent>("role-result", [
    a.runId,
    a.attemptId,
  ]);
  requireCurrent(
    (!previous ||
      (previous.state === "uncertain" &&
        same(previous.expected.reservation, slot.reservation))) &&
      observation.exit === "stopped" &&
      (observed.model === null || observed.model === a.requested.model) &&
      (observed.effort === null || observed.effort === a.requested.effort),
  );
  if (result.kind === "candidate")
    requireCurrent(
      gitObject.safeParse(result.tree).success &&
        pathsWithinScope(a.files, result.changedPaths),
    );
}

export function roles(store: Storage, supervisor: Supervisor) {
  const write = (change: (tx: Transaction) => void) =>
    writeRun(store, supervisor, supervisor.runId, change);
  function completionPort(
    usage: UsageInventory | null = null,
  ): RoleCompletionPort {
    return {
      async apply(intent) {
        return write((tx) => {
          const { transition, evidence, expected } = intent;
          const a = expected.reservation.target.assignment;
          const run = requireRun(tx, a, transition.expectedStateVersion);
          requireCurrent(
            a.runId === supervisor.runId && run.phase !== "accepted",
          );
          const c = {
            assignment: a,
            expectedVersion: transition.expectedStateVersion,
            reservationId: expected.reservation.id,
            transitionId: transition.id,
            eventId: transition.eventId,
            observationId: evidence.observation.observationId,
          };
          const facts = completionFacts(tx, c);
          const decision = facts && decideRoleCompletion(c, facts);
          requireCurrent(
            decision?.kind === "eligible" && same(decision.intent, intent),
          );
          const slot = effectSlot(tx, effectKey(expected.reservation));
          requireCurrent(
            slot &&
              same(slot.reservation, expected.reservation) &&
              slot.state === expected.state &&
              tx.get("effect-start", [slot.reservation.id]) !== null,
          );
          tx.insert("transition", [transition.id], transition);
          tx.insert(
            "role-observation-used",
            [evidence.observation.observationId],
            transition.id,
          );
          tx.put(
            "role-result",
            [transition.runId, transition.attemptId],
            intent,
          );
          if (a.reviewId && evidence.review)
            tx.insert("review-submission-result", [a.reviewId], intent);
          if (
            intent.state === "candidate-pending" &&
            evidence.observation.result.kind === "candidate" &&
            a.scope.kind === "card"
          ) {
            const w = a.worktree;
            tx.insert("worker-completion", [a.attemptId], {
              kind: "role-completion",
              outcome: "completed",
              runId: a.runId,
              planRef: a.planRef,
              cardId: a.scope.cardId,
              attemptId: a.attemptId,
              claimId: w.claimId,
              generation: w.generation,
              candidate: evidence.observation.result.tree,
              ref: w.ref.replace(/^refs\/heads\//, ""),
              worker: a.actor,
            });
          }
          if (intent.state === "blocked" && evidence.blocker)
            tx.insert("role-blocker", [a.attemptId], evidence.blocker);
          const charge = usage
            ? saveInventory(tx, usage, completionInventory(intent, usage))
            : null;
          tx.put("execution-charge", [a.runId, a.attemptId], { charge });
          const uncertain = intent.effect === "uncertain";
          markEffect(tx, slot, intent.effect);
          advanceRoleStep(
            tx,
            a.attemptId,
            uncertain ? "uncertain" : "completed",
          );
          updateHolds(tx, a, { role: uncertain ? "uncertain" : "none" });
          if (
            a.scope.kind === "card" &&
            (a.role !== "reviewer" || intent.state === "blocked")
          )
            setWorkerEffect(
              tx,
              a,
              a.scope.cardId,
              uncertain
                ? "uncertain"
                : intent.state === "blocked"
                  ? "blocked-and-verified-stopped"
                  : null,
            );
          const conflict =
            expected.reservation.target.conflictPacket &&
            expected.reservation.target.sync;
          if (conflict) {
            const key = [a.runId, a.planRef, conflict.previewId];
            const slot = tx.get<object>("conflict-slot", key);
            requireCurrent(slot);
            tx.put("conflict-slot", key, {
              ...slot,
              status: uncertain
                ? "uncertain"
                : intent.state === "resolution-pending"
                  ? "resolved"
                  : "verified-stopped",
            });
          }
          const disputed = pauseDisputedCorrection(tx, intent);
          const required = requiredOutputMode(tx, evidence.observation);
          const pending = pendingOutput(tx, expected.reservation.id);
          if (pending) {
            requireCurrent(
              run.phase === "paused" &&
                required &&
                same(pending.observation, evidence.observation),
            );
            tx.delete("pending-role-output", [expected.reservation.id]);
            runEvent(
              tx,
              a,
              `role-output-recovered:${expected.reservation.id}`,
              "role-output-recovered",
              { observationId: c.observationId },
            );
          }
          publishCompletion(tx, intent);
          const changes = { spentUsd: executionSpend(tx, a) };
          if (uncertain) {
            pauseForObservation(tx, run, evidence.observation, changes);
            return;
          }
          const pause = tx.get<RolePause>("role-pause", [a.runId]);
          const causedPause =
            run.phase === "paused" &&
            pause?.reservationId === c.reservationId &&
            (pause.observationId === c.observationId ||
              pause.observationId ===
                intent.reconciles?.evidence.observation.observationId);
          const checks = expected.reservation.target.ordinaryChecks;
          const resumesOrdinaryReview =
            !required &&
            causedPause &&
            pause.previousPhase === "checked" &&
            pause.observationId ===
              intent.reconciles?.evidence.observation.observationId &&
            (intent.state === "review-evidence" ||
              intent.state === "correction-required") &&
            checks &&
            ordinaryCheckCurrent(
              checks,
              ordinaryCheckObservation(tx, a),
              run.version,
              c.reservationId,
            );
          const phase =
            disputed ||
            (intent.state === "paused" && required?.kind !== "recheck")
              ? "paused"
              : causedPause && (required || resumesOrdinaryReview)
                ? pause.previousPhase
                : undefined;
          bump(tx, run, { ...changes, ...(phase ? { phase } : {}) });
        });
      },
    };
  }
  return {
    completionPort,
    structuredOutputMode: (reservationId: string) =>
      store.read((tx) =>
        tx.get<CorrectionMode>("role-output-mode", [reservationId]),
      ),
    pendingStructuredOutput: (reservationId: string) =>
      store.read((tx) => pendingOutput(tx, reservationId)),
    rejectedStructuredOutput: (reservationId: string) =>
      store.read((tx) =>
        tx.get<RejectedStructuredOutput>("rejected-role-output", [
          reservationId,
        ]),
      ),
    completionFacts: (c: Completion) =>
      store.read((tx) => completionFacts(tx, c)),
    reviewFacts(observationId: string) {
      return store.read((tx) => {
        const observation = tx.get<Observation>("role-observation", [
          observationId,
        ]);
        return observation
          ? reviewFacts(tx, observation.assignment, observation)
          : null;
      });
    },
    result: (owner: Owner, attemptId: string) =>
      store.read((tx) =>
        tx.get<RoleCompletionIntent>("role-result", [owner.runId, attemptId]),
      ),
    bindAssignment(a: ModelAssignment) {
      return write((tx) => {
        const run = requireRun(tx, a);
        const approved = tx.get<RoleApproval>("role-approval", [a.attemptId]);
        requireCurrent(run.state.runId === supervisor.runId && approved);
        tx.expect("worktree", [a.worktree.id], a.worktree);
        tx.insert("assignment-id", [a.id], a.attemptId);
        tx.insert("session-id", [a.sessionId], a.attemptId);
        tx.insert("model-assignment", [a.attemptId], a);
        if (
          a.role === "reviewer" &&
          a.reviewId &&
          a.reviewSubject &&
          a.scope.kind !== "sync"
        ) {
          const scope = [a.runId, a.planRef];
          const subject =
            approved.kind === "ordinary-review"
              ? {
                  ...approved.intent.subject,
                  reviewAttemptId: a.attemptId,
                  reviewId: a.reviewId,
                }
              : null;
          if (subject && approved.kind === "ordinary-review") {
            tx.expect("review-subject", scope, approved.intent.subject);
            tx.put("review-subject", scope, subject);
          }
          tx.insert("review-assignment", [a.attemptId], {
            ...(subject ? { subject } : {}),
            kind: "review-assignment",
            runId: a.runId,
            planRef: a.planRef,
            scope: a.scope.kind,
            cardId: a.scope.kind === "card" ? a.scope.cardId : null,
            candidate: a.input,
            ref: a.reviewSubject.ref,
            attemptId: a.attemptId,
            submissionId: a.reviewId,
            worker: a.reviewSubject.worker,
            reviewer: a.actor,
          });
        }
        if (
          (a.role === "implementer" || a.role === "correction") &&
          a.scope.kind === "card"
        ) {
          const key = [a.runId, a.planRef];
          const previous =
            tx.get<readonly unknown[]>("contributors", key) ?? [];
          tx.put("contributors", key, [
            ...previous,
            {
              runId: a.runId,
              planRef: a.planRef,
              cardId: a.scope.cardId,
              attemptId: a.attemptId,
              actor: a.actor,
              role: a.role,
            },
          ]);
        }
      });
    },
    reserveLaunch(c: Launch) {
      return write((tx) => {
        const a = c.assignment;
        const run = requireRun(tx, a, c.expectedVersion);
        const active = holds(tx, a);
        requireCurrent(
          a.runId === supervisor.runId &&
            active.role === "none" &&
            active.checker === null &&
            active.ref?.state !== "executing" &&
            active.ref?.state !== "uncertain",
        );
        const decision = decideRoleLaunch(c, launchFacts(tx, a), {
          digest,
          integration: (id) => tx.get("integration", [id]),
        });
        requireCurrent(decision.kind === "eligible");
        reserveEffect(tx, decision.reservation);
        const mode = correctionMode(tx, a);
        if (mode) tx.insert("role-output-mode", [c.reservationId], mode);
        runEvent(
          tx,
          a,
          `launch:${c.reservationId}`,
          "launch-reserved",
          decision.reservation,
        );
        bump(tx, run);
      });
    },
    observe(observation: Observation, structuredOutput?: CorrectionOutput) {
      return write((tx) => {
        const a = observation.assignment;
        const run = requireRun(tx, a);
        requireCurrent(
          a.runId === supervisor.runId && run.phase !== "accepted",
        );
        const slot = tx.get<EffectSlot>("effect", [observation.reservationId]);
        requireCurrent(
          slot &&
            slot.reservation.target.kind === "model" &&
            same(slot.reservation.target.assignment, a) &&
            ["executing", "uncertain", "observed"].includes(slot.state) &&
            tx.get("effect-start", [observation.reservationId]),
        );
        const pending = pendingOutput(tx, observation.reservationId);
        if (pending) requireCurrent(same(pending.observation, observation));
        const existing = tx.get<Observation>("role-observation", [
          observation.observationId,
        ]);
        if (existing) {
          requireCurrent(
            same(existing, observation) &&
              (structuredOutput === undefined ||
                same(recordedOutput(tx, existing), structuredOutput)),
          );
          return;
        }
        const rejected = tx.get<RejectedStructuredOutput>(
          "rejected-role-output",
          [observation.reservationId],
        );
        if (rejected) {
          requireCurrent(
            same(rejected.observation, observation) &&
              (structuredOutput === undefined ||
                same(rejected.rejection.output, structuredOutput)),
          );
          return;
        }
        tx.expect("role-stopped-output", [observation.reservationId], null);
        const mode = requiredOutputMode(tx, observation);
        const { result } = observation;
        const reviewChecks =
          a.role === "reviewer" && result.kind === "review"
            ? slot.reservation.target.ordinaryChecks
            : undefined;
        if (mode || reviewChecks) {
          validateStoppedObservation(tx, observation, slot);
        }
        const assessment =
          structuredOutput === undefined
            ? null
            : assessCorrectionOutput(tx, observation, structuredOutput);
        if (reviewChecks && result.kind === "review") {
          const decision = assessReview(
            result.submission,
            reviewFacts(tx, a, observation),
          );
          requireCurrent(decision.kind !== "unverified");
          if (decision.kind === "invalid") {
            const startedVersion = tx.get<number>("effect-start", [
              slot.reservation.id,
            ]);
            requireCurrent(
              same(effectSlot(tx, effectKey(slot.reservation)), slot) &&
                startedVersion !== null &&
                validVersion(startedVersion) &&
                startedVersion > slot.reservation.expectedVersion &&
                startedVersion <= run.version &&
                ordinaryCheckCurrent(
                  reviewChecks,
                  ordinaryCheckObservation(tx, a),
                  run.version,
                  slot.reservation.id,
                ),
            );
            if (!pending)
              tx.insert(
                "evidence-id",
                [observation.observationId],
                "role-observation",
              );
            settleRejectedOutput(tx, run, slot, {
              observation,
              rejection: {
                reason: "invalid-review-output",
                failure: decision.failure,
                output: structuredOutput ?? null,
              },
            });
            return;
          }
        }
        if (mode && assessment?.kind !== "verified") {
          if (!pending)
            tx.insert(
              "evidence-id",
              [observation.observationId],
              "role-observation",
            );
          if (assessment?.kind === "rejected") {
            settleRejectedOutput(tx, run, slot, {
              observation,
              rejection: assessment.rejection,
            });
          } else if (!pending) {
            tx.insert("pending-role-output", [observation.reservationId], {
              observation,
            } satisfies PendingStructuredOutput);
            runEvent(
              tx,
              a,
              `role-output-pending:${observation.reservationId}`,
              "role-output-pending",
              { observationId: observation.observationId },
            );
            pauseForObservation(tx, run, observation);
          }
          return;
        }
        if (pending)
          tx.insert(
            "role-observation",
            [observation.observationId],
            observation,
          );
        else
          uniqueEvidence(
            tx,
            "role-observation",
            observation.observationId,
            observation,
          );
        if (assessment?.kind === "verified") {
          tx.insert(
            "role-stopped-output",
            [observation.reservationId],
            observation.observationId,
          );
          recordCorrectionOutput(tx, observation, assessment.output);
        }
        captureBlocker(tx, observation);
      });
    },
    recordUsage(inventory: UsageInventory) {
      return write((tx) => {
        const a = inventory.assignment;
        const run = currentRun(tx, a.runId);
        requireCurrent(
          run &&
            a.runId === supervisor.runId &&
            run.state.repository === a.repository &&
            run.state.history.some(
              ({ ref, approval }) => ref === a.planRef && approval,
            ),
        );
        tx.expect("model-assignment", [a.attemptId], a);
        tx.expect("session-id", [a.sessionId], a.attemptId);
        const result = tx.get<RoleCompletionIntent>("role-result", [
          a.runId,
          a.attemptId,
        ]);
        const slot = effectSlot(tx, [a.runId, "model", a.attemptId]);
        const rejected =
          slot &&
          tx.get<RejectedStructuredOutput>("rejected-role-output", [
            slot.reservation.id,
          ]);
        const completed =
          result?.evidence.observation.exit === "stopped" ? result : null;
        requireCurrent(
          (completed &&
            same(completed.expected.reservation.target.assignment, a)) ||
            (rejected &&
              rejected.observation.exit === "stopped" &&
              same(rejected.observation.assignment, a)),
        );
        const previous = tx.get("usage-inventory", [a.attemptId]);
        if (previous) {
          requireCurrent(same(previous, inventory));
          if (completed) return;
        }
        const verified = completed
          ? completionInventory(completed, inventory)
          : rejectedInventory(inventory);
        if (!previous) {
          const charge = saveInventory(tx, inventory, verified);
          if (run.phase !== "accepted") {
            tx.put("execution-charge", [a.runId, a.attemptId], { charge });
            bump(tx, run, { spentUsd: executionSpend(tx, a) });
          }
        }
        if (!completed) projectUsage(tx, a, verified);
      });
    },
  };
}
