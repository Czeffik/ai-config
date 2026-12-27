import { recordReadyTime } from "./composition-report-time.js";
import { observeRoleCompletionPort } from "../observability/ports.js";
import { holds } from "../sqlite/effects.js";
import {
  readCurrentSyncReview,
  syncCheckNeedsReconciliation,
  syncWriterExit,
} from "../sqlite/sync.js";
import type {
  CodexRoleRequest,
  ThreadBinding,
  CodexObservation,
} from "../codex/adapter.js";
import {
  decideTargetPin,
  decideSyncPreview,
  reserveConflictRole,
  decideResolution,
  decideSyncCheck,
  recordSyncCheck,
  decideSyncReview,
  recordSyncReview,
  reserveSyncCommit,
  recordSyncedStageVerification,
  finishSyncedStage,
} from "../../domain/conflicts/sync.js";
import type {
  SyncCheckSet,
  SyncReviewRecord,
} from "../../domain/conflicts/sync.js";
import {
  stageCheckAllowsReview,
  stageCheckKey,
} from "../../domain/conflicts/checks.js";
import type {
  StageCheckGate,
  SyncCheckRecord,
} from "../../domain/conflicts/checks.js";
import {
  sameTargetBranches,
  type TargetBranches,
} from "../../domain/conflicts/target.js";
import type {
  SyncBinding,
  ModelAssignment,
  Owner,
} from "../../domain/coordination/identity.js";
import { codexConflictTransport } from "../target-sync/codex.js";
import { PinnedMainMoved } from "../target-sync/git.js";
import { previewTargetSync } from "../../interfaces/target-sync/preview.js";
import {
  inspectStoppedConflict,
  startConflictRole,
} from "../../interfaces/target-sync/conflict.js";
import {
  reconcileTargetSync,
  startTargetSync,
} from "../../interfaces/target-sync/commit.js";
import {
  recordConflictOwnerHold,
  recordObsoleteConflictResolution,
  stoppedConflictReader,
  type ObsoleteConflictResolution,
} from "../sqlite/conflict-evidence.js";
import { readFile } from "node:fs/promises";
import type { OrdinaryTargetObservation } from "../../domain/coordination/ordinary-checks.js";
import {
  OfflineChecker,
  checkerProfileDigest,
  type OfflineCheckResult,
} from "../checks/index.js";
import {
  newAuthority,
  integrationCheckout,
  recordAcceptanceTime,
} from "./store.js";
import { randomUUID } from "node:crypto";
import {
  recordEffect,
  refEffectHold,
  type EffectReservation,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import {
  decideRoleLaunch,
  recordRoleCompletion,
} from "../../domain/coordination/roles.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import { stageReviewDecisions } from "../../interfaces/roles/context.js";
import { assembleRoleGuidance } from "./composition-role-context.js";
import {
  readConflictDecisions,
  readStageReviewContext,
} from "./composition-stage-context.js";
import type { RoleAdmission } from "../../interfaces/roles/index.js";
import { filesAt } from "../git/objects.js";
import { digest, requireRun, runOwner } from "../sqlite/ledger.js";
import { requireCurrent } from "../sqlite/storage.js";
import type { RoleApproval } from "../sqlite/attempts.js";
import { CliError, required } from "../../interfaces/cli/cli.js";
import type { Request } from "../../interfaces/cli/cli.js";
import type { Context } from "./execution.js";
import {
  advanced,
  recorded,
  blocked,
  facts,
  pendingEffects,
  subscribed,
  write,
} from "./execution.js";
import {
  allocateRoleView,
  refuseRoleView,
  retireRoleArtifacts,
  sealRoleView,
  verifyUnstartedRoleView,
} from "./composition-artifacts.js";
import { git, worktree, effectCommand, signature } from "./composition-git.js";
import { reviewChange } from "./composition-roles.js";
import {
  codex,
  recordRuntimeStop,
  inventory,
} from "./composition-role-runtime.js";

type SyncRequest = Parameters<typeof decideSyncPreview>[0];

type SyncFacts = Parameters<typeof decideSyncPreview>[1];

type SyncCandidate = SyncCheckSet["candidate"];

type ResolutionFacts = Parameters<typeof decideResolution>[1];

type SyncState = Parameters<typeof decideSyncReview>[1];

function syncState(c: Context, f = facts(c)) {
  const repo = git(c, f.owner);
  const task = c.store.read((tx) =>
    integrationCheckout(
      tx,
      f.owner,
      `refs/heads/${f.active.profile.target.branch}`,
    ),
  );
  if (!task) blocked("sync-checkout-unverified");
  const branches = repo.target.branches(task);
  if (branches.taskHead !== f.head || branches.mainTip !== f.git.mainTip)
    blocked("sync-refs-changed");
  const loaded = c.store.read((tx) => {
    const review = readCurrentSyncReview(tx, f.owner, f.synced, branches);
    return {
      ...review,
      preview: tx.get<Pick<SyncFacts, "preview" | "ancestors">>(
        "sync-preview-observation",
        f.scope,
      ),
      candidate: tx.get<SyncCandidate>("sync-candidate", f.scope),
      resolution: tx.get<ResolutionFacts["observation"]>(
        "sync-resolution-observation",
        f.scope,
      ),
      count: tx.get<number>("conflict-count", [f.owner.runId]) ?? 0,
      conflictSlot: tx.get<NonNullable<SyncFacts["conflictSlot"]>>(
        "conflict-slot",
        [...f.scope, review.binding?.previewId ?? ""],
      ),
    };
  });
  const { refreshedPin, synced, purpose, reviewSlot } = loaded;
  const observedSync = synced
    ? c.store.read((tx) =>
        tx.get<NonNullable<SyncState["observedSync"]>>("sync-observed", [
          synced.reservationId,
        ]),
      )
    : null;
  const request: SyncRequest = {
    plan: { state: f.run.state, operator: c.operator, planRef: c.ref, digest },
    branch: {
      ...branches,
      taskHead: refreshedPin
        ? branches.taskHead
        : (synced?.parents[0] ?? branches.taskHead),
    },
    links: f.chain,
    planTaskIntent: f.active.plan.goal,
    ...(loaded.targetPin ? { targetPinId: loaded.targetPin.id } : {}),
  };
  const syncHead = synced ? c.ports.sync.stored(synced.reservationId) : null;
  const candidate =
    loaded.candidate && synced
      ? { ...loaded.candidate, taskHead: synced.head }
      : loaded.candidate;
  const gate = c.ports.sync.checkLookup.stageCheckGate(
    stageCheckKey({ owner: f.owner, phase: purpose }),
  );
  const receipts = (
    gate && same(gate.subject.binding, loaded.binding) ? gate.current : []
  ).flatMap(({ attemptId }) => {
    const record = c.ports.sync.checkLookup.syncCheck(attemptId);
    return record ? [record.execution.receipt] : [];
  });
  const checks =
    candidate && receipts.length
      ? {
          candidate,
          receipts,
          bindings: receipts.map(({ recipeId, id }) => ({
            recipeId,
            receiptId: id,
          })),
          attempts: Object.fromEntries(
            receipts.map(({ recipeId, attemptId }) => [recipeId, attemptId]),
          ),
        }
      : null;
  let resolution;
  if (candidate?.resolution && loaded.resolution) {
    const r = candidate.resolution;
    const slot = c.ports.effects.effect(r.reservationId);
    const completion = c.ports.roles.result(f.owner, r.attemptId);
    const reservation = loaded.conflictSlot?.reservation;
    resolution = {
      branch: request.branch,
      observation: loaded.resolution,
      effect: slot,
      completion,
      assignment: reservation
        ? { assignmentId: r.assignmentId, worker: r.worker, reservation }
        : null,
    } satisfies ResolutionFacts;
  }
  const review = c.store.read((tx) => {
    const id = reviewSlot?.assignment.reviewId;
    if (!reviewSlot || !id || !gate) return null;
    const receipt = tx.get<SyncReviewRecord>("sync-review", [id]);
    const { assignment, stageReview } = reviewSlot;
    return receipt?.id === id &&
      same(receipt.approval, reviewSlot) &&
      same(
        tx.get("role-result", [f.owner.runId, assignment.attemptId]),
        receipt.completion,
      ) &&
      same(tx.get("effect", [receipt.effect.reservation.id]), receipt.effect) &&
      stageCheckAllowsReview(gate, stageReview) &&
      reviewSlot.checkRecords.every((record) =>
        same(tx.get("sync-check", [record.attempt.id]), record),
      )
      ? receipt
      : null;
  });
  const state: SyncState = {
    ...branches,
    stateVersion: f.run.version,
    sessionsStarted: f.run.sessionsStarted,
    spentUsd: f.run.spentUsd,
    conflictsStarted: loaded.count,
    preview: loaded.preview?.preview ?? null,
    ancestors: loaded.preview?.ancestors ?? null,
    targetPin: loaded.targetPin,
    priorSyncs: synced ? f.syncs.slice(0, -1) : f.syncs,
    conflictSlot: loaded.conflictSlot,
    uncertain:
      f.activeHolds.role === "uncertain" ||
      f.activeHolds.checker?.state === "uncertain" ||
      f.activeHolds.ref?.state === "uncertain",
    reviewSlot,
    workerEffects: f.scopeSchedule?.workerEffects ?? [],
    candidate,
    checks,
    ...(resolution ? { resolution } : {}),
    ...(syncHead ? { syncHead } : {}),
    ...(observedSync ? { observedSync } : {}),
  };
  return {
    f,
    repo,
    task,
    loaded,
    purpose,
    synced,
    refreshedPin,
    request,
    state,
    branches,
    review,
  };
}

export async function ensureTarget(
  c: Context,
  inputs: ReturnType<typeof facts>,
  signal: AbortSignal,
  checkOrdinary: (
    target: OrdinaryTargetObservation,
  ) => Promise<{ kind: string; reason?: string }>,
) {
  let s = syncState(c, inputs);
  const { f, branches, repo, task } = s;
  if (s.synced) {
    advanceSyncBinding(c, f.owner, s.synced.head, s.synced.parents[0]);
    return checkSync(c, syncState(c), signal);
  }
  const conflict = s.state.conflictSlot;
  if (conflict && !s.loaded.candidate) {
    const { binding } = conflict.reservation.approval;
    const obsolete = c.store.read((tx) =>
      tx.get<ObsoleteConflictResolution>("obsolete-conflict-resolution", [
        ...f.scope,
        binding.previewId,
      ]),
    );
    if (!obsolete && conflict.status !== "verified-absent")
      return restoreConflict(c, s, signal);
    if (
      branches.mainTip === binding.mainTip ||
      (obsolete &&
        branches.mainTip !== obsolete.replacement.mainTip &&
        !repo.target.advancedMain(task, obsolete.replacement))
    )
      return { kind: "wait", reason: "main-advancement-unverified" };
  }
  const prior = s.state.targetPin?.mainTip ?? f.active.profile.target.mainTip;
  if (branches.mainTip !== prior) {
    if ((s.state.targetPin?.id ?? null) !== c.targetPinAtStart)
      return { kind: "wait", reason: "sync-target-moved-again" };
    const now = Date.now(),
      id = randomUUID();
    const advancement = repo.target.advancement(task, branches, prior);
    const authority = {
      owner: f.owner,
      operator: c.operator,
      leaseId: f.authority.proofId,
      leaseUntil: now + 30_000,
      status: "active" as const,
    };
    recorded(
      c.ports.sync.observeAdvancement(
        f.owner,
        f.run.version,
        f.head,
        advancement,
      ),
      "local main advancement",
    );
    const result = decideTargetPin(
      {
        request: { ...s.request, targetPinId: id },
        id,
        expectedVersion: f.run.version,
        authority,
        advancement,
      },
      { ...s.state, authority, observedAdvancement: advancement, now },
      c.ports.sync.checkLookup,
    );
    if (result.kind !== "eligible")
      return { kind: "wait", reason: result.reason };
    recorded(c.ports.sync.recordPin(result), "approved target pin");
    s = syncState(c);
    if (!same(s.branches, branches))
      return { kind: "wait", reason: "sync-refs-changed" };
  }
  if (s.loaded.candidate) return checkSync(c, s, signal);
  const previewId = randomUUID();
  const result = previewTargetSync(
    task,
    s.request,
    s.state,
    previewId,
    c.ports.sync.checkLookup,
    repo.target,
  );
  if (
    result.decision.kind === "up-to-date" ||
    (result.observed?.ancestors.base === branches.mainTip &&
      result.observed.preview.kind === "clean")
  ) {
    if (
      s.f.synced &&
      result.decision.kind === "up-to-date" &&
      !result.observed
    ) {
      recorded(
        c.ports.sync.observePreview(s.request, null, s.f.run.version),
        "pinned verification of the recorded task merge",
      );
      return advanced;
    }
    const target = {
      owner: f.owner,
      observedVersion: s.f.run.version,
      branches: s.branches,
      pin: s.state.targetPin ?? null,
      ancestors: {
        base: branches.mainTip,
        taskHead: f.head,
        mainTip: branches.mainTip,
      },
    };
    return checkOrdinary(target);
  }
  if (
    result.decision.kind !== "prepare-checks" &&
    result.decision.kind !== "resolve"
  ) {
    if (
      result.decision.kind === "paused" &&
      result.decision.reason === "conflict-ambiguous"
    ) {
      const binding = {
        ...branches,
        previewId,
        targetPinId: s.state.targetPin?.id ?? null,
      };
      recorded(
        c.ports.sync.observeBinding(
          f.owner,
          s.f.run.version,
          s.loaded.binding,
          binding,
        ),
        "ambiguous conflict binding",
      );
      recorded(
        recordConflictOwnerHold(c.store, c.epoch, {
          owner: f.owner,
          binding,
          expectedVersion: c.run().version,
          eventId: randomUUID(),
          reason: "ambiguous-conflict",
          stop: null,
          question: null,
        }),
        "task owner hold",
      );
    }
    return { kind: "wait", reason: result.decision.reason };
  }
  if (!result.observed) blocked("sync-preview-unverified");
  recorded(
    c.ports.sync.observePreview(s.request, result.observed, s.f.run.version),
    "pinned Git preview",
  );
  if (result.decision.kind === "resolve")
    return resolveConflict(c, syncState(c), signal);
  saveSyncCandidate(c, result.decision.candidate);
  return advanced;
}

function saveSyncCandidate(
  c: Context,
  candidate: SyncCandidate,
  resolution?: ResolutionFacts["observation"],
) {
  const { owner } = candidate;
  recorded(
    write(c, (tx) => {
      requireRun(tx, owner);
      const binding = tx.get<SyncBinding>("sync-binding", [
        owner.runId,
        owner.planRef,
      ]);
      requireCurrent(
        binding?.previewId === candidate.previewId &&
          binding.taskHead === candidate.taskHead &&
          binding.mainTip === candidate.mainTip &&
          binding.targetPinId === candidate.targetPinId,
      );
      tx.insert("sync-candidate", [owner.runId, owner.planRef], candidate);
      if (resolution)
        tx.insert(
          "sync-resolution-observation",
          [owner.runId, owner.planRef],
          resolution,
        );
    }),
    "sync candidate",
  );
}

export function recoverStoppedSyncCheck(c: Context) {
  const wait = { kind: "wait", reason: "reconciliation-required" } as const;
  const owner = runOwner(c.run());
  if (!c.store.read((tx) => syncCheckNeedsReconciliation(tx, owner)))
    return null;
  const f = facts(c);
  if (f.pendingCommit || pendingEffects(c.store, f.run).length) return wait;
  const stopped = c.ports.sync.stoppedCheck(f.owner, f.run.version);
  if (!stopped) return wait;
  const { binding } = stopped.attempt.subject;
  const task = c.store.read((tx) =>
    integrationCheckout(tx, f.owner, binding.taskRef),
  );
  if (!task || c.signal.aborted) return wait;
  const proof = git(c, f.owner).target.forwardMain(task, binding);
  if (!proof) return wait;
  recorded(
    c.ports.sync.retireStoppedCheck(stopped, c.operator, f.run.version, proof),
    "stopped undispatched sync check",
  );
  return advanced;
}

async function checkSync(
  c: Context,
  s: ReturnType<typeof syncState>,
  signal: AbortSignal,
) {
  const { f, repo, request, purpose, state } = s;
  if (!state.candidate || !s.loaded.binding)
    blocked("sync-candidate-unverified");
  const gate = c.ports.sync.checkLookup.stageCheckGate(
    stageCheckKey({ owner: f.owner, phase: purpose }),
  );
  const recipe = f.active.profile.checks.find(
    (entry) =>
      entry.scope === "stage" &&
      (!same(gate?.subject.binding, s.loaded.binding) ||
        !gate?.current.some(({ recipeId }) => recipeId === entry.recipeId)),
  );
  if (!recipe) blocked("sync-check-recipe-unavailable");
  const decision = decideSyncCheck(
    {
      request,
      purpose,
      expectedVersion: f.run.version,
      recipeId: recipe.recipeId,
      attemptId: randomUUID(),
    },
    { ...state, checkSlot: null },
    c.ports.sync.checkLookup,
  );
  if (decision.kind !== "eligible")
    return { kind: "wait", reason: decision.reason };
  const { attempt } = decision;
  const moved = { kind: "wait", reason: "sync-target-moved-again" } as const;
  const mainOnly = (observed: TargetBranches) =>
    observed.mainTip !== s.branches.mainTip &&
    sameTargetBranches(s.branches, {
      ...observed,
      mainTip: s.branches.mainTip,
    });
  const noteUnsettledOutcome = (result: OfflineCheckResult) =>
    recorded(
      write(c, (tx) => {
        requireRun(tx, f.owner);
        tx.insert("checker-diagnostics", [...f.scope, attempt.id], result);
      }),
      "unsettled sync checker diagnostics",
    );
  const forward = (
    observed: TargetBranches,
    diagnostic?: OfflineCheckResult,
  ) => {
    const proof = repo.target.forwardMain(s.task, s.branches, observed);
    if (!proof) {
      if (diagnostic) noteUnsettledOutcome(diagnostic);
      blocked("main-advancement-unverified");
    }
    return proof;
  };
  const retire = (
    observed: TargetBranches,
    generation: number | null,
    diagnostic?: Extract<OfflineCheckResult, { kind: "blocked" }>,
  ) => {
    const proof = forward(observed, diagnostic);
    recorded(
      c.ports.sync.retireUndispatchedCheck(
        attempt,
        generation,
        c.run().version,
        proof,
        diagnostic,
      ),
      "undispatched sync check",
    );
    return moved;
  };
  const beforeReservation = repo.target.branches(s.task);
  if (mainOnly(beforeReservation)) {
    forward(beforeReservation);
    return moved;
  }
  if (!sameTargetBranches(beforeReservation, s.branches))
    blocked("sync-check-task-stale");
  recorded(
    c.ports.sync.reserveCheck(decision),
    "pinned sync check reservation",
  );
  const beforeStart = repo.target.branches(s.task);
  if (mainOnly(beforeStart)) return retire(beforeStart, null);
  if (!sameTargetBranches(beforeStart, s.branches))
    blocked("sync-check-task-stale");
  recorded(
    c.ports.sync.startCheck(attempt, c.run().version),
    "pinned sync check start",
  );
  const refusal: { drift?: { observed: TargetBranches; generation: number } } =
    {};
  const readStart = (owner: Owner, id: string) => {
    const evidence = c.store.read((tx) => {
      const running = tx.get<number>("sync-check-start", [id]);
      const current = requireRun(tx, owner);
      const reserved = tx.get<typeof attempt>("sync-check-attempt", [id]);
      const active = holds(tx, owner);
      const profile = current.state.history.at(-1)?.profile;
      const binding = tx.get<SyncBinding>("sync-binding", f.scope);
      if (
        !running ||
        !reserved ||
        !same(reserved, attempt) ||
        !same(reserved.subject.binding, binding) ||
        !sameOwner(reserved.subject.owner, owner) ||
        active.role !== "none" ||
        active.checker?.attemptId !== id ||
        active.checker.generation !== running ||
        active.checker.state !== "executing" ||
        !profile ||
        !same(profile.checker, reserved.checker)
      )
        return null;
      return {
        start: {
          attempt: reserved,
          attemptId: id,
          startedVersion: running,
          generation: running,
          state: "executing" as const,
          modelTermination: "verified" as const,
        },
        reservation: {
          id,
          owner,
          expectedVersion: reserved.expectedVersion,
          target: { kind: "sync-check" as const, attempt: reserved },
        },
        approval: { owner, profile, digest: checkerProfileDigest(profile) },
      };
    });
    if (!evidence) return null;
    const observed = repo.target.branches(s.task);
    if (sameTargetBranches(observed, s.branches)) return evidence;
    if (mainOnly(observed))
      refusal.drift = { observed, generation: evidence.start.generation };
    return null;
  };
  const start = readStart(f.owner, attempt.id);
  if (!start) {
    if (refusal.drift)
      return retire(refusal.drift.observed, refusal.drift.generation);
    blocked("sync-check-start-unverified");
  }
  const checker = new OfflineChecker({
    dockerExecutable: c.runtime.dockerExecutable,
    dockerSocket: c.runtime.dockerSocket,
    harnesses: [c.runtime.harness],
    authority: {
      readStart,
      authorizeDispatch: ({ start }) =>
        c.ports.sync.authorizeCheckDispatch(
          attempt,
          start.generation,
          c.run().version,
        ) === "recorded",
    },
  });
  const candidate = [...filesAt(repo.session(), attempt.subject.tree)].map(
    ([path, file]) => ({ path, ...file }),
  );
  const checkStarted = performance.now();
  const result = await c.telemetry.observe(
    "check",
    { runId: f.owner.runId, attemptId: attempt.id, category: "sync" },
    () =>
      checker.run(
        { attempt, profile: f.active.profile, effect: start.start, candidate },
        signal,
      ),
  );
  const durationMs = Math.floor(performance.now() - checkStarted);
  if (
    refusal.drift &&
    result.kind === "blocked" &&
    result.reason === "unverified-start" &&
    result.cleanup === "not-needed" &&
    !result.containers.length &&
    !result.names.length
  )
    return retire(refusal.drift.observed, refusal.drift.generation, result);
  if (result.kind !== "observed" || result.cleanup !== "confirmed") {
    noteUnsettledOutcome(result);
    blocked("sync-check-observation-unverified");
  }
  let branches: TargetBranches;
  try {
    branches = repo.target.branches(s.task);
  } catch (error) {
    noteUnsettledOutcome(result);
    throw error;
  }
  if (!same({ ...branches, mainTip: s.branches.mainTip }, s.branches)) {
    noteUnsettledOutcome(result);
    blocked("sync-check-task-stale");
  }
  // A stopped check can settle against its original pin after main moves.
  // Its pass is historical and cannot authorize review or incorporation.
  const live = branches.mainTip === s.branches.mainTip;
  const settlement = c.store.inspect((tx) => ({
    version: requireRun(tx, f.owner).version,
    attempt: tx.get<typeof attempt>("sync-check-attempt", [attempt.id]),
    previous: tx.get<SyncCheckRecord>("sync-check", [attempt.id]),
    stageCheckGate: tx.get<StageCheckGate>(
      "stage-gate",
      stageCheckKey(attempt.subject),
    ),
  }));
  const execution: SyncCheckRecord["execution"] = {
    id: randomUUID(),
    attemptId: attempt.id,
    subject: attempt.subject,
    startedVersion: start.start.startedVersion,
    observedVersion: settlement.version,
    receipt: result.receipt,
  };
  const settled = await recordSyncCheck(
    {
      attemptId: attempt.id,
      observationId: execution.id,
      expectedVersion: settlement.version,
    },
    { ...settlement, execution, live },
    c.ports.sync.checkWithObservation(result, durationMs),
  );
  if (settled.kind !== "recorded") blocked("sync-check-settlement-unverified");
  if (live || settled.stage === "paused") return advanced;
  return moved;
}

function syncLaunch(
  c: Context,
  a: ModelAssignment,
  approval: Extract<RoleApproval, { kind: "conflict" | "sync-review" }>,
) {
  const f = facts(c, true);
  const scope = f.scope;
  const phase = approval.kind === "conflict" ? "pre-sync" : approval.purpose;
  const source: Parameters<typeof decideRoleLaunch>[1] = {
    approval,
    assignment: a,
    registered: a.worktree,
    stateVersion: f.run.version,
    effectSlot: null,
    stageCheckGate: c.ports.sync.checkLookup.stageCheckGate(
      stageCheckKey({ owner: f.owner, phase }),
    ),
    sync: c.store.read((tx) => tx.get("sync-binding", scope)),
    ...(approval.kind === "conflict"
      ? {
          conflictPacket: approval.packet,
          conflictChain: c.store.read((tx) => tx.get("conflict-chain", scope)),
        }
      : {}),
    approvalProofId: f.active.approval!.proofId,
    planReviewId: f.active.review!.receiptId,
  };
  const launch = {
    assignment: a,
    reservationId: randomUUID(),
    expectedVersion: f.run.version,
    observedHead: f.head,
    environment: {
      assignmentId: a.id,
      worktree: a.worktree,
      settings: a.requested,
      input: a.input,
      mode: "isolated" as const,
      gitWrite: false,
      stateWrite: false,
      restricted: true,
    },
  };
  const decision = decideRoleLaunch(launch, source, {
    ...c.ports.sync.checkLookup,
    digest,
  });
  if (decision.kind !== "eligible") blocked(decision.reason);
  recorded(c.ports.roles.reserveLaunch(launch), "sync role launch");
  return decision.reservation;
}

function syncThread(request: CodexRoleRequest, binding: ThreadBinding) {
  const a = request.assignment;
  return (
    binding.runId === a.runId &&
    binding.planRef === a.planRef &&
    binding.attemptId === a.attemptId &&
    binding.assignmentId === a.id &&
    binding.role === a.role &&
    binding.sessionId === a.sessionId &&
    binding.reservationId === request.reservationId &&
    same(binding.outputMode, request.outputMode) &&
    binding.threadId.trim().length > 0
  );
}

async function settleUnstartedSyncRole(
  c: Context,
  s: ReturnType<typeof syncState>,
  reservation: RoleAdmission["reservation"],
) {
  const { sync } = reservation.target;
  const slot = c.ports.effects.effect(reservation.id);
  if (
    !sync ||
    !slot ||
    !same(slot.reservation, reservation) ||
    (slot.state !== "reserved" && slot.state !== "executing") ||
    !s.repo.target.advancedMain(s.task, sync)
  )
    return false;
  const roleView = verifyUnstartedRoleView(c, reservation);
  if (!roleView) return false;

  const start =
    slot.state === "reserved" ? effectCommand(c, reservation) : null;
  const observation = {
    id: randomUUID(),
    owner: reservation.owner,
    reservationId: reservation.id,
    target: reservation.target,
    status: "absent" as const,
  };
  const facts = c.ports.effects.facts(reservation.id);
  if (!facts || facts.observation !== null) return false;
  const port = c.ports.effects.port;
  const expectedVersion = c.run().version;
  const command = start
    ? {
        ...start,
        kind: "settle-unstarted" as const,
        expectedVersion,
        observation,
      }
    : { reservation, kind: "recover" as const, expectedVersion, observation };
  const settled = await recordEffect(
    command,
    { ...facts, observation },
    {
      ...port,
      apply: (intent) => port.apply(intent, roleView),
    },
  );
  if (settled.kind !== "reconciled" || settled.state !== "verified-absent")
    return false;
  await retireRoleArtifacts(c, reservation);
  return true;
}

async function settleSyncRole(
  c: Context,
  reservation: RoleAdmission["reservation"],
  sdk: CodexObservation,
  result: RoleCompletionIntent["evidence"]["observation"]["result"],
  observationId = randomUUID() as string,
) {
  const a = reservation.target.assignment;
  const observation = {
    assignment: a,
    reservationId: reservation.id,
    observationId,
    exit: sdk.exit === "stopped" ? ("stopped" as const) : ("unknown" as const),
    observed: sdk.observed,
    result,
  };
  recorded(c.ports.roles.observe(observation), "sync role observation");
  const command = {
    assignment: a,
    expectedVersion: c.run().version,
    reservationId: reservation.id,
    transitionId: randomUUID(),
    eventId: randomUUID(),
    observationId,
  };
  const evidence = c.ports.roles.completionFacts(command);
  if (!evidence) blocked("sync-role-completion-unverified");
  const usage = await inventory(c, reservation, sdk);
  const complete = await recordRoleCompletion(
    command,
    evidence,
    observeRoleCompletionPort(c.telemetry, c.ports.roles.completionPort(usage)),
  );
  if (complete.kind !== "recorded") blocked("sync-role-completion-conflict");
  const stored = c.ports.roles.result(a, a.attemptId);
  if (!stored) blocked("sync-role-completion-missing");
  return stored;
}

function registerSyncView(
  c: Context,
  a: ModelAssignment,
  approval: RoleApproval,
) {
  recorded(
    write(c, (tx) => {
      requireRun(tx, a);
      tx.expect("role-approval", [a.attemptId], approval);
      tx.insert("worktree", [a.worktree.id], a.worktree);
    }),
    "sync role view",
  );
  recorded(c.ports.roles.bindAssignment(a), "sync role assignment");
}

async function resolveConflict(
  c: Context,
  s: ReturnType<typeof syncState>,
  signal: AbortSignal,
) {
  const { f, repo, task, request, state } = s;
  const slot = state.conflictSlot;
  if (slot)
    return { kind: "wait", reason: "conflict-reservation-requires-inspection" };
  const decision = reserveConflictRole(
    {
      expectedVersion: f.run.version,
      assignmentId: randomUUID(),
      attemptId: randomUUID(),
      generation: 1,
    },
    request,
    state,
    c.ports.sync.checkLookup,
  );
  if (decision.kind !== "eligible")
    return { kind: "wait", reason: decision.reason };
  const { approval } = decision.reservation;
  const rules = assembleRoleGuidance(
    repo.session(),
    f.active.head,
    approval.files,
    "Use the committed conflict procedure and the approved pinned context.",
  );
  recorded(
    c.ports.sync.reserveConflict(decision, f.run.version),
    "pinned conflict attempt",
  );
  const a: ModelAssignment = {
    ...f.owner,
    id: approval.assignmentId,
    attemptId: approval.attemptId,
    sessionId: randomUUID(),
    generation: approval.generation,
    role: "conflict-resolution",
    actor: `resolver:${approval.attemptId}`,
    profileId: approval.profileId,
    requested: approval.settings,
    scope: { kind: "sync", previewId: approval.previewId },
    files: approval.files,
    worktree: worktree(
      f.owner,
      repo.worktreeRoot,
      approval.attemptId,
      f.head,
      approval.generation,
    ),
    input: approval.input,
    reviewId: null,
    toolPolicy: "restricted-v1",
  };
  registerSyncView(c, a, approval);
  const reservation = syncLaunch(c, a, approval);
  let dispatched = false;
  let refusedMovedTarget = false;
  const ports = {
    git: {
      branches: repo.target.branches.bind(repo.target),
      resolve: repo.target.resolve.bind(repo.target),
      history: repo.target.history.bind(repo.target),
      projectConflict(...args: Parameters<typeof repo.target.projectConflict>) {
        const view = allocateRoleView(c, reservation, "conflict-view");
        const projection = repo.target.projectConflict(
          args[0],
          args[1],
          args[2],
          view,
        );
        sealRoleView(c, reservation);
        return projection;
      },
    },
    effects: c.ports.effects.port,
    readEffect: c.ports.effects.facts,
    pinnedMainMoved: (error: unknown) => error instanceof PinnedMainMoved,
    readProcedure: async (path: string) =>
      readFile(new URL(`../../../../${path}`, import.meta.url), "utf8"),
    readConflictDecisions: (
      subject: Parameters<typeof readConflictDecisions>[1],
    ) => readConflictDecisions(c.store, subject),
    async transport(
      prepared: Parameters<
        Parameters<typeof startConflictRole>[2]["transport"]
      >[0],
      projection: Parameters<
        Parameters<typeof startConflictRole>[2]["transport"]
      >[1],
      abort?: AbortSignal,
    ) {
      recorded(
        write(c, (tx) => {
          requireRun(tx, a);
          requireCurrent(
            same(
              tx.get<EffectSlot>("effect", [reservation.id])?.reservation,
              reservation,
            ),
          );
          tx.insert("prepared-conflict", [reservation.id], prepared);
        }),
        "prepared conflict wire context",
      );
      const dispatch = codexConflictTransport(
        {
          start: (req, signal) =>
            codex(
              c,
              { request: req, reservation },
              (binding) => syncThread(req, binding),
              true,
              () => {
                refusedMovedTarget = !!repo.target.advancedMain(
                  task,
                  approval.binding,
                );
              },
            ).start(req, signal),
        },
        {
          rules,
          maxPromptBytes: 512 * 1024,
        },
      );
      dispatched = true;
      const sdk = await c.telemetry.observe(
        "model",
        {
          runId: a.runId,
          assignmentId: a.id,
          attemptId: a.attemptId,
          category: "sync",
        },
        () => dispatch(prepared, projection, abort),
      );
      await recordRuntimeStop(c, reservation, sdk);
      return sdk;
    },
  };
  const started = await startConflictRole(
    effectCommand(c, reservation),
    task,
    ports,
    signal,
  );
  if (started.kind !== "dispatched") {
    if (
      started.kind === "not-dispatched" &&
      !dispatched &&
      !signal.aborted &&
      (await settleUnstartedSyncRole(c, s, reservation))
    )
      return { kind: "wait", reason: "sync-target-moved-again" };
    if (!dispatched) await refuseRoleView(c, reservation);
    return {
      kind: "wait",
      reason: "reason" in started ? started.reason : started.kind,
    };
  }
  const sdk = started.observation;
  if (sdk.exit !== "stopped") {
    if (
      refusedMovedTarget &&
      sdk.kind === "not-started" &&
      sdk.reason === "reservation-used" &&
      !signal.aborted &&
      (await settleUnstartedSyncRole(c, s, reservation))
    )
      return { kind: "wait", reason: "sync-target-moved-again" };
    if (sdk.exit === "not-started") await refuseRoleView(c, reservation, sdk);
    if (sdk.exit === "unknown")
      await settleSyncRole(c, reservation, sdk, {
        kind: "uncertain",
        reason: "conflict-runtime-unverified",
      });
    return { kind: "wait", reason: "conflict-runtime-unverified" };
  }
  return deliverStoppedConflict(
    c,
    s,
    reservation,
    started.prepared,
    sdk,
    decision.reservation,
    signal,
  );
}

export function restorableConflict(c: Context, reservation: EffectReservation) {
  return (
    reservation.target.kind === "model" &&
    reservation.target.assignment.role === "conflict-resolution" &&
    c.store.read((tx) => tx.get("runtime-stop", [reservation.id]) !== null)
  );
}

async function restoreConflict(
  c: Context,
  s: ReturnType<typeof syncState>,
  signal: AbortSignal,
) {
  const attempt = s.state.conflictSlot?.reservation;
  if (!attempt)
    return { kind: "wait", reason: "conflict-reservation-requires-inspection" };
  const a = attempt.approval;
  const slot = c.ports.effects.active([a.owner.runId, "model", a.attemptId]);
  if (
    slot?.reservation.target.kind !== "model" ||
    !restorableConflict(c, slot.reservation)
  )
    return { kind: "wait", reason: "conflict-reservation-requires-inspection" };
  const reservation = { ...slot.reservation, target: slot.reservation.target };
  const prepared = c.store.read((tx) =>
    tx.get<Parameters<typeof inspectStoppedConflict>[0]>("prepared-conflict", [
      reservation.id,
    ]),
  );
  const sdk = await stoppedConflictReader(c.store, s.f.owner)(reservation.id);
  if (!prepared || !sdk)
    return { kind: "wait", reason: "conflict-stop-unverified" };
  return deliverStoppedConflict(
    c,
    s,
    reservation,
    prepared,
    sdk,
    attempt,
    signal,
  );
}

async function deliverStoppedConflict(
  c: Context,
  s: ReturnType<typeof syncState>,
  reservation: RoleAdmission["reservation"],
  prepared: Parameters<typeof inspectStoppedConflict>[0],
  sdk: CodexObservation,
  attempt: NonNullable<SyncFacts["conflictSlot"]>["reservation"],
  signal: AbortSignal,
) {
  const { f, repo, task } = s;
  const a = reservation.target.assignment;
  const approval = attempt.approval;
  const ports = {
    git: repo.target,
    effects: c.ports.effects.port,
    readEffect: c.ports.effects.facts,
  };
  const previous = c.ports.roles.result(f.owner, a.attemptId);
  const stoppedReader = stoppedConflictReader(c.store, f.owner);
  const outcome = await inspectStoppedConflict(
    prepared,
    task,
    stoppedReader,
    ports,
  );
  if (outcome.kind === "resolution-observed") {
    const observed = outcome.observation;
    const completion =
      previous ??
      (await settleSyncRole(
        c,
        reservation,
        sdk,
        {
          kind: "resolution",
          tree: observed.tree,
          changedPaths: observed.changedPaths,
          unresolvedPaths: observed.unresolvedPaths,
        },
        observed.observationId,
      ));
    if (!(await subscribed(c, "candidate", completion, signal)))
      return { kind: "wait", reason: "resolution-subscriber-pending" };
    const r = decideResolution(observed, {
      branch: repo.target.branches(task),
      observation: observed,
      effect: c.ports.effects.effect(reservation.id),
      completion,
      assignment: { assignmentId: a.id, worker: a.actor, reservation: attempt },
    });
    if (outcome.obsolete || r.kind !== "prepare-checks") {
      const replacement = repo.target.advancedMain(task, approval.binding);
      if (
        replacement &&
        (outcome.obsolete || (r.kind === "paused" && r.reason === "stale-refs"))
      ) {
        recorded(
          recordObsoleteConflictResolution(
            c.store,
            c.epoch,
            f.owner,
            attempt,
            completion,
            observed,
            replacement,
          ),
          "obsolete conflict resolution",
        );
        await retireRoleArtifacts(c, reservation);
        return { kind: "wait", reason: "sync-target-moved-again" };
      }
      return {
        kind: "wait",
        reason: r.kind === "prepare-checks" ? "stale-refs" : r.reason,
      };
    }
    saveSyncCandidate(c, r.candidate, observed);
    await retireRoleArtifacts(c, reservation);
    return advanced;
  }
  const completion =
    previous ??
    (await settleSyncRole(c, reservation, sdk, {
      kind: "failed",
      reason: outcome.kind,
    }));
  const stop = {
    reservationId: reservation.id,
    attemptId: a.attemptId,
    observationId: completion.evidence.observation.observationId,
  };
  const current = {
    owner: f.owner,
    binding: approval.binding,
    expectedVersion: c.run().version,
    eventId: randomUUID(),
    stop,
  };
  if (outcome.kind === "hold-for-owner") {
    const { question } = outcome;
    recorded(
      recordConflictOwnerHold(c.store, c.epoch, {
        ...current,
        reason: "resolver-question",
        question: {
          text: question.question,
          consequences: question.consequence,
          recommendation: question.recommendation,
        },
      }),
      "resolver owner question",
    );
  } else if (await stoppedReader(reservation.id)) {
    recorded(
      recordConflictOwnerHold(c.store, c.epoch, {
        ...current,
        reason: "resolution-unverified",
        question: null,
      }),
      "unverified resolution hold",
    );
  }
  await retireRoleArtifacts(c, reservation);
  return { kind: "wait", reason: outcome.kind };
}

export async function reviewSync(
  c: Context,
  inputs: ReturnType<typeof facts>,
  signal: AbortSignal,
) {
  const s = syncState(c, inputs);
  const { f, repo, request, purpose, state } = s;
  const candidate = state.candidate;
  if (!candidate) blocked("sync-review-candidate-unverified");
  let approval = state.reviewSlot;
  let completed =
    approval && c.ports.roles.result(f.owner, approval.assignment.attemptId);
  if (!approval) {
    const attemptId = randomUUID();
    const a: ModelAssignment = {
      ...f.owner,
      id: randomUUID(),
      attemptId,
      sessionId: randomUUID(),
      role: "reviewer",
      actor: `reviewer:${attemptId}`,
      generation: 1,
      profileId: f.active.profile.id,
      requested: f.active.profile.roles.reviewer,
      scope: { kind: "stage" },
      files: [],
      worktree: {
        ...worktree(f.owner, repo.worktreeRoot, attemptId, f.head, 1),
        access: "read",
      },
      input: candidate.tree,
      reviewId: randomUUID(),
      reviewSubject: {
        worker: candidate.resolution?.worker ?? c.operator,
        ref: candidate.taskRef,
        head: candidate.taskHead,
        claimId: null,
        generation: null,
        workerAttemptId: null,
      },
      toolPolicy: "restricted-v1",
    };
    const decision = decideSyncReview(
      {
        request,
        purpose,
        expectedVersion: f.run.version,
        assignment: a,
      },
      state,
      c.ports.sync.checkLookup,
    );
    if (decision.kind !== "eligible")
      return { kind: "wait", reason: decision.reason };
    const decisions = stageReviewDecisions(
      readStageReviewContext(c.store, f.owner, f.run.version, c.operator),
      f.owner,
      f.run.version,
      f.active.plan.cards.map(({ id }) => id),
    );
    if (!decisions) blocked("stage-context-unavailable");
    const rules = assembleRoleGuidance(
      repo.session(),
      f.active.head,
      f.active.plan.cards.flatMap(({ allowedFiles }) => allowedFiles),
      "Review the exact checked tree independently. Report all material or advisory findings separately.",
    );
    recorded(c.ports.sync.reserveReview(decision), "independent sync review");
    approval = decision.approval;
    registerSyncView(c, a, approval);
    const reservation = syncLaunch(c, a, approval);
    const view = allocateRoleView(c, reservation, "candidate");
    const directory = repo.adapter.materialize(a.input, view);
    sealRoleView(c, reservation);
    const roleRequest: CodexRoleRequest = {
      reservationId: reservation.id,
      assignment: a,
      projection: { directory, object: a.input, access: "read" },
      profile: {
        id: a.profileId,
        timeoutMs: f.active.profile.limits.timeoutSeconds * 1_000,
        maxOutputBytes: f.active.profile.limits.outputBytes,
        maxPromptBytes: 512 * 1024,
      },
      rules,
      task: JSON.stringify({
        assignment: {
          id: a.id,
          role: a.role,
          attemptId: a.attemptId,
          sessionId: a.sessionId,
        },
        card: null,
        goal: f.active.plan.goal,
        constraints: f.active.plan.constraints,
        acceptance: f.active.plan.acceptance,
        decisions,
        purpose,
        parents: s.synced?.parents ?? [
          request.branch.taskHead,
          request.branch.mainTip,
        ],
        ...(s.refreshedPin
          ? {
              currentTarget: {
                taskHead: s.branches.taskHead,
                mainTip: s.branches.mainTip,
              },
            }
          : {}),
        checkReceipts: approval.checkRecords.map(
          ({ execution }) => execution.receipt,
        ),
        coverage: f.chain,
        change: reviewChange(repo, a, f.active.head),
      }),
    };
    let refusedMovedTarget = false;
    const adapter = codex(
      c,
      { request: roleRequest, reservation },
      (binding) => syncThread(roleRequest, binding),
      false,
      () => {
        refusedMovedTarget = !!repo.target.advancedMain(
          s.task,
          decision.approval.binding,
        );
      },
    );
    const sdk = await c.telemetry.observe(
      "model",
      {
        runId: a.runId,
        assignmentId: a.id,
        attemptId: a.attemptId,
        category: "sync",
      },
      () => adapter.start(roleRequest, signal),
    );
    if (sdk.exit === "not-started") {
      if (
        refusedMovedTarget &&
        sdk.kind === "not-started" &&
        sdk.reason === "reservation-used" &&
        !signal.aborted &&
        (await settleUnstartedSyncRole(c, s, reservation))
      )
        return { kind: "wait", reason: "sync-target-moved-again" };
      await refuseRoleView(c, reservation, sdk);
      blocked("sync-review-start-refused");
    }
    await recordRuntimeStop(c, reservation, sdk);
    const result =
      sdk.kind === "completed" &&
      sdk.output.kind === "review" &&
      sdk.exit === "stopped" &&
      same(s.repo.target.branches(s.task), s.branches)
        ? {
            kind: "review" as const,
            submission: {
              reviewId: a.reviewId,
              reviewer: a.actor,
              ref: candidate.taskRef,
              tree: a.input,
              findings: sdk.output.findings,
            },
          }
        : {
            kind:
              sdk.exit === "stopped"
                ? ("failed" as const)
                : ("uncertain" as const),
            reason: "sync-review-output-unverified",
          };
    completed = await settleSyncRole(c, reservation, sdk, result);
    await retireRoleArtifacts(c, reservation);
  }
  if (!completed || completed.state !== "review-evidence")
    return { kind: "wait", reason: "sync-review-needs-owner" };
  if (!(await subscribed(c, "review", completed, signal)))
    return { kind: "wait", reason: "sync-review-subscriber-pending" };
  if (!same(repo.target.branches(s.task), s.branches))
    blocked("sync-review-input-stale");
  const id = approval.assignment.reviewId!;
  const version = c.run().version;
  const effect = c.ports.effects.effect(completed.expected.reservation.id);
  const result = await recordSyncReview(
    { expectedVersion: version, reviewId: id },
    {
      version,
      approval,
      completion: completed,
      effect,
      previous: c.store.read((tx) => tx.get("sync-review", [id])),
    },
    c.ports.sync.review,
  );
  if (result.kind !== "recorded" && result.kind !== "duplicate")
    blocked(result.reason);
  return advanced;
}

export async function incorporateSync(
  c: Context,
  inputs: ReturnType<typeof facts>,
) {
  const s = syncState(c, inputs);
  const { f, request, state, task, repo, review } = s;
  if (!state.candidate || !state.checks || !review || s.synced)
    blocked("sync-incorporation-evidence-unverified");
  const signed = signature(f, "Sync approved local main into task");
  const prepared = repo.target.prepare(
    task,
    request.branch,
    state.candidate.tree,
    signed,
  );
  const reservationId = randomUUID();
  const reserved = await reserveSyncCommit(
    {
      ...request,
      expectedVersion: f.run.version,
      reservationId,
      candidate: state.candidate,
      commit: prepared.update.commit,
      checkBindings: state.checks.bindings,
      reviewId: review.id,
    },
    {
      ...state,
      review,
      effectSlot: c.ports.effects.active([
        f.owner.repository,
        "ref-update",
        task.ref,
        f.head,
      ]),
    },
    c.ports.sync.checkLookup,
    c.ports.sync.commit,
  );
  if (reserved.kind !== "reserved")
    return { kind: "wait", reason: reserved.reason };
  const slot = c.ports.effects.effect(reservationId);
  if (!slot) blocked("sync-incorporation-reservation-unverified");
  const started = await c.telemetry.observe(
    "git",
    { runId: f.owner.runId, attemptId: slot.reservation.id, category: "sync" },
    () =>
      startTargetSync(effectCommand(c, slot.reservation), task, signed, {
        git: repo.target,
        effects: c.ports.effects.port,
        readEffect: c.ports.effects.facts,
        now: Date.now,
      }),
  );
  const stale = { kind: "wait", reason: "sync-target-moved-again" } as const;
  if (started.kind === "verified-absent") return stale;
  if (started.kind !== "executed" && started.kind !== "stopped-absent")
    return {
      kind: "wait",
      reason: "reason" in started ? started.reason : "sync-effect-uncertain",
    };
  recorded(
    write(c, (tx) => {
      requireRun(tx, f.owner);
      const current = tx.get<EffectSlot>("effect", [reservationId]);
      requireCurrent(
        current?.state === "executing" &&
          same(current.reservation, slot.reservation),
      );
      if (started.kind === "stopped-absent") {
        const active = holds(tx, f.owner);
        requireCurrent(
          tx.get("effect-start", [reservationId]) === started.startedVersion &&
            slot.reservation.target.kind === "sync" &&
            same(
              tx.get("sync-binding", f.scope),
              slot.reservation.target.binding,
            ) &&
            same(integrationCheckout(tx, f.owner, task.ref), task) &&
            same(active.ref, refEffectHold(slot.reservation, "executing")) &&
            active.checker === null,
        );
      }
      tx.insert(
        "sync-ref-writer-exited",
        [reservationId],
        started.kind === "stopped-absent"
          ? { ...started, reservation: slot.reservation }
          : slot.reservation,
      );
    }),
    "stopped sync writer evidence",
  );
  const recovered = await recoverRecordedTargetSync(c, slot.reservation);
  return started.kind === "stopped-absent" && recovered.kind === "advanced"
    ? stale
    : recovered;
}

export async function recoverRecordedTargetSync(
  c: Context,
  reservation: EffectReservation,
) {
  const { id, owner, target } = reservation;
  if (target.kind !== "sync") blocked("sync-reservation-unverified");
  const task = c.store.read((tx) =>
    integrationCheckout(tx, owner, target.update.ref),
  );
  if (!task) blocked("sync-checkout-unverified");
  const repo = git(c, owner);
  const exit = c.store.read((tx) => syncWriterExit(tx, reservation));
  if (!exit) return { kind: "wait", reason: "sync-effect-uncertain" };
  const settled = await reconcileTargetSync(id, task, {
    git: repo.target,
    ...(exit.kind === "stopped-absent"
      ? {
          mainAdvancedBeforeWrite: () =>
            repo.target.verifyStoppedMainAdvance(
              task,
              target.binding,
              exit.advance,
            ),
        }
      : {}),
    effects: c.ports.effects.port,
    readEffect: c.ports.effects.facts,
    writerStopped: (r) => same(r, reservation),
    observeEffect: c.ports.effects.observe,
    observeCommit: c.ports.sync.observeCommit,
    readSync: c.ports.sync.stored,
    head: c.ports.sync.head,
  });
  if (exit.kind === "stopped-absent" && settled.kind === "verified-absent")
    return advanced;
  if (settled.kind !== "recorded")
    return {
      kind: "wait",
      reason: "reason" in settled ? settled.reason : settled.kind,
    };
  advanceSyncBinding(
    c,
    settled.receipt.owner,
    settled.receipt.head,
    settled.receipt.parents[0],
  );
  return advanced;
}

function advanceSyncBinding(
  c: Context,
  owner: Owner,
  head: string,
  parent: string,
) {
  const binding = c.store.read((tx) =>
    tx.get<SyncBinding>("sync-binding", [owner.runId, owner.planRef]),
  );
  if (!binding) blocked("post-sync-binding-unverified");
  if (binding.taskHead === head) return;
  if (binding.taskHead !== parent) blocked("post-sync-binding-stale");
  recorded(
    c.ports.sync.observeBinding(owner, c.run().version, binding, {
      ...binding,
      taskHead: head,
    }),
    "observed synced branch",
  );
}

export async function verifySync(c: Context, inputs: ReturnType<typeof facts>) {
  const s = syncState(c, inputs);
  const result = await recordSyncedStageVerification(
    {
      request: s.request,
      expectedVersion: s.f.run.version,
      verificationId: randomUUID(),
      eventId: randomUUID(),
    },
    { ...s.state, review: s.review },
    c.ports.sync.checkLookup,
    c.ports.sync.verification,
  );
  if (result.kind !== "recorded")
    blocked(
      "reason" in result ? result.reason : "sync-verification-unverified",
    );
  return advanced;
}

export async function finishSync(
  c: Context,
  inputs: ReturnType<typeof facts>,
  action: "accept" | "ready",
  request: Request,
) {
  const s = syncState(c, inputs);
  const { f, task, repo } = s;
  const position = c.ports.sync.finish.verificationPosition?.(
    f.owner.runId,
    c.ref,
  );
  const record =
    position?.currentId &&
    c.ports.sync.finish.syncedVerification?.(position.currentId);
  const observed = repo.adapter.observeTask(task);
  if (
    !record ||
    record.verification.head !== observed.head ||
    record.verification.candidate !== observed.tree
  )
    blocked("synced-handoff-stale");
  const { verification } = record;
  let proof = f.authority;
  let acceptance = null;
  if (action === "accept") {
    if (
      position?.readyId !== verification.id ||
      required(request, "receipt") !== verification.id
    )
      throw new CliError(
        "untrusted-evidence",
        "Supply the current ready verification receipt.",
      );
    proof = newAuthority(c.operator);
    acceptance = {
      version: 1 as const,
      kind: "acceptance" as const,
      id: randomUUID(),
      planRef: c.ref,
      operator: c.operator,
      head: observed.head,
      verificationReceiptId: verification.id,
    };
    recorded(c.ports.recordAuthority(proof), "human confirmation");
    recorded(
      c.ports.ordinary.recordAcceptance(acceptance, proof),
      "human acceptance attestation",
    );
    recorded(
      recordAcceptanceTime(
        c.store,
        c.epoch,
        f.owner,
        f.run.version,
        acceptance,
        proof,
      ),
      "authenticated acceptance time",
    );
  }
  if (!same(repo.target.branches(task), s.branches))
    blocked("synced-handoff-stale");
  const result = await finishSyncedStage(
    {
      state: f.run.state,
      digest,
      authority: proof,
      planRef: c.ref,
      operator: c.operator,
      expectedVersion: f.run.version,
      observedHead: observed.head,
      observedTree: observed.tree,
      observedRef: observed.ref.replace(/^refs\/heads\//, ""),
      clean: true,
      phase: action === "ready" ? "verified" : "ready",
      action,
      verification,
      acceptance,
      eventId: randomUUID(),
    },
    { ...s.state, review: s.review },
    s.request,
    c.ports.sync.checkLookup,
    c.ports.sync.finish,
  );
  if (result.kind !== (action === "accept" ? "accepted" : "ready"))
    blocked("reason" in result ? result.reason : "synced-handoff-stale");
  if (result.kind === "ready") recordReadyTime(c, f.owner, verification.id);
  return { kind: result.kind, verification };
}
