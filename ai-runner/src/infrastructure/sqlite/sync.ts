import { releaseRetainedReview } from "./worktree-release.js";
import {
  checkBinding,
  executionMatches,
  retireUndispatchedSyncCheck,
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
  type SyncCheckSet,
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
  matchesSyncedHeadPin,
  refreshedSyncStageCandidate,
  reserveConflictRole,
} from "../../domain/conflicts/sync.js";
import { budgetStatus } from "../../domain/delivery/limits.js";
import {
  sameTargetBranches,
  type TargetBranches,
  type TargetPin,
} from "../../domain/conflicts/target.js";
import {
  gitObject,
  same,
  sameOwner,
  validVersion,
  type Owner,
  type SyncBinding,
} from "../../domain/coordination/identity.js";
import {
  effectKey,
  type EffectReservation,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import type { SyncReviewApproval } from "../../domain/coordination/roles.js";
import type { SyncWriterMainAdvance } from "../../interfaces/target-sync/commit.js";
import type { OfflineCheckResult } from "../checks/index.js";
import { reserveAttempt } from "./attempts.js";
import { effectSlot, holds, reserveEffect, updateHolds } from "./effects.js";
import {
  authority,
  bump,
  currentRun,
  digest,
  managedRun,
  requireApproval,
  requireRun,
  requireSupervisor,
  runEvent,
  runOwner,
  uniqueEvidence,
  verdict,
  writeRun,
  type Reader,
  type Supervisor,
} from "./ledger.js";
import {
  comparePosition,
  recordVerification,
  retireOrdinaryHandoff,
  retireVerification,
  verificationPosition,
} from "./ordinary.js";
import {
  Conflict,
  requireCurrent,
  type Storage,
  type Transaction,
} from "./storage.js";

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

type CheckDispatch = Readonly<{
  supervisor: Supervisor;
  state: "pending" | "authorized" | "retired";
}>;
type StoppedSyncCheck = Readonly<{
  attempt: SyncCheckAttempt;
  generation: number | null;
  diagnostic?: BlockedCheck;
  supervisor: Supervisor;
}>;
type CheckRetirementTarget = Readonly<{
  observed: TargetBranches;
  advancement: Pin["expected"]["advancement"];
}>;
type ObservedCheck = Extract<OfflineCheckResult, { kind: "observed" }>;
type BlockedCheck = Extract<OfflineCheckResult, { kind: "blocked" }>;

function diagnosticMatchesExecution(
  diagnostic: ObservedCheck,
  execution: SyncCheckRecord["execution"],
) {
  return (
    diagnostic.kind === "observed" &&
    diagnostic.cleanup === "confirmed" &&
    same(diagnostic.receipt, execution.receipt)
  );
}

function saveCheckExecution(
  tx: Transaction,
  execution: SyncCheckRecord["execution"],
  durationMs?: number,
) {
  uniqueEvidence(tx, "sync-check-execution", execution.id, execution);
  if (durationMs !== undefined) {
    requireCurrent(Number.isSafeInteger(durationMs) && durationMs >= 0);
    tx.insert(
      "checker-measurement",
      [...scope(execution.subject.owner), execution.attemptId],
      { receiptId: execution.receipt.id, durationMs },
    );
  }
}

function pendingCheckDispatch(
  tx: Reader,
  supervisor: Supervisor,
  attempt: SyncCheckAttempt,
  generation: number | null,
  version: number,
) {
  const { owner, binding } = attempt.subject;
  const run = requireRun(tx, owner, version);
  const profile = run.state.history.at(-1)?.profile;
  const key = stageCheckKey(attempt.subject);
  const gate = tx.get<StageCheckGate>("stage-gate", key);
  const active = holds(tx, owner);
  requireCurrent(
    owner.runId === supervisor.runId &&
      run.phase !== "accepted" &&
      currentExecutionHead(tx, owner, run) === binding.taskHead &&
      same(profile?.checker, attempt.checker) &&
      profile?.checks.some((recipe) => same(recipe, attempt.recipe)) &&
      gate &&
      same(gate.subject, attempt.subject) &&
      gate.pending.some((entry) => same(entry, attempt)) &&
      active.role === "none" &&
      active.ref?.state !== "executing" &&
      active.ref?.state !== "uncertain" &&
      same(
        active.checker,
        generation === null
          ? null
          : { attemptId: attempt.id, generation, state: "executing" },
      ),
  );
  tx.expect("sync-binding", scope(owner), binding);
  tx.expect("sync-check-attempt", [attempt.id], attempt);
  tx.expect("sync-check-start", [attempt.id], generation);
  tx.expect("sync-check-dispatch", [attempt.id], {
    supervisor,
    state: "pending",
  } satisfies CheckDispatch);
  return { run, key, gate };
}

function pendingSyncChecks(tx: Reader, owner: Owner) {
  return (["pre-sync", "post-sync"] as const).flatMap(
    (phase) =>
      tx.get<StageCheckGate>("stage-gate", stageCheckKey({ owner, phase }))
        ?.pending ?? [],
  );
}

// A missing stage index cannot establish absence of a retained attempt.
export function syncCheckNeedsReconciliation(tx: Reader, owner: Owner) {
  return (
    pendingSyncChecks(tx, owner).length > 0 ||
    tx
      .all<SyncCheckAttempt>("sync-check-attempt")
      .some(
        ({ id, subject }) =>
          sameOwner(subject.owner, owner) &&
          !tx.get("sync-check", [id]) &&
          tx.get<CheckDispatch>("sync-check-dispatch", [id])?.state !==
            "retired",
      )
  );
}

function checkSubjectMatches(tx: Reader, attempt: SyncCheckAttempt) {
  const { owner, binding, tree, sourceId, generation, phase } = attempt.subject;
  const candidate = tx.get<SyncCheckSet["candidate"]>(
    "sync-candidate",
    scope(owner),
  );
  if (
    !candidate ||
    !sameOwner(candidate.owner, owner) ||
    !sameTargetBranches(candidate, {
      ...binding,
      taskHead: candidate.taskHead,
    }) ||
    candidate.previewId !== binding.previewId ||
    candidate.targetPinId !== binding.targetPinId ||
    candidate.tree !== tree
  )
    return false;
  if (phase === "pre-sync")
    return (
      candidate.taskHead === binding.taskHead &&
      sourceId === candidate.previewId &&
      generation ===
        (candidate.resolution?.recordedVersion ?? candidate.previewVersion)
    );
  const merged = tx.get<Head["receipt"]>("sync-head-current", scope(owner));
  if (
    phase !== "post-sync" ||
    !merged ||
    merged.head !== binding.taskHead ||
    merged.taskRef !== binding.taskRef ||
    merged.candidate !== tree ||
    !sameOwner(merged.owner, owner) ||
    !same(merged, tx.get("sync-head-by-effect", [merged.reservationId]))
  )
    return false;
  if (merged.parents[1] === binding.mainTip)
    return (
      merged.id === sourceId &&
      merged.recordedVersion === generation &&
      merged.parents[0] === candidate.taskHead &&
      merged.targetPinId === binding.targetPinId
    );
  const pin = tx.get<TargetPin>("target-pin", scope(owner));
  return (
    sourceId === pin?.id &&
    generation === candidate.previewVersion &&
    same(
      candidate,
      refreshedSyncStageCandidate(
        storedSync(tx, merged.reservationId),
        pin,
        generation,
      ),
    )
  );
}

function undispatchedCheck(tx: Reader, owner: Owner, version: number) {
  const run = requireRun(tx, owner, version);
  const scopeKey = scope(owner);
  const [attempt, ...others] = pendingSyncChecks(tx, owner);
  requireCurrent(
    attempt && others.length === 0 && sameOwner(attempt.subject.owner, owner),
  );
  const { binding } = attempt.subject;
  const key = [attempt.id];
  const dispatch = tx.get<CheckDispatch>("sync-check-dispatch", key);
  const generation = tx.get<number>("sync-check-start", key);
  const profile = run.state.history.at(-1)?.profile;
  const pin = tx.get<TargetPin>("target-pin", scopeKey);
  const active = holds(tx, owner);
  const evidenceKey = [...scopeKey, attempt.id];
  requireCurrent(
    profile?.sync.policy === "merge-pinned-main" &&
      binding.repository === owner.repository &&
      binding.taskRef === `refs/heads/${profile.target.branch}` &&
      binding.mainRef === "refs/heads/main" &&
      (pin
        ? binding.targetPinId === pin.id &&
          binding.mainTip === pin.mainTip &&
          binding.taskRef === pin.taskRef &&
          binding.mainRef === pin.mainRef &&
          sameOwner(pin.owner, owner) &&
          same(pin, tx.get("target-pin-history", [pin.id]))
        : binding.targetPinId === null &&
          binding.mainTip === profile.target.mainTip) &&
      dispatch?.state === "pending" &&
      dispatch.supervisor?.runId === owner.runId &&
      typeof dispatch.supervisor.token === "string" &&
      dispatch.supervisor.token.length > 0 &&
      validVersion(attempt.expectedVersion) &&
      attempt.reservedVersion === attempt.expectedVersion + 1 &&
      attempt.reservedVersion <= version &&
      (generation === null ||
        (validVersion(generation) &&
          generation > attempt.reservedVersion &&
          generation <= version)) &&
      checkSubjectMatches(tx, attempt) &&
      (active.ref === null ||
        active.ref.state === "observed" ||
        active.ref.state === "verified-absent") &&
      !tx
        .all<SyncCheckRecord["execution"]>("sync-check-execution")
        .some(({ attemptId }) => attemptId === attempt.id) &&
      !tx.all("commit-intent", scopeKey).length,
  );
  tx.expect("attempt", key, { owner, type: "sync-check" });
  tx.expect("sync-check", key, null);
  const diagnostic = tx.get<BlockedCheck>("checker-diagnostics", evidenceKey);
  // These results can come from the read-only preflight. The exact pending
  // dispatch and executing hold independently establish that no check ran.
  requireCurrent(
    diagnostic === null ||
      (generation !== null &&
        (diagnostic.reason === "cancelled" ||
          diagnostic.reason === "timeout" ||
          diagnostic.reason === "image-unavailable") &&
        same(diagnostic, {
          kind: "blocked",
          reason: diagnostic.reason,
          cleanup: "not-needed",
          names: [],
          containers: [],
        })),
  );
  tx.expect("checker-measurement", evidenceKey, null);
  const held = pendingCheckDispatch(
    tx,
    dispatch.supervisor,
    attempt,
    generation,
    version,
  );
  requireCurrent(
    !held.gate.current.some(({ attemptId }) => attemptId === attempt.id) &&
      !held.gate.failures.some(({ attemptId }) => attemptId === attempt.id),
  );
  return {
    ...held,
    stopped: {
      attempt,
      generation,
      supervisor: dispatch.supervisor,
      ...(diagnostic !== null && { diagnostic }),
    },
  };
}

/** Called inside managed epoch acquisition while both process locks are held. */
export function captureStoppedSyncCheck(
  tx: Transaction,
  runId: string,
  previous: Supervisor | null,
) {
  const run = currentRun(tx, runId);
  if (!run || !managedRun(tx, runId)) return;
  let stopped: StoppedSyncCheck;
  try {
    ({ stopped } = undispatchedCheck(tx, runOwner(run), run.version));
  } catch (error) {
    if (error instanceof Conflict) return;
    throw error;
  }
  const checkpoint = tx.get<{ epochDigest: string; kind: string }>(
    "local-checkpoint",
    [runId],
  );
  const prior = stopped.supervisor;
  if (
    !same(previous, prior) &&
    (previous !== null ||
      checkpoint?.kind !== "checkpointed" ||
      checkpoint.epochDigest !== digest(prior.token))
  )
    return;
  const key = [stopped.attempt.id];
  if (!tx.get("sync-check-stopped-custody", key))
    tx.insert("sync-check-stopped-custody", key, stopped);
}

function validMainAdvancement(
  binding: TargetBranches,
  observed: TargetBranches,
  advancement: Pin["expected"]["advancement"],
) {
  return (
    gitObject.safeParse(observed.mainTip).success &&
    observed.mainTip !== binding.mainTip &&
    advancement.ancestry === "forward" &&
    advancement.from === binding.mainTip &&
    advancement.to === observed.mainTip
  );
}

function validUndispatchedDiagnostic(
  diagnostic: BlockedCheck,
  generation: number | null,
) {
  return (
    generation !== null &&
    diagnostic.kind === "blocked" &&
    diagnostic.reason === "unverified-start" &&
    diagnostic.cleanup === "not-needed" &&
    !diagnostic.containers.length &&
    !diagnostic.names.length
  );
}

function retirePendingCheck(
  tx: Transaction,
  held: ReturnType<typeof pendingCheckDispatch>,
  stopped: StoppedSyncCheck,
  target: CheckRetirementTarget,
  diagnostic?: BlockedCheck,
  retiredBy?: Supervisor,
) {
  const { run, key, gate } = held;
  const { attempt, generation, supervisor } = stopped;
  const { owner, binding } = attempt.subject;
  const { observed, advancement } = target;
  const next = retireUndispatchedSyncCheck(gate, attempt);
  requireCurrent(
    next &&
      validMainAdvancement(binding, observed, advancement) &&
      (!diagnostic || validUndispatchedDiagnostic(diagnostic, generation)) &&
      sameTargetBranches(binding, {
        ...observed,
        mainTip: binding.mainTip,
      }),
  );
  if (diagnostic)
    tx.insert("checker-diagnostics", [...scope(owner), attempt.id], diagnostic);
  tx.put("sync-check-dispatch", [attempt.id], {
    supervisor,
    state: "retired",
    generation,
    observed,
    advancement,
    ...(retiredBy && { retiredBy }),
  });
  tx.put("stage-gate", key, next);
  if (generation !== null) updateHolds(tx, owner, { checker: null });
  bump(tx, run);
}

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

type StoppedSyncAbsence = Readonly<{
  kind: "stopped-absent";
  reservation: EffectReservation;
  startedVersion: number;
  advance: SyncWriterMainAdvance;
}>;

function validSyncWriterMainAdvance(advance: SyncWriterMainAdvance) {
  return (
    advance &&
    gitObject.safeParse(advance.observedMain).success &&
    (advance.rejectedMain === null ||
      gitObject.safeParse(advance.rejectedMain).success)
  );
}

export function syncWriterExit(tx: Reader, reservation: EffectReservation) {
  const { id, target } = reservation;
  if (
    target.kind !== "sync" ||
    // Older absence checkpoints retained the reservation alone. They cannot
    // establish the required lineage and must keep their hold.
    tx.get("sync-ref-writer-main-advanced", [id]) !== null
  )
    return null;
  const exit = tx.get<EffectReservation | StoppedSyncAbsence>(
    "sync-ref-writer-exited",
    [id],
  );
  if (same(exit, reservation)) return { kind: "executed" } as const;
  if (
    !exit ||
    typeof exit !== "object" ||
    !("kind" in exit) ||
    exit.kind !== "stopped-absent"
  )
    return null;
  const { advance } = exit;
  return same(exit.reservation, reservation) &&
    Number.isSafeInteger(exit.startedVersion) &&
    tx.get("effect-start", [id]) === exit.startedVersion &&
    validSyncWriterMainAdvance(advance)
    ? exit
    : null;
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

/** Choose the exact stage review subject using live refs for execution and
 * the persisted binding for a read-only checkpoint. */
export function readCurrentSyncReview(
  tx: Reader,
  owner: Owner,
  recordedSync: Head["receipt"] | null,
  branches?: TargetBranches,
) {
  const key = scope(owner);
  const binding = tx.get<SyncBinding>("sync-binding", key);
  const targetPin = tx.get<TargetPin>("target-pin", key);
  const target = branches ?? binding;
  const currentSync =
    recordedSync &&
    target &&
    sameOwner(recordedSync.owner, owner) &&
    recordedSync.head === target.taskHead &&
    recordedSync.taskRef === target.taskRef
      ? recordedSync
      : null;
  const refreshedPin =
    currentSync &&
    binding &&
    target &&
    matchesSyncedHeadPin(currentSync, targetPin) &&
    sameTargetBranches(targetPin, target) &&
    sameTargetBranches(binding, target) &&
    binding.targetPinId === targetPin.id &&
    binding.previewId === targetPin.id
      ? targetPin
      : null;
  const synced =
    currentSync &&
    (refreshedPin ||
      (currentSync.parents[1] === target?.mainTip &&
        currentSync.targetPinId === (targetPin?.id ?? null)))
      ? currentSync
      : null;
  const purpose = synced ? ("post-sync" as const) : ("pre-sync" as const);
  const subjectId = refreshedPin?.id ?? synced?.id ?? binding?.previewId;
  const slot =
    binding &&
    target &&
    subjectId &&
    binding.repository === owner.repository &&
    sameTargetBranches(binding, target) &&
    binding.targetPinId === (targetPin?.id ?? null) &&
    (!targetPin ||
      (sameOwner(targetPin.owner, owner) &&
        sameTargetBranches(binding, {
          ...targetPin,
          taskHead: binding.taskHead,
        }))) &&
    (!recordedSync ||
      same(
        tx.get("sync-head-by-effect", [recordedSync.reservationId]),
        recordedSync,
      ))
      ? tx.get<SyncReviewApproval>("sync-review-slot", [
          ...key,
          purpose,
          subjectId,
        ])
      : null;
  const reviewSlot =
    slot?.kind === "sync-review" &&
    slot.purpose === purpose &&
    slot.subjectId === subjectId &&
    same(slot.binding, binding) &&
    sameOwner(slot.assignment, owner) &&
    same(tx.get("role-approval", [slot.assignment.attemptId]), slot)
      ? slot
      : null;
  return { binding, targetPin, refreshedPin, synced, purpose, reviewSlot };
}

/** The current pointer predates the history index. Authenticate each receipt
 * through its immutable effect and observation, including the first sync of an old run. */
export function syncHistory(
  tx: Reader,
  owner: Owner,
  cardHead: string,
  current: Head["receipt"],
  version: number,
  sessionLimit: number,
) {
  const receipts: Head["receipt"][] = [];
  let head = current.head;
  while (head !== cardHead && receipts.length < sessionLimit) {
    const receipt: Head["receipt"] | null =
      head === current.head && !receipts.length
        ? current
        : tx.get("sync-head-by-task", [...scope(owner), head]);
    if (
      !receipt ||
      receipt.head !== head ||
      !sameOwner(receipt.owner, owner) ||
      !same(tx.get("sync-head", [receipt.id]), receipt)
    )
      return null;
    const recovered = decideSyncHead(
      {
        expectedVersion: version,
        reservationId: receipt.reservationId,
        receiptId: receipt.id,
      },
      {
        version,
        sync: storedSync(tx, receipt.reservationId),
        observed: tx.get("sync-observed", [receipt.reservationId]),
      },
    );
    if (recovered.kind !== "duplicate" || !same(recovered.receipt, receipt))
      return null;
    receipts.push(receipt);
    head = receipt.parents[0];
  }
  return head === cardHead && receipts.length ? receipts.reverse() : null;
}

function readPriorSyncs(
  tx: Reader,
  owner: Owner,
  run: ReturnType<typeof requireRun>,
  links: PreviewRequest["links"],
) {
  const current = tx.get<Head["receipt"]>("sync-head-current", scope(owner));
  const active = run.state.history.at(-1);
  if (!current) return [];
  requireCurrent(active);
  const receipts = syncHistory(
    tx,
    owner,
    links.at(-1)?.commit ?? active.head,
    current,
    run.version,
    active.profile.limits.sessions,
  );
  requireCurrent(receipts);
  return receipts;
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
      same(
        readPriorSyncs(tx, owner, requireRun(tx, owner), evidence.links).slice(
          0,
          -1,
        ),
        evidence.priorSyncs ?? [],
      ) &&
      evidence.stageCheckGate &&
      evidence.review &&
      evidence.checks &&
      same(
        evidence.stageCheckGate.current,
        evidence.review.approval.checkRecords.map(checkBinding),
      ),
  );
  if (evidence.targetPin)
    tx.expect("target-pin", scope(owner), evidence.targetPin);
  tx.expect("sync-review", [evidence.review.id], evidence.review);
  tx.expect(
    "sync-binding",
    scope(owner),
    evidence.stageCheckGate.subject.binding,
  );
  compareReview(tx, owner, evidence.review, evidence.stageCheckGate);
}

function retireSyncedHandoff(tx: Transaction, pin: TargetPin) {
  const owner = pin.owner;
  const position = verificationPosition(tx, owner.runId, owner.planRef);
  if (!position?.currentId) return false;
  const previous = tx.get<SyncedVerificationRecord>("synced-verification", [
    position.currentId,
  ]);
  if (!previous) return false;
  const { subject } = previous.evidence.stageCheckGate;
  requireCurrent(
    sameOwner(subject.owner, owner) &&
      subject.binding.taskHead === pin.taskHead &&
      previous.verification.head === pin.taskHead,
  );
  if (subject.binding.mainTip === pin.mainTip) return false;
  retireVerification(tx, owner, pin.taskHead, pin.id);
  return true;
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
  const stoppedCheck = (tx: Reader, owner: Owner, version: number) => {
    requireSupervisor(tx, owner.runId, supervisor);
    const held = undispatchedCheck(tx, owner, version);
    const { stopped } = held;
    requireCurrent(
      managedRun(tx, owner.runId) && !same(supervisor, stopped.supervisor),
    );
    tx.expect("sync-check-stopped-custody", [stopped.attempt.id], stopped);
    return held;
  };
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
  const completeCheck = (observation?: {
    diagnostic: ObservedCheck;
    durationMs: number;
  }): SyncCheckPort => ({
    async apply(record, version, stage) {
      const { attempt, execution } = record;
      if (
        !executionMatches(attempt, execution) ||
        record.recordedVersion !== version + 1 ||
        execution.observedVersion > version ||
        !stage.expected.pending.some((entry) => same(entry, attempt)) ||
        !same(settleCheck(record, stage.expected, stage.live), stage.next) ||
        (observation &&
          !diagnosticMatchesExecution(observation.diagnostic, execution))
      )
        return "conflict";
      return write((tx) => {
        const owner = attempt.subject.owner;
        const run = requireRun(tx, owner, version);
        const dispatch = tx.get<CheckDispatch>("sync-check-dispatch", [
          attempt.id,
        ]);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            ((!observation && !dispatch) || dispatch?.state === "authorized") &&
            same(holds(tx, owner).checker, {
              attemptId: attempt.id,
              generation: execution.startedVersion,
              state: "executing",
            }),
        );
        const key = stageCheckKey(attempt.subject);
        tx.expect("stage-gate", key, stage.expected);
        tx.expect("sync-check-attempt", [attempt.id], attempt);
        tx.expect("sync-check-start", [attempt.id], execution.startedVersion);
        if (observation) {
          tx.insert(
            "checker-diagnostics",
            [...scope(owner), attempt.id],
            observation.diagnostic,
          );
          saveCheckExecution(tx, execution, observation.durationMs);
        } else {
          tx.expect("sync-check-execution", [execution.id], execution);
        }
        tx.insert("sync-check", [attempt.id], record);
        tx.insert("sync-check-execution-used", [execution.id], attempt.id);
        uniqueEvidence(
          tx,
          "check-receipt",
          execution.receipt.id,
          execution.receipt,
        );
        tx.put("stage-gate", key, stage.next);
        updateHolds(tx, owner, { checker: null });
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
          stage.live &&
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
  });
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
            run.phase !== "accepted" &&
            reservation.target.update.parents[0] ===
              currentExecutionHead(tx, owner, run) &&
            same(
              readPriorSyncs(
                tx,
                owner,
                run,
                tx.get("links", scope(owner)) ?? [],
              ),
              expected.priorSyncs ?? [],
            ) &&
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
            run.phase !== "accepted" &&
            receipt.recordedVersion === run.version + 1 &&
            receipt.parents[0] === currentExecutionHead(tx, owner, run) &&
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
        const current = tx.get<Head["receipt"]>(
          "sync-head-current",
          scope(owner),
        );
        if (current) indexSyncHead(tx, current);
        indexSyncHead(tx, receipt);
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
    check: completeCheck(),
    checkWithObservation: (diagnostic: ObservedCheck, durationMs: number) =>
      completeCheck({ diagnostic, durationMs }),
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
        tx.insert("sync-check-dispatch", [attempt.id], {
          supervisor,
          state: "pending",
        } satisfies CheckDispatch);
        tx.put("stage-gate", stageKey, stageCheckGate);
        clearReadiness(tx, owner);
        bump(tx, run);
      });
    },
    startCheck(attempt: SyncCheckAttempt, version: number) {
      return write((tx) => {
        const owner = attempt.subject.owner;
        const run = requireRun(tx, owner, version);
        const dispatch = tx.get<CheckDispatch>("sync-check-dispatch", [
          attempt.id,
        ]);
        const gate = tx.get<StageCheckGate>(
          "stage-gate",
          stageCheckKey(attempt.subject),
        );
        const active = holds(tx, owner);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            (!dispatch || same(dispatch, { state: "pending", supervisor })) &&
            gate?.pending.some((entry) => same(entry, attempt)) &&
            active.role === "none" &&
            active.checker === null &&
            active.ref?.state !== "executing" &&
            active.ref?.state !== "uncertain",
        );
        tx.expect("sync-binding", scope(owner), attempt.subject.binding);
        tx.expect("sync-check-attempt", [attempt.id], attempt);
        tx.insert("sync-check-start", [attempt.id], version + 1);
        updateHolds(tx, owner, {
          checker: {
            attemptId: attempt.id,
            generation: version + 1,
            state: "executing",
          },
        });
        bump(tx, run);
      });
    },
    authorizeCheckDispatch(
      attempt: SyncCheckAttempt,
      generation: number,
      version: number,
    ) {
      return write((tx) => {
        pendingCheckDispatch(tx, supervisor, attempt, generation, version);
        tx.put("sync-check-dispatch", [attempt.id], {
          supervisor,
          state: "authorized",
        } satisfies CheckDispatch);
      });
    },
    retireUndispatchedCheck(
      attempt: SyncCheckAttempt,
      generation: number | null,
      version: number,
      target: CheckRetirementTarget,
      diagnostic?: BlockedCheck,
    ) {
      return write((tx) => {
        const held = pendingCheckDispatch(
          tx,
          supervisor,
          attempt,
          generation,
          version,
        );
        retirePendingCheck(
          tx,
          held,
          { attempt, generation, supervisor },
          target,
          diagnostic,
        );
      });
    },
    stoppedCheck(owner: Owner, version: number) {
      try {
        return store.inspect((tx) => stoppedCheck(tx, owner, version).stopped);
      } catch (error) {
        if (error instanceof Conflict) return null;
        throw error;
      }
    },
    retireStoppedCheck(
      stopped: StoppedSyncCheck,
      operator: string,
      version: number,
      target: CheckRetirementTarget,
    ) {
      return write((tx) => {
        const held = stoppedCheck(tx, stopped.attempt.subject.owner, version);
        requireCurrent(same(held.stopped, stopped));
        const active = held.run.state.history.at(-1);
        requireCurrent(active?.approval && active.review);
        requireApproval(
          tx,
          held.run,
          held.run.state,
          { actor: operator, proofId: active.approval.proofId },
          active.review.receiptId,
          active.approval.proofId,
        );
        retirePendingCheck(tx, held, stopped, target, undefined, supervisor);
      });
    },
    observeCheck(execution: SyncCheckRecord["execution"], durationMs?: number) {
      return write((tx) => {
        const owner = execution.subject.owner;
        const run = requireRun(tx, owner);
        const attempt = tx.get<SyncCheckAttempt>("sync-check-attempt", [
          execution.attemptId,
        ]);
        const dispatch = tx.get<CheckDispatch>("sync-check-dispatch", [
          execution.attemptId,
        ]);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            attempt &&
            (!dispatch || dispatch.state === "authorized") &&
            executionMatches(attempt, execution) &&
            execution.observedVersion <= run.version,
        );
        tx.expect("sync-check-start", [attempt.id], execution.startedVersion);
        saveCheckExecution(tx, execution, durationMs);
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
      observed: Pick<PreviewFacts, "preview" | "ancestors"> | null,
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
            request.branch.taskHead === currentExecutionHead(tx, owner, run) &&
            same(tx.get("links", key) ?? [], request.links),
        );
        const facts: PreviewFacts = {
          ...request.branch,
          preview: observed?.preview ?? null,
          ancestors: observed?.ancestors ?? null,
          priorSyncs: readPriorSyncs(tx, owner, run, request.links),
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
        if (decision.kind === "up-to-date" && !observed) {
          const merged = facts.priorSyncs?.at(-1);
          const candidate =
            merged &&
            refreshedSyncStageCandidate(
              storedSync(tx, merged.reservationId),
              facts.targetPin,
              version + 1,
            );
          requireCurrent(
            run.phase === "checking" &&
              candidate &&
              sameTargetBranches(candidate, request.branch) &&
              active.role === "none" &&
              active.checker === null &&
              active.ref?.state !== "reserved" &&
              active.ref?.state !== "executing" &&
              !syncCheckNeedsReconciliation(tx, owner),
          );
          tx.expect("sync-binding", key, null);
          tx.expect("sync-candidate", key, null);
          tx.put("sync-binding", key, {
            ...request.branch,
            previewId: candidate.previewId,
            targetPinId: candidate.targetPinId,
          } satisfies SyncBinding);
          tx.put("sync-candidate", key, candidate);
          clearReadiness(tx, owner);
          bump(tx, run, { phase: "checking" });
          return;
        }
        requireCurrent(
          observed &&
            (decision.kind === "prepare-checks" || decision.kind === "resolve"),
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
            ...(facts.priorSyncs?.length
              ? { priorSyncs: facts.priorSyncs }
              : {}),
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
            run.phase !== "accepted" &&
            pin.taskHead === currentExecutionHead(tx, owner, run) &&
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
        const ordinaryRetired = retireOrdinaryHandoff(tx, run, pin);
        if (!ordinaryRetired && !retireSyncedHandoff(tx, pin))
          clearReadiness(tx, owner);
        const binding = tx.get<SyncBinding>("sync-binding", scope(owner));
        const syncRetired = binding && binding.mainTip !== pin.mainTip;
        if (syncRetired) {
          // The stable stage gates retain pending and failed evidence. Their next
          // reservation adopts the new subject and invalidates earlier passes.
          for (const kind of [
            "sync-binding",
            "sync-candidate",
            "sync-preview",
            "sync-preview-observation",
            "sync-resolution-observation",
            "conflict-packet",
            "conflict-chain",
          ])
            tx.delete(kind, scope(owner));
        }
        bump(
          tx,
          run,
          ordinaryRetired || syncRetired ? { phase: "checking" } : {},
        );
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

function currentExecutionHead(
  tx: Reader,
  owner: Owner,
  run: ReturnType<typeof requireRun>,
) {
  return (
    tx.get<string>("execution-head", scope(owner)) ??
    run.state.history.at(-1)?.head
  );
}

function indexSyncHead(tx: Transaction, receipt: Head["receipt"]) {
  const key = [...scope(receipt.owner), receipt.head];
  const indexed = tx.get<Head["receipt"]>("sync-head-by-task", key);
  if (!indexed) tx.insert("sync-head-by-task", key, receipt);
  else requireCurrent(same(indexed, receipt));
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
