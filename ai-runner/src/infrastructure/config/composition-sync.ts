import { observeRoleCompletionPort } from "../observability/ports.js";
import { holds } from "../sqlite/effects.js";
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
import type { SyncCheckRecord } from "../../domain/conflicts/checks.js";
import type {
  SyncBinding,
  ModelAssignment,
  Owner,
} from "../../domain/coordination/identity.js";
import { codexConflictTransport } from "../target-sync/codex.js";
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
  stoppedConflictReader,
} from "../sqlite/conflict-evidence.js";
import { readFile } from "node:fs/promises";
import type { OrdinaryTargetObservation } from "../../domain/coordination/ordinary-checks.js";
import { OfflineChecker, checkerProfileDigest } from "../checks/index.js";
import {
  newAuthority,
  integrationCheckout,
  recordAcceptanceTime,
} from "./store.js";
import { randomUUID } from "node:crypto";
import type {
  EffectReservation,
  EffectSlot,
} from "../../domain/coordination/effects.js";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import {
  decideRoleLaunch,
  recordRoleCompletion,
} from "../../domain/coordination/roles.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { RoleAdmission } from "../../interfaces/roles/index.js";
import { filesAt } from "../git/objects.js";
import { digest, requireRun } from "../sqlite/ledger.js";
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
  subscribed,
  write,
  privateDirectory,
} from "./execution.js";
import { git, worktree, effectCommand, signature } from "./composition-git.js";
import {
  reviewChange,
  codex,
  recordRuntimeStop,
  inventory,
} from "./composition-roles.js";

type SyncRequest = Parameters<typeof decideSyncPreview>[0];

type SyncFacts = Parameters<typeof decideSyncPreview>[1];

type SyncCandidate = SyncCheckSet["candidate"];

type ResolutionFacts = Parameters<typeof decideResolution>[1];

type SyncState = Parameters<typeof decideSyncReview>[1];

function syncState(c: Context) {
  const f = facts(c);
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
  const loaded = c.store.read((tx) => ({
    targetPin: tx.get<NonNullable<SyncFacts["targetPin"]>>(
      "target-pin",
      f.scope,
    ),
    preview: tx.get<Pick<SyncFacts, "preview" | "ancestors">>(
      "sync-preview-observation",
      f.scope,
    ),
    binding: tx.get<SyncBinding>("sync-binding", f.scope),
    candidate: tx.get<SyncCandidate>("sync-candidate", f.scope),
    resolution: tx.get<ResolutionFacts["observation"]>(
      "sync-resolution-observation",
      f.scope,
    ),
    count: tx.get<number>("conflict-count", [f.owner.runId]) ?? 0,
    conflictSlot: tx.get<NonNullable<SyncFacts["conflictSlot"]>>(
      "conflict-slot",
      [
        ...f.scope,
        tx.get<SyncBinding>("sync-binding", f.scope)?.previewId ?? "",
      ],
    ),
    observedSync: f.synced
      ? tx.get<NonNullable<SyncState["observedSync"]>>("sync-observed", [
          f.synced.reservationId,
        ])
      : null,
  }));
  const request: SyncRequest = {
    plan: { state: f.run.state, operator: c.operator, planRef: c.ref, digest },
    branch: {
      ...branches,
      taskHead: f.synced?.parents[0] ?? branches.taskHead,
    },
    links: f.chain,
    planTaskIntent: f.active.plan.goal,
    ...(loaded.targetPin ? { targetPinId: loaded.targetPin.id } : {}),
  };
  const purpose = f.synced ? ("post-sync" as const) : ("pre-sync" as const);
  const syncHead = f.synced
    ? c.ports.sync.stored(f.synced.reservationId)
    : null;
  const candidate =
    loaded.candidate && f.synced
      ? { ...loaded.candidate, taskHead: f.synced.head }
      : loaded.candidate;
  const gate = c.ports.sync.checkLookup.stageCheckGate(
    stageCheckKey({ owner: f.owner, phase: purpose }),
  );
  const receipts =
    gate?.current.flatMap(({ attemptId }) => {
      const record = c.ports.sync.checkLookup.syncCheck(attemptId);
      return record ? [record.execution.receipt] : [];
    }) ?? [];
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
  const reviewSlot = loaded.binding
    ? c.store.read((tx) =>
        tx.get<Extract<RoleApproval, { kind: "sync-review" }>>(
          "sync-review-slot",
          [...f.scope, purpose, f.synced?.id ?? loaded.binding!.previewId],
        ),
      )
    : null;
  const review = c.store.read((tx) => {
    const id = reviewSlot?.assignment.reviewId;
    if (!reviewSlot || !id || !gate) return null;
    const receipt = tx.get<SyncReviewRecord>("sync-review", [id]);
    const { assignment, stageReview } = reviewSlot;
    return receipt?.id === id &&
      reviewSlot.purpose === purpose &&
      reviewSlot.subjectId === (f.synced?.id ?? loaded.binding?.previewId) &&
      sameOwner(assignment, f.owner) &&
      same(reviewSlot.binding, loaded.binding) &&
      same(receipt.approval, reviewSlot) &&
      same(tx.get("role-approval", [assignment.attemptId]), reviewSlot) &&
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
    ...(loaded.observedSync ? { observedSync: loaded.observedSync } : {}),
  };
  return {
    f,
    repo,
    task,
    loaded,
    purpose,
    request,
    state,
    branches,
    review,
  };
}

export async function ensureTarget(
  c: Context,
  signal: AbortSignal,
  checkOrdinary: (
    target: OrdinaryTargetObservation,
  ) => Promise<{ kind: string; reason?: string }>,
) {
  let s = syncState(c);
  const { f, branches, repo, task } = s;
  if (f.synced) {
    advanceSyncBinding(c, f.owner, f.synced.head, f.synced.parents[0]);
    return checkSync(c, syncState(c), signal);
  }
  if (s.loaded.candidate) return checkSync(c, s, signal);
  if (s.state.conflictSlot) return restoreConflict(c, s, signal);
  const prior = s.state.targetPin?.mainTip ?? f.active.profile.target.mainTip;
  if (branches.mainTip !== prior) {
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
  }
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
      !gate?.current.some(({ recipeId }) => recipeId === entry.recipeId),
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
  recorded(
    c.ports.sync.reserveCheck(decision),
    "pinned sync check reservation",
  );
  recorded(
    c.ports.sync.startCheck(attempt, c.run().version),
    "pinned sync check start",
  );
  const readStart = (owner: Owner, id: string) =>
    c.store.read((tx) => {
      const running = tx.get<number>("sync-check-start", [id]);
      const current = requireRun(tx, owner);
      const reserved = c.ports.sync.checkLookup.checkReservation(id);
      const active = holds(tx, owner);
      const profile = current.state.history.at(-1)?.profile;
      const binding = tx.get<SyncBinding>("sync-binding", f.scope);
      if (
        !running ||
        !reserved ||
        !same(reserved.subject.binding, binding) ||
        !sameOwner(reserved.subject.owner, owner) ||
        active.role !== "none" ||
        active.checker?.attemptId !== id ||
        active.checker.generation !== running ||
        !profile ||
        !same(profile.checker, reserved.checker) ||
        !same(repo.target.branches(s.task), s.branches)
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
  const start = readStart(f.owner, attempt.id);
  if (!start) blocked("sync-check-start-unverified");
  const checker = new OfflineChecker({
    dockerExecutable: c.runtime.dockerExecutable,
    dockerSocket: c.runtime.dockerSocket,
    harnesses: [c.runtime.harness],
    authority: { readStart },
  });
  const result = await c.telemetry.observe(
    "check",
    { runId: f.owner.runId, attemptId: attempt.id, category: "sync" },
    () =>
      checker.run(
        {
          attempt,
          profile: f.active.profile,
          effect: start.start,
          candidate: [...filesAt(repo.session(), attempt.subject.tree)].map(
            ([path, file]) => ({ path, ...file }),
          ),
        },
        signal,
      ),
  );
  recorded(
    write(c, (tx) => {
      requireRun(tx, f.owner);
      tx.insert("checker-diagnostics", [...f.scope, attempt.id], result);
    }),
    "sync checker outcome",
  );
  if (
    result.kind !== "observed" ||
    result.cleanup === "uncertain" ||
    !same(repo.target.branches(s.task), s.branches)
  )
    blocked("sync-check-observation-unverified");
  const execution: SyncCheckRecord["execution"] = {
    id: randomUUID(),
    attemptId: attempt.id,
    subject: attempt.subject,
    startedVersion: start.start.startedVersion,
    observedVersion: c.run().version,
    receipt: result.receipt,
  };
  recorded(c.ports.sync.observeCheck(execution), "sync checker observation");
  const settled = await recordSyncCheck(
    {
      attemptId: attempt.id,
      observationId: execution.id,
      expectedVersion: c.run().version,
    },
    {
      attempt: c.ports.sync.checkLookup.checkReservation(attempt.id),
      execution: c.store.read((tx) =>
        tx.get("sync-check-execution", [execution.id]),
      ),
      version: c.run().version,
      previous: c.ports.sync.checkLookup.syncCheck(attempt.id),
      stageCheckGate: c.ports.sync.checkLookup.stageCheckGate(
        stageCheckKey(attempt.subject),
      ),
    },
    c.ports.sync.check,
  );
  if (settled.kind !== "recorded") blocked("sync-check-settlement-unverified");
  return advanced;
}

function syncLaunch(
  c: Context,
  a: ModelAssignment,
  approval: Extract<RoleApproval, { kind: "conflict" | "sync-review" }>,
) {
  const f = facts(c);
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
  const usage = await inventory(c, a, sdk);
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
  privateDirectory(a.worktree.path);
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
  const ports = {
    git: repo.target,
    effects: c.ports.effects.port,
    readEffect: c.ports.effects.facts,
    readProcedure: async (path: string) =>
      readFile(new URL(`../../../../${path}`, import.meta.url), "utf8"),
    readConflictDecisions: async (
      subject: Parameters<
        Parameters<typeof startConflictRole>[2]["readConflictDecisions"]
      >[0],
    ) => ({
      kind: "verified" as const,
      subject,
      clarifications: c.store
        .read((tx) =>
          tx.all<{
            id: string;
            kind: "execution-question-answered";
            runId: string;
            planRef: string;
            repository: string;
            evidence: {
              id: string;
              generation: number;
              affectedCards: string[];
              text: string;
              askedAt: string;
              answer: { text: string; kind: "clarification"; at: string };
            };
          }>("event", [f.owner.runId]),
        )
        .filter(
          (event) =>
            event.planRef === c.ref &&
            event.kind === "execution-question-answered",
        )
        .map((event) => ({
          runId: f.owner.runId,
          planRef: c.ref,
          operator: c.operator,
          eventId: event.id,
          question: event.evidence,
          event,
        })),
    }),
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
            ).start(req, signal),
        },
        {
          rules:
            "Use the committed conflict procedure and the approved pinned context.",
          maxPromptBytes: 512 * 1024,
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
        () => dispatch(prepared, projection, abort),
      );
      recordRuntimeStop(c, reservation, sdk);
      return sdk;
    },
  };
  const started = await startConflictRole(
    effectCommand(c, reservation),
    task,
    ports,
    signal,
  );
  if (started.kind !== "dispatched")
    return {
      kind: "wait",
      reason: "reason" in started ? started.reason : started.kind,
    };
  const sdk = started.observation;
  if (sdk.exit !== "stopped") {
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
    if (r.kind !== "prepare-checks") return { kind: "wait", reason: r.reason };
    saveSyncCandidate(c, r.candidate, observed);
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
  return { kind: "wait", reason: outcome.kind };
}

export async function reviewSync(c: Context, signal: AbortSignal) {
  const s = syncState(c);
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
    recorded(c.ports.sync.reserveReview(decision), "independent sync review");
    approval = decision.approval;
    registerSyncView(c, a, approval);
    const reservation = syncLaunch(c, a, approval);
    const directory = repo.adapter.materialize(a.input);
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
      rules:
        "Review the exact checked tree independently. Report all material or advisory findings separately.",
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
        purpose,
        parents: [request.branch.taskHead, request.branch.mainTip],
        checkReceipts: approval.checkRecords.map(
          ({ execution }) => execution.receipt,
        ),
        coverage: f.chain,
        change: reviewChange(repo, a, f.active.head),
      }),
    };
    const adapter = codex(c, { request: roleRequest, reservation }, (binding) =>
      syncThread(roleRequest, binding),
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
    if (sdk.exit === "not-started") blocked("sync-review-start-refused");
    recordRuntimeStop(c, reservation, sdk);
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
    if (sdk.artifacts && sdk.exit === "stopped")
      await adapter.release(sdk.artifacts, "durably-recorded");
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

export async function incorporateSync(c: Context) {
  const s = syncState(c);
  const { f, request, state, task, repo, review } = s;
  if (!state.candidate || !state.checks || !review || f.synced)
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
      }),
  );
  if (started.kind !== "executed")
    return { kind: "wait", reason: started.reason };
  recorded(
    write(c, (tx) => {
      requireRun(tx, f.owner);
      const current = tx.get<EffectSlot>("effect", [reservationId]);
      requireCurrent(
        current?.state === "executing" &&
          same(current.reservation, slot.reservation),
      );
      tx.insert("sync-ref-writer-exited", [reservationId], slot.reservation);
    }),
    "stopped sync writer evidence",
  );
  return recoverRecordedTargetSync(c, slot.reservation);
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
  const settled = await reconcileTargetSync(id, task, {
    git: repo.target,
    effects: c.ports.effects.port,
    readEffect: c.ports.effects.facts,
    writerStopped: (r) =>
      c.store.read((tx) => same(tx.get("sync-ref-writer-exited", [id]), r)),
    observeEffect: c.ports.effects.observe,
    observeCommit: c.ports.sync.observeCommit,
    readSync: c.ports.sync.stored,
    head: c.ports.sync.head,
  });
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

export async function verifySync(c: Context) {
  const s = syncState(c);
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
  action: "accept" | "ready",
  request: Request,
) {
  const s = syncState(c);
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
  return { kind: result.kind, verification };
}
