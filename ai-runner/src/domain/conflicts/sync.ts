import { z } from "zod";
import { budgetStatus } from "../delivery/limits.js";
import {
  validateDeliveryChain,
  type IntegrationLookup,
  type deliveryLink,
} from "../delivery/links.js";
import {
  finishStage,
  type FinishIntent,
  type FinishPort,
  type JvmFinishObservation,
} from "../delivery/finish.js";
import {
  checksEvidenceComplete,
  checkReceiptBindings,
  machineReceipt,
  type JvmBuildFacts,
} from "../evidence.js";
import { conflictPacket, type ConflictPacket } from "../operations.js";
import {
  evaluatePlanAuthorization,
  type CurrentDraftPlanApprovalReader,
  type PlanState,
} from "../plans/lifecycle.js";
import { usdAmount } from "../usage.js";
import {
  effectKey,
  validEffectReservation,
  type EffectReservation,
  type EffectSlot,
  type EffectTarget,
} from "../coordination/effects.js";
import {
  gitObject,
  id,
  same,
  snapshot,
  validVersion,
  type Owner,
  type SyncBinding,
  type ModelAssignment,
  sameOwner,
} from "../coordination/identity.js";
import type {
  ConflictApproval,
  RoleCompletionIntent,
  SyncReviewApproval,
} from "../coordination/roles.js";
import { pathsWithinScope } from "../coordination/worktrees.js";
import {
  matchingSyncCheck,
  stageCheckAllowsReview,
  checkBinding,
  newStageCheckGate,
  stageCheckKey,
  stageCheckBlock,
  conflictStageBlock,
  type ConflictStagePermit,
  canAdoptStageSubject,
  reserveStageCheck,
  type StageReviewBinding,
  type SyncCheckRecord,
  type StageCheckGate,
  prepareSyncCheckAttempt,
  type SyncCheckAttempt,
  type SyncCheckLookup,
  type SyncCheckSubject,
} from "./checks.js";
export { recordSyncCheck, type SyncCheckRecord } from "./checks.js";
import {
  completeConflictChain,
  verifiedSyncAncestry,
  type SyncHeadReceipt,
} from "./chain.js";
export type { SyncHeadReceipt } from "./chain.js";
import { type DeepReadonly } from "../contracts.js";

import {
  sameTargetBranches as onBranches,
  targetPinMatches,
  type TargetBranches as Branches,
  type TargetPin,
} from "./target.js";

type PlanCommand = Readonly<{
  state: PlanState;
  digest: (value: string) => string;
  planRef: string;
  operator: string;
}>;
type Preview = Branches &
  Readonly<
    { base: string; previewId: string; observedVersion: number } & (
      | { kind: "clean"; tree: string }
      | {
          kind: "conflict";
          hunks: ConflictPacket["hunks"];
          targetHistory: readonly string[];
          ambiguous: boolean;
        }
    )
  >;
type SyncRequest = Readonly<{
  plan: PlanCommand;
  branch: Branches;
  links: DeepReadonly<z.infer<typeof deliveryLink>[]>;
  planTaskIntent: string;
  targetPinId?: string;
}>;
type RunAuthority = Readonly<{
  owner: Owner;
  operator: string;
  leaseId: string;
  leaseUntil: number;
  status: "active" | "paused";
}>;
type Advancement = Readonly<{
  from: string;
  to: string;
  ancestry: "forward" | "rewritten" | "unknown";
}>;
type SyncFacts = Branches &
  Readonly<{
    targetPin?: TargetPin | null;
    priorSyncs?: readonly SyncHeadReceipt[];
    /** Active slot for the current preview. Former slots are read by attempt. */
    conflictSlot?: ConflictSlot | null;
    preview: Preview | null;
    ancestors: Readonly<{
      base: string;
      taskHead: string;
      mainTip: string;
    }> | null;
    stateVersion: number;
    conflictsStarted: number;
    sessionsStarted: number;
    spentUsd: string | null;
    uncertain: boolean;
  }>;
type SyncCandidate = Branches &
  Readonly<{
    owner: Owner;
    previewId: string;
    previewVersion: number;
    targetPinId: string | null;
    base: string;
    tree: string;
    resolution: Readonly<{
      assignmentId: string;
      attemptId: string;
      worker: string;
      observationId: string;
      reservationId: string;
      resultEventId: string;
      recoveryId: string | null;
      recordedVersion: number;
    }> | null;
  }>;
const rejected = (reason: string) =>
  snapshot({ kind: "rejected" as const, reason });
const paused = (reason: string) =>
  snapshot({ kind: "paused" as const, reason });

interface SyncApprovalLookup {
  readCurrentApproval?: CurrentDraftPlanApprovalReader;
}
type SyncPlanLookup = IntegrationLookup & SyncApprovalLookup;
type VerifiedSyncApproval = NonNullable<
  Extract<
    ReturnType<typeof evaluatePlanAuthorization>,
    { kind: "eligible" }
  >["verifiedApproval"]
>;

function syncPlanAuthorization(
  plan: PlanCommand,
  repository: string,
  head: string,
  version: number,
  source: SyncApprovalLookup,
) {
  return evaluatePlanAuthorization(
    { ...plan, repository, head },
    source.readCurrentApproval && {
      expectedStateVersion: version,
      readCurrentApproval: source.readCurrentApproval.bind(source),
    },
  );
}

function approvedBranches(
  c: SyncRequest,
  f: Pick<SyncFacts, "priorSyncs" | "stateVersion">,
  port: SyncPlanLookup,
) {
  const { plan: p, branch: b } = c;
  const active = p.state.history.at(-1);
  const priorSyncs = f.priorSyncs ?? [];
  const authorization =
    active &&
    syncPlanAuthorization(p, b.repository, active.head, f.stateVersion, port);
  if (
    !active ||
    authorization?.kind !== "eligible" ||
    !active.approval ||
    !active.review ||
    active.profile.sync.policy !== "merge-pinned-main" ||
    p.state.repository !== b.repository ||
    active.profile.target.repository !== b.repository ||
    b.taskRef !== `refs/heads/${active.profile.target.branch}` ||
    b.mainRef !== "refs/heads/main" ||
    b.taskRef === b.mainRef ||
    c.planTaskIntent !== active.plan.goal
  )
    return rejected("sync-not-approved");
  const chain = validateDeliveryChain(
    active,
    p.state.runId,
    p.planRef,
    structuredClone(c.links) as z.infer<typeof deliveryLink>[],
    port,
  );
  if (!chain) return rejected("delivery-chain-unverified");
  const owner = {
    runId: p.state.runId,
    planRef: p.planRef,
    repository: b.repository,
  };
  if (
    (priorSyncs.length && chain.cards.length !== active.plan.cards.length) ||
    !verifiedSyncAncestry(
      owner,
      b.taskRef,
      chain.head,
      b.taskHead,
      active.profile.limits.sessions,
      priorSyncs,
    )
  )
    return paused("stale-refs");
  return {
    kind: "pinned" as const,
    active,
    chain,
    owner,
    priorSyncs,
    ...(authorization.verifiedApproval
      ? { verifiedApproval: authorization.verifiedApproval }
      : {}),
  };
}
function pin(c: SyncRequest, f: SyncFacts, port: SyncPlanLookup) {
  const approved = approvedBranches(c, f, port);
  if (approved.kind !== "pinned") return approved;
  if (!onBranches(c.branch, f)) return paused("stale-refs");
  const p = f.targetPin;
  if (p) {
    if (
      (c.targetPinId !== undefined && p.id !== c.targetPinId) ||
      !targetPinMatches(
        p,
        c.branch,
        approved.owner,
        approved.active.profile.target.mainTip,
        approved.active.review?.receiptId,
        approved.active.approval?.proofId,
        {
          baseline: approved.active.head,
          links: [
            ...c.links,
            ...approved.priorSyncs.map((receipt) => ({
              id: receipt.id,
              parent: receipt.parents[0],
              commit: receipt.head,
            })),
          ],
        },
      )
    )
      return paused("target-pin-unverified");
  } else if (
    c.targetPinId !== undefined ||
    c.branch.mainTip !== approved.active.profile.target.mainTip
  ) {
    return paused("stale-refs");
  }
  return { ...approved, targetPinId: p?.id ?? null };
}

type TargetPinCommand = Readonly<{
  request: SyncRequest;
  id: string;
  expectedVersion: number;
  authority: RunAuthority;
  advancement: Advancement;
}>;
type TargetPinFacts = SyncFacts &
  Readonly<{
    authority: RunAuthority | null;
    observedAdvancement: Advancement | null;
    now: number;
  }>;

function validateTargetPinInput(
  c: TargetPinCommand,
  f: TargetPinFacts,
  port: SyncPlanLookup,
) {
  const b = c.request.branch;
  const approved = approvedBranches(c.request, f, port);
  if (approved.kind !== "pinned") return approved;
  const a = f.authority;
  const previous = f.targetPin;
  const baseline = approved.active.profile.target.mainTip;
  if (
    !a ||
    !same(a, c.authority) ||
    !same(a.owner, approved.owner) ||
    a.operator !== c.request.plan.operator ||
    a.status !== "active" ||
    !id.safeParse(a.leaseId).success ||
    !validVersion(f.now) ||
    !validVersion(a.leaseUntil) ||
    a.leaseUntil <= f.now ||
    f.uncertain ||
    !onBranches(b, f)
  )
    return paused("run-or-refs-unverified");
  if (
    !validVersion(c.expectedVersion) ||
    c.expectedVersion !== f.stateVersion ||
    c.id !== c.request.targetPinId ||
    !id.safeParse(c.id).success ||
    c.id === previous?.id ||
    !gitObject.safeParse(b.mainTip).success ||
    (previous &&
      (!same(previous.owner, approved.owner) ||
        previous.approvedMainTip !== baseline ||
        previous.taskRef !== b.taskRef ||
        previous.mainRef !== b.mainRef ||
        previous.planReviewId !== approved.active.review!.receiptId ||
        previous.approvalProofId !== approved.active.approval!.proofId))
  )
    return rejected("target-pin-unverified");
  return {
    kind: "validated" as const,
    approved,
    authority: a,
    previous,
    baseline,
  };
}

/** Record a separate runtime pin without replacing the approved profile. The port must
 * compare the active run owner, lease, exact local refs, previous pin and ancestry. */
export function decideTargetPin(
  c: TargetPinCommand,
  f: TargetPinFacts,
  port: SyncPlanLookup,
) {
  const input = validateTargetPinInput(c, f, port);
  if (input.kind !== "validated") return input;
  const { approved, authority, previous, baseline } = input;
  const b = c.request.branch;
  const prior = previous?.mainTip ?? baseline;
  if (
    !same(c.advancement, f.observedAdvancement) ||
    c.advancement.ancestry !== "forward" ||
    c.advancement.from !== prior ||
    c.advancement.to !== b.mainTip ||
    prior === b.mainTip
  )
    return paused("main-advancement-unverified");
  const targetPin: TargetPin = {
    ...b,
    id: c.id,
    owner: approved.owner,
    previousMainTip: prior,
    approvedMainTip: baseline,
    planReviewId: approved.active.review!.receiptId,
    approvalProofId: approved.active.approval!.proofId,
  };
  return snapshot({
    kind: "eligible" as const,
    pin: targetPin,
    expected: {
      version: f.stateVersion,
      authority,
      previous: previous ?? null,
      advancement: c.advancement,
      ...(approved.verifiedApproval
        ? { verifiedApproval: approved.verifiedApproval }
        : {}),
    },
  });
}
function prepare(
  candidate: SyncCandidate,
  intake: "ready" | "waiting-for-cards",
) {
  return snapshot({
    kind: "prepare-checks" as const,
    candidate,
    intake,
    invalidate: ["checks", "review", "verification"] as const,
  });
}

function validateSyncPreviewInput(b: Branches, f: SyncFacts) {
  const p = f.preview;
  const a = f.ancestors;
  if (
    !p ||
    !a ||
    !onBranches(p, b) ||
    a.taskHead !== b.taskHead ||
    a.mainTip !== b.mainTip ||
    a.base !== p.base ||
    !gitObject.safeParse(p.base).success ||
    !id.safeParse(p.previewId).success ||
    !validVersion(p.observedVersion) ||
    p.observedVersion > f.stateVersion
  )
    return paused("preview-unverified");
  return { kind: "validated" as const, preview: p };
}

const validatePreviewTree = gitObject.safeParse;

function validateConflictInput(
  c: SyncRequest,
  f: SyncFacts,
  bound: Pinned,
  p: Extract<Preview, { kind: "conflict" }>,
) {
  const b = c.branch;
  const approved = bound.active.profile;
  const packet = conflictPacket.safeParse({
    version: 1,
    planRef: c.plan.planRef,
    taskHead: b.taskHead,
    mainTip: b.mainTip,
    base: p.base,
    scope: approved.allowedFiles,
    intent: c.planTaskIntent,
    hunks: p.hunks,
    targetHistory: p.targetHistory,
  });
  if (
    !packet.success ||
    !pathsWithinScope(
      approved.allowedFiles,
      p.hunks.map((hunk) => hunk.path),
    ) ||
    new Set(p.targetHistory).size !== p.targetHistory.length ||
    p.targetHistory.includes(p.base) ||
    !p.targetHistory.includes(b.mainTip)
  )
    return rejected("conflict-context-unverified");
  if (
    !validVersion(f.conflictsStarted) ||
    !validVersion(f.sessionsStarted) ||
    !usdAmount.nullable().safeParse(f.spentUsd).success
  )
    return rejected("limits-unverified");
  return { kind: "validated" as const, packet: packet.data };
}

export function decideSyncPreview(
  c: SyncRequest,
  f: SyncFacts,
  port: SyncPlanLookup,
) {
  const bound = pin(c, f, port);
  if (bound.kind !== "pinned") return bound;
  if (f.uncertain) return paused("effect-uncertain");
  const b = c.branch;
  if (b.taskHead === b.mainTip)
    return snapshot({ kind: "up-to-date" as const });
  const input = validateSyncPreviewInput(b, f);
  if (input.kind !== "validated") return input;
  const p = input.preview;
  if (p.base === b.mainTip) return snapshot({ kind: "up-to-date" as const });
  const intake =
    bound.chain.cards.length === bound.active.plan.cards.length
      ? ("ready" as const)
      : ("waiting-for-cards" as const);
  const candidate = {
    ...b,
    owner: bound.owner,
    previewId: p.previewId,
    previewVersion: p.observedVersion,
    targetPinId: bound.targetPinId,
    base: p.base,
  };
  if (p.kind === "clean") {
    if (!validatePreviewTree(p.tree).success)
      return rejected("invalid-preview-tree");
    return prepare({ ...candidate, tree: p.tree, resolution: null }, intake);
  }
  if (p.ambiguous) return paused("conflict-ambiguous");
  const conflict = validateConflictInput(c, f, bound, p);
  if (conflict.kind !== "validated") return conflict;
  const approved = bound.active.profile;
  if (
    f.conflictsStarted >= approved.limits.conflictAttempts ||
    f.sessionsStarted >= approved.limits.sessions ||
    budgetStatus(f.spentUsd, approved.limits.budgetUsd) !== "available"
  )
    return paused("conflict-limit");
  return snapshot({
    kind: "resolve" as const,
    role: "implementer" as const,
    intake,
    completedChain: completeConflictChain(
      bound.owner,
      bound.active,
      bound.chain,
      bound.priorSyncs,
    ),
    packet: conflict.packet,
    candidate,
    limits: {
      version: f.stateVersion,
      conflictsStarted: f.conflictsStarted,
      sessionsStarted: f.sessionsStarted,
      spentUsd: f.spentUsd,
    },
    profileId: approved.id,
    settings: approved.roles.implementer,
    approvalProofId: bound.active.approval!.proofId,
    planReviewId: bound.active.review!.receiptId,
    ...(bound.verifiedApproval
      ? { verifiedApproval: bound.verifiedApproval }
      : {}),
  });
}

type PreviewDecision = Extract<
  ReturnType<typeof decideSyncPreview>,
  { kind: "resolve" }
>;
export type ConflictReservation = Readonly<{
  approval: ConflictApproval;
  expected: PreviewDecision;
  packet: ConflictPacket;
}>;
type ConflictSlot = Readonly<{
  reservation: ConflictReservation;
  status:
    | "reserved"
    | "running"
    | "uncertain"
    | "resolved"
    | "verified-stopped"
    | "verified-absent";
  retry: Readonly<{
    id: string;
    previousAttemptId: string;
    nextAttemptId: string;
  }> | null;
}>;
type OwnerConflictDecision = Readonly<{
  kind: "resolve-stage-conflict";
  id: string;
  actor: string;
  proofId: string;
  failureReceiptId: string;
  binding: SyncBinding;
  packet: ConflictPacket;
  assignmentId: string;
  attemptId: string;
  checkAttemptId: string;
}>;
function conflictBinding(c: PreviewDecision["candidate"]): SyncBinding {
  const {
    repository,
    taskRef,
    taskHead,
    mainRef,
    mainTip,
    targetPinId,
    previewId,
  } = c;
  return {
    repository,
    taskRef,
    taskHead,
    mainRef,
    mainTip,
    targetPinId,
    previewId,
  };
}
/** These reads are independent of the new owner decision and keyed to the
 * former authorization. An unavailable read is distinct from observed absence. */
export type FormerResolverWork = Readonly<{
  reservation: ConflictReservation | null;
  /** Durable role slot for the former preview, independently read by attempt. */
  roleSlot?: ConflictSlot | null;
  effect: EffectSlot | null;
  completion: RoleCompletionIntent | null;
}>;
interface RecoverySupersessionLookup {
  checkReservation?(attemptId: string): SyncCheckAttempt | null | undefined;
  conflictRecoveryWork?(permit: ConflictStagePermit): FormerResolverWork | null;
}
type RetiredStageRecovery =
  | Readonly<{
      kind: "unstarted-check-retry";
      subject: SyncCheckSubject;
      authorization: NonNullable<StageCheckGate["retry"]>;
      observation: { reservation: null; receipt: null };
    }>
  | Readonly<{
      kind: "stale-resolver";
      authorization: NonNullable<StageCheckGate["conflictRecovery"]>;
      observation: FormerResolverWork;
      followup: {
        reservation: SyncCheckAttempt | null;
        receipt: SyncCheckRecord | null;
      };
    }>;

/** A refreshed preview ID alone never supersedes ownership. Both subjects must
 * describe the same task and a different approved forward pin. */
function differentForwardPin(old: SyncBinding, current: SyncBinding) {
  return (
    old.repository === current.repository &&
    old.taskRef === current.taskRef &&
    old.taskHead === current.taskHead &&
    old.mainRef === current.mainRef &&
    current.targetPinId !== null &&
    old.targetPinId !== current.targetPinId &&
    old.mainTip !== current.mainTip
  );
}

function matchesFormerConflictReservation(
  permit: ConflictStagePermit,
  reservation: ConflictReservation | null,
  version: number,
): reservation is ConflictReservation {
  if (!reservation) return false;
  const { approval, expected, packet } = reservation;
  return (
    same(approval.stageRecovery, permit) &&
    same(approval.binding, permit.binding) &&
    same(conflictBinding(expected.candidate), permit.binding) &&
    sameOwner(approval.owner, permit.owner) &&
    sameOwner(expected.candidate.owner, permit.owner) &&
    same(approval.packet, permit.packet) &&
    same(expected.packet, permit.packet) &&
    same(packet, permit.packet) &&
    same(approval.completedChain, expected.completedChain) &&
    approval.assignmentId === permit.assignmentId &&
    approval.attemptId === permit.attemptId &&
    approval.previewId === permit.binding.previewId &&
    validVersion(expected.limits.version) &&
    expected.limits.version >= permit.authorizedVersion &&
    expected.limits.version < version
  );
}

function formerResolverHasNoEffect(
  permit: ConflictStagePermit,
  work: FormerResolverWork,
  version: number,
) {
  return (
    work.effect === null &&
    work.completion === null &&
    work.roleSlot?.status === "reserved" &&
    work.roleSlot.retry === null &&
    same(work.roleSlot.reservation, work.reservation) &&
    matchesFormerConflictReservation(permit, work.reservation, version)
  );
}

function formerResolverIsTerminal(
  permit: ConflictStagePermit,
  work: FormerResolverWork,
  currentVersion: number,
) {
  const { reservation, effect, completion } = work;
  const target = effect?.reservation.target;
  if (
    !matchesFormerConflictReservation(permit, reservation, currentVersion) ||
    !effect ||
    target?.kind !== "model" ||
    !same(target.conflictRecovery, permit) ||
    !same(target.conflictPacket, permit.packet) ||
    !same(target.conflictChain, reservation.approval.completedChain) ||
    !sameOwner(effect.reservation.owner, permit.owner) ||
    !sameOwner(target.assignment, permit.owner) ||
    !same(target.sync, permit.binding) ||
    target.assignment.role !== "conflict-resolution" ||
    target.assignment.attemptId !== permit.attemptId ||
    target.assignment.id !== permit.assignmentId ||
    target.assignment.generation !== reservation.approval.generation ||
    effect.reservation.expectedVersion <= reservation.expected.limits.version ||
    effect.reservation.expectedVersion >= currentVersion
  )
    return false;
  if (effect.state === "verified-absent") return completion === null;
  if (
    effect.state !== "observed" ||
    !completion ||
    completion.effect !== "observed"
  )
    return false;
  const { transition, event } = completion;
  const observation = completion.evidence.observation;
  const terminal =
    completion.state === "resolution-pending"
      ? observation.result.kind === "resolution" &&
        transition.result === "completed"
      : (completion.state === "failed" || completion.state === "cancelled") &&
        observation.result.kind === completion.state &&
        transition.result === "failed";
  return (
    terminal &&
    same(completion.expected.reservation, effect.reservation) &&
    same(observation.assignment, target.assignment) &&
    observation.reservationId === effect.reservation.id &&
    observation.exit === "stopped" &&
    transition.expectedStateVersion > effect.reservation.expectedVersion &&
    transition.expectedStateVersion < currentVersion &&
    transition.attemptId === permit.attemptId &&
    event.attemptId === permit.attemptId &&
    transition.runId === permit.owner.runId &&
    transition.planRef === permit.owner.planRef &&
    event.runId === permit.owner.runId &&
    event.planRef === permit.owner.planRef &&
    event.kind === "role-result" &&
    transition.eventId === event.id &&
    transition.id === event.transitionId &&
    transition.evidenceIds.includes(observation.observationId) &&
    event.evidenceIds.includes(observation.observationId)
  );
}

/** Retire stale authority only after checking the exact old reservation and
 * actual independently observed work. Keep both the authorization and the
 * retirement evidence in the resulting transaction. */
function supersedeStageRecovery(
  gate: StageCheckGate,
  binding: SyncBinding,
  version: number,
  source: SyncLookup,
  sameConflictRetry: ConflictReservation | null,
): readonly RetiredStageRecovery[] | null {
  const retired: RetiredStageRecovery[] = [];
  if (gate.pending.length) return null;
  if (gate.retry) {
    const authorization = gate.retry;
    if (
      !differentForwardPin(gate.subject.binding, binding) ||
      authorization.authorizedVersion >= version ||
      source.checkReservation?.(authorization.attemptId) !== null ||
      source.syncCheck?.(authorization.attemptId) !== null
    )
      return null;
    retired.push({
      kind: "unstarted-check-retry",
      subject: gate.subject,
      authorization,
      observation: { reservation: null, receipt: null },
    });
  }
  const authorization = gate.conflictRecovery;
  if (!authorization) return retired;
  const permit = authorization.permit;
  // Same-preview conflict retries retain the existing verified stopped/absent
  // policy and its exact old reservation. This branch grants no stale replacement.
  if (
    sameConflictRetry &&
    authorization.state === "reserved" &&
    same(permit.binding, binding) &&
    same(sameConflictRetry.approval.stageRecovery, permit)
  )
    return retired;
  if (
    !differentForwardPin(permit.binding, binding) ||
    permit.authorizedVersion >= version
  )
    return null;
  const observation = source.conflictRecoveryWork?.(permit);
  const reservation = source.checkReservation?.(permit.checkAttemptId);
  const receipt = source.syncCheck?.(permit.checkAttemptId);
  if (!observation || reservation === undefined || receipt === undefined)
    return null;
  if (authorization.state === "authorized") {
    if (
      observation.reservation !== null ||
      (observation.roleSlot !== undefined && observation.roleSlot !== null) ||
      observation.effect !== null ||
      observation.completion !== null ||
      reservation !== null ||
      receipt !== null
    )
      return null;
  } else {
    const terminal = formerResolverIsTerminal(permit, observation, version);
    if (authorization.state === "reserved") {
      if (
        reservation !== null ||
        receipt !== null ||
        (!terminal && !formerResolverHasNoEffect(permit, observation, version))
      )
        return null;
    } else if (
      !terminal ||
      !reservation ||
      !receipt ||
      !same(receipt.attempt, reservation) ||
      reservation.id !== permit.checkAttemptId ||
      reservation.retryId !== permit.id ||
      !same(reservation.subject.binding, permit.binding) ||
      !historicalSyncCheckMatches(receipt, version, source)
    )
      return null;
  }
  retired.push({
    kind: "stale-resolver",
    authorization,
    observation,
    followup: { reservation, receipt },
  });
  return retired;
}

type ConflictRecoveryCommand = Readonly<{
  request: SyncRequest;
  expectedVersion: number;
  decision: OwnerConflictDecision;
}>;
type ConflictRecoveryFacts = SyncFacts &
  Readonly<{ ownerConflictDecision: OwnerConflictDecision | null }>;

function validateRecoveryFailure(
  c: ConflictRecoveryCommand,
  f: ConflictRecoveryFacts,
  source: SyncLookup,
) {
  const preview = decideSyncPreview(c.request, f, source);
  if (
    preview.kind !== "resolve" ||
    preview.intake !== "ready" ||
    !preview.completedChain
  )
    return rejected("conflict-recovery-not-ready");
  const owner = preview.candidate.owner;
  const binding = conflictBinding(preview.candidate);
  const stageKey = stageCheckKey({ owner, phase: "pre-sync" });
  const gate = source.stageCheckGate?.(stageKey);
  const d = c.decision;
  const failure = gate?.failures.find(
    (entry) => entry.receiptId === d.failureReceiptId,
  );
  const record = failure ? source.syncCheck?.(failure.attemptId) : null;
  const prior = gate?.conflictRecovery;
  const previous = f.conflictSlot;
  const retrying =
    previous &&
    (previous.status === "verified-stopped" ||
      previous.status === "verified-absent") &&
    previous.reservation.approval.previewId === binding.previewId &&
    previous.retry?.previousAttemptId ===
      previous.reservation.approval.attemptId &&
    previous.retry.nextAttemptId === d.attemptId;
  if (
    !gate ||
    !same(stageCheckKey(gate.subject), stageKey) ||
    !failure ||
    !record ||
    (previous !== null && !retrying) ||
    (prior &&
      (prior.permit.id === d.id ||
        prior.permit.attemptId === d.attemptId ||
        prior.permit.checkAttemptId === d.checkAttemptId)) ||
    (gate.retry &&
      (gate.retry.id === d.id ||
        gate.retry.attemptId === d.checkAttemptId ||
        gate.retry.attemptId === d.attemptId))
  )
    return rejected("conflict-recovery-unverified");

  if (
    !same(stageCheckKey(record.attempt.subject), stageKey) ||
    record.attempt.id !== failure.attemptId ||
    !historicalSyncCheckMatches(record, f.stateVersion, source) ||
    record.recordedVersion !== failure.recordedVersion ||
    record.execution.receipt.passed ||
    record.execution.receipt.id !== failure.receiptId ||
    record.execution.receipt.recipeId !== failure.recipeId ||
    !f.targetPin ||
    f.targetPin.id !== binding.targetPinId ||
    f.targetPin.mainTip !== binding.mainTip ||
    record.attempt.subject.binding.mainTip === binding.mainTip ||
    record.attempt.subject.binding.taskHead !== binding.taskHead ||
    record.attempt.subject.binding.taskRef !== binding.taskRef
  )
    return rejected("conflict-recovery-unverified");

  return {
    kind: "validated" as const,
    preview,
    completedChain: preview.completedChain,
    owner,
    binding,
    gate,
    failure,
    record,
    pin: f.targetPin,
    retry: retrying ? previous.reservation : null,
  };
}

function validateConflictRecoveryInput(
  c: ConflictRecoveryCommand,
  f: ConflictRecoveryFacts,
  evidence: Extract<
    ReturnType<typeof validateRecoveryFailure>,
    { kind: "validated" }
  >,
  source: SyncCheckLookup,
) {
  const { preview, binding, gate, completedChain } = evidence;
  const d = c.decision;
  if (
    c.expectedVersion !== f.stateVersion ||
    !validVersion(c.expectedVersion + 1) ||
    !same(d, f.ownerConflictDecision) ||
    d.kind !== "resolve-stage-conflict" ||
    d.actor !== c.request.plan.operator ||
    !same(d.binding, binding) ||
    !same(d.packet, preview.packet) ||
    [d.id, d.proofId, d.attemptId, d.assignmentId, d.checkAttemptId].some(
      (value) => !id.safeParse(value).success,
    ) ||
    d.attemptId === d.checkAttemptId ||
    completedChain.attempts.includes(d.attemptId) ||
    completedChain.attempts.includes(d.checkAttemptId) ||
    gate.failures.some(
      (entry) =>
        entry.attemptId === d.checkAttemptId || entry.attemptId === d.attemptId,
    ) ||
    source.syncCheck?.(d.checkAttemptId)
  )
    return rejected("conflict-recovery-unverified");
  return { kind: "validated" as const, decision: d };
}

/** A repin can require a resolver before a failed stage recipe can run again.
 * This owner decision reserves no effect and leaves the original failure open. */
export function decideStageConflictRecovery(
  c: ConflictRecoveryCommand,
  f: ConflictRecoveryFacts,
  source: SyncLookup,
) {
  const evidence = validateRecoveryFailure(c, f, source);
  if (evidence.kind !== "validated") return evidence;
  const input = validateConflictRecoveryInput(c, f, evidence, source);
  if (input.kind !== "validated") return input;

  const { preview, owner, binding, gate, failure, record, pin, retry } =
    evidence;
  const d = input.decision;
  const retired = supersedeStageRecovery(
    gate,
    binding,
    f.stateVersion,
    source,
    retry,
  );
  if (!retired) return rejected("conflict-recovery-not-settled");

  const permit: ConflictStagePermit = {
    id: d.id,
    owner,
    actor: d.actor,
    proofId: d.proofId,
    failureReceiptId: failure.receiptId,
    recipeId: failure.recipeId,
    binding,
    packet: preview.packet,
    assignmentId: d.assignmentId,
    attemptId: d.attemptId,
    checkAttemptId: d.checkAttemptId,
    authorizedVersion: c.expectedVersion + 1,
  };
  const next: StageCheckGate = {
    ...gate,
    retry: null,
    conflictRecovery: { permit, state: "authorized" },
  };
  return snapshot({
    kind: "eligible" as const,
    expectedVersion: c.expectedVersion,
    expected: gate,
    decision: d,
    failure: record,
    retired,
    preview,
    pin,
    next,
  });
}
type ConflictRecoveryIntent = Extract<
  ReturnType<typeof decideStageConflictRecovery>,
  { kind: "eligible" }
>;
export interface ConflictRecoveryPort {
  /** CAS the approved plan, current refs/pin, conflict packet, verified owner decision,
   * retained failure and stable stage gate with this single-use exception.
   * CAS old work observations and append retired authorizations and evidence
   * to history in the same transaction. For a pre-effect reservation compare the old
   * role slot and absent effect, attempt result and check by their logical keys.
   * Atomically retire that role slot so a competing admission cannot recreate it. */
  apply(intent: ConflictRecoveryIntent): Promise<"recorded" | "conflict">;
}
export async function recordStageConflictRecovery(
  c: Parameters<typeof decideStageConflictRecovery>[0],
  f: Parameters<typeof decideStageConflictRecovery>[1],
  source: SyncLookup,
  port: ConflictRecoveryPort,
) {
  const result = decideStageConflictRecovery(c, f, source);
  if (result.kind !== "eligible") return result;
  return (await port.apply(result)) === "recorded"
    ? snapshot({ kind: "recorded" as const, recoveryId: result.decision.id })
    : rejected("sync-state-conflict");
}

type ConflictRoleCommand = Readonly<{
  expectedVersion: number;
  assignmentId: string;
  attemptId: string;
  generation: number;
  retryId?: string;
}>;

function validateConflictStage(
  command: ConflictRoleCommand,
  prepared: PreviewDecision,
  port: SyncCheckLookup,
) {
  const binding = conflictBinding(prepared.candidate);
  const owner = prepared.candidate.owner;
  const stageKey = stageCheckKey({ owner, phase: "pre-sync" });
  const stageCheckGate = port.stageCheckGate?.(stageKey);
  const stageRecovery =
    stageCheckGate?.failures.length &&
    stageCheckGate.conflictRecovery?.state === "authorized"
      ? stageCheckGate.conflictRecovery.permit
      : null;
  const blocked = conflictStageBlock(
    stageCheckGate,
    {
      owner,
      binding,
      packet: prepared.packet,
      assignmentId: command.assignmentId,
      attemptId: command.attemptId,
      version: command.expectedVersion,
      permit: stageRecovery,
    },
    "authorized",
  );
  if (blocked) return paused(blocked);
  return { kind: "validated" as const, binding, stageCheckGate, stageRecovery };
}

function validateConflictReservationInput(
  command: ConflictRoleCommand,
  prepared: PreviewDecision,
  slot: SyncFacts["conflictSlot"],
) {
  const previous = slot?.reservation.approval;
  if (
    command.expectedVersion !== prepared.limits.version ||
    !id.safeParse(command.assignmentId).success ||
    !id.safeParse(command.attemptId).success ||
    command.generation !== (previous?.generation ?? 0) + 1 ||
    slot === undefined ||
    (slot === null && command.retryId !== undefined) ||
    (slot &&
      (!previous ||
        !same(previous.owner, prepared.candidate.owner) ||
        previous.previewId !== prepared.candidate.previewId ||
        !same(slot.reservation.packet, prepared.packet) ||
        !["verified-stopped", "verified-absent"].includes(slot.status) ||
        !slot.retry ||
        slot.retry.id !== command.retryId ||
        !id.safeParse(command.retryId).success ||
        slot.retry.previousAttemptId !== previous.attemptId ||
        slot.retry.nextAttemptId !== command.attemptId ||
        slot.retry.nextAttemptId === previous.attemptId))
  ) {
    return rejected("stale-conflict-reservation");
  }
  return { kind: "validated" as const, slot };
}

/** CAS the approval, exact current refs, preview, stable pre-sync gate, counters
 * and unique attempt before handing off to the guarded role-launch path. */
export function reserveConflictRole(
  command: ConflictRoleCommand,
  request: SyncRequest,
  facts: SyncFacts,
  port: SyncLookup,
) {
  const prepared = decideSyncPreview(request, facts, port);
  if (prepared.kind !== "resolve") return rejected("conflict-not-ready");
  if (prepared.intake !== "ready" || !prepared.completedChain)
    return paused("sync-cards-pending");
  const stage = validateConflictStage(command, prepared, port);
  if (stage.kind !== "validated") return stage;
  const { binding, stageCheckGate, stageRecovery } = stage;
  const input = validateConflictReservationInput(
    command,
    prepared,
    facts.conflictSlot,
  );
  if (input.kind !== "validated") return input;
  const approval: ConflictApproval = {
    kind: "conflict",
    binding,
    completedChain: prepared.completedChain,
    stageRecovery,
    packet: prepared.packet,
    owner: prepared.candidate.owner,
    assignmentId: command.assignmentId,
    attemptId: command.attemptId,
    generation: command.generation,
    previewId: prepared.candidate.previewId,
    head: prepared.packet.taskHead,
    input: prepared.packet.taskHead,
    files: prepared.packet.scope,
    profileId: prepared.profileId,
    settings: prepared.settings,
    approvalProofId: prepared.approvalProofId,
    planReviewId: prepared.planReviewId,
  };
  return snapshot({
    kind: "eligible" as const,
    assignmentId: command.assignmentId,
    expectedSlot: input.slot,
    expectedStageCheckGate: stageCheckGate ?? null,
    nextStageCheckGate:
      stageCheckGate && stageRecovery
        ? {
            ...stageCheckGate,
            conflictRecovery: {
              permit: stageRecovery,
              state: "reserved" as const,
            },
          }
        : (stageCheckGate ?? null),
    reservation: {
      approval,
      expected: prepared,
      packet: prepared.packet,
    } satisfies ConflictReservation,
  });
}

type Resolution = Readonly<{
  packet: ConflictPacket;
  previewId: string;
  assignmentId: string;
  attemptId: string;
  worker: string;
  tree: string;
  changedPaths: readonly string[];
  unresolvedPaths: readonly string[];
  observationId: string;
  stopped: boolean;
}>;
type ResolutionFacts = Readonly<{
  branch: Branches;
  observation: Resolution | null;
  effect: EffectSlot | null;
  completion: RoleCompletionIntent | null;
  assignment: Readonly<{
    assignmentId: string;
    worker: string;
    reservation: ConflictReservation;
  }> | null;
}>;
function matchesResolutionAssignment(
  c: Resolution,
  assignment: NonNullable<ResolutionFacts["assignment"]>,
  target: Extract<EffectTarget, { kind: "model" }>,
) {
  const r = assignment.reservation;
  const candidate = r.expected.candidate;
  return (
    same(r.packet, c.packet) &&
    same(r.packet, r.approval.packet) &&
    same(target.conflictPacket, r.packet) &&
    same(target.conflictChain, r.approval.completedChain) &&
    same(target.conflictRecovery ?? null, r.approval.stageRecovery) &&
    same(target.sync, r.approval.binding) &&
    onBranches(r.approval.binding, candidate) &&
    c.previewId === r.approval.previewId &&
    c.attemptId === r.approval.attemptId &&
    target.assignment.role === "conflict-resolution" &&
    target.assignment.scope.kind === "sync" &&
    target.assignment.scope.previewId === c.previewId &&
    sameOwner(target.assignment, r.approval.owner) &&
    target.assignment.generation === r.approval.generation &&
    target.assignment.input === r.approval.input &&
    same(target.assignment.requested, r.approval.settings) &&
    same(target.assignment.files, r.approval.files) &&
    target.assignment.attemptId === c.attemptId &&
    target.assignment.id === r.approval.assignmentId &&
    c.assignmentId === r.approval.assignmentId &&
    c.assignmentId === assignment.assignmentId &&
    c.worker === assignment.worker &&
    c.worker === target.assignment.actor
  );
}

function validateResolutionInput(c: Resolution, f: ResolutionFacts) {
  const assignment = f.assignment;
  if (!assignment || !same(c, f.observation))
    return rejected("resolution-unverified");
  const r = assignment.reservation;
  const candidate = r.expected.candidate;
  if (!onBranches(f.branch, candidate)) return paused("stale-refs");
  const { effect, completion } = f;
  const target = effect?.reservation.target;
  const received = completion?.evidence.observation;
  if (
    !effect ||
    !completion ||
    target?.kind !== "model" ||
    effect.state !== "observed" ||
    completion.state !== "resolution-pending" ||
    completion.effect !== "observed" ||
    !same(effect.reservation, completion.expected.reservation) ||
    !received ||
    !sameOwner(effect.reservation.owner, candidate.owner) ||
    !same(received.assignment, target.assignment) ||
    received.reservationId !== effect.reservation.id ||
    received.exit !== "stopped" ||
    received.result.kind !== "resolution"
  )
    return rejected("resolution-unverified");

  if (!matchesResolutionAssignment(c, assignment, target))
    return rejected("resolution-unverified");

  if (
    c.observationId !== received.observationId ||
    completion.event.attemptId !== c.attemptId ||
    completion.transition.attemptId !== c.attemptId ||
    completion.transition.result !== "completed" ||
    completion.transition.eventId !== completion.event.id ||
    completion.transition.id !== completion.event.transitionId ||
    completion.event.runId !== candidate.owner.runId ||
    completion.event.planRef !== candidate.owner.planRef ||
    !completion.event.evidenceIds.includes(c.observationId) ||
    c.tree !== received.result.tree ||
    !same(c.changedPaths, received.result.changedPaths) ||
    !same(c.unresolvedPaths, received.result.unresolvedPaths) ||
    !gitObject.safeParse(c.tree).success ||
    !pathsWithinScope(c.packet.scope, c.changedPaths)
  )
    return rejected("resolution-unverified");
  return {
    kind: "validated" as const,
    reservation: r,
    candidate,
    effect,
    completion,
  };
}

/** The observation is the exact isolated resolution delta, including both rename endpoints. */
export function decideResolution(c: Resolution, f: ResolutionFacts) {
  const input = validateResolutionInput(c, f);
  if (input.kind !== "validated") return input;
  const { reservation, candidate, effect, completion } = input;
  if (!c.stopped || c.unresolvedPaths.length)
    return paused("resolution-incomplete");
  return prepare(
    {
      ...candidate,
      tree: c.tree,
      resolution: {
        assignmentId: c.assignmentId,
        attemptId: c.attemptId,
        worker: c.worker,
        observationId: c.observationId,
        reservationId: effect.reservation.id,
        resultEventId: completion.event.id,
        recoveryId: reservation.approval.stageRecovery?.id ?? null,
        recordedVersion: completion.transition.expectedStateVersion + 1,
      },
    },
    reservation.expected.intake,
  );
}

type Binding = z.infer<typeof checkReceiptBindings>[number];
export type SyncCheckSet = Readonly<{
  candidate: SyncCandidate;
  bindings: readonly Binding[];
  receipts: readonly z.infer<typeof machineReceipt>[];
  attempts: Readonly<Record<string, string>>;
}>;
export type SyncReviewRecord = Readonly<{
  id: string;
  approval: SyncReviewApproval;
  completion: RoleCompletionIntent;
  effect: EffectSlot;
}>;
type SyncCommit = SyncRequest &
  Readonly<{
    expectedVersion: number;
    reservationId: string;
    candidate: SyncCandidate;
    commit: string;
    checkBindings: readonly Binding[];
    reviewId: string;
  }>;
type SyncCommitFacts = SyncFacts &
  Readonly<{
    candidate: SyncCandidate | null;
    checks: SyncCheckSet | null;
    review: SyncReviewRecord | null;
    effectSlot: EffectSlot | null;
    resolution?: ResolutionFacts;
  }>;
function matchesPreview(
  candidate: SyncCandidate,
  f: Pick<SyncCommitFacts, "preview" | "ancestors" | "resolution">,
) {
  const p = f.preview;
  const a = f.ancestors;
  if (
    !p ||
    !a ||
    !onBranches(p, candidate) ||
    p.previewId !== candidate.previewId ||
    p.observedVersion !== candidate.previewVersion ||
    p.base !== candidate.base ||
    a.base !== p.base ||
    a.taskHead !== p.taskHead ||
    a.mainTip !== p.mainTip
  )
    return false;
  if (p.kind === "clean")
    return candidate.tree === p.tree && candidate.resolution === null;
  const resolution = f.resolution;
  const observed = resolution?.observation;
  if (
    p.ambiguous ||
    !resolution ||
    !observed ||
    !same(p.hunks, observed.packet.hunks) ||
    !same(p.targetHistory, observed.packet.targetHistory)
  )
    return false;
  const result = decideResolution(observed, resolution);
  return result.kind === "prepare-checks" && same(result.candidate, candidate);
}
type Pinned = Extract<ReturnType<typeof pin>, { kind: "pinned" }>;
interface SyncJvmBuildLookup {
  /** Read live Git facts for this exact subject and current pin from trusted custody. */
  syncJvmBuildFacts?(subject: SyncCheckSubject): JvmBuildFacts | null;
}
interface HistoricalSyncJvmBuildLookup {
  /** Read independently verified facts from the original reserved checkout.
   * Recover a post-sync attempt against its original durable merge receipt. */
  historicalSyncJvmBuildFacts?(attempt: SyncCheckAttempt): JvmBuildFacts | null;
}
type SyncLookup = SyncPlanLookup &
  SyncCheckLookup &
  RecoverySupersessionLookup &
  SyncJvmBuildLookup &
  HistoricalSyncJvmBuildLookup;

function historicalSyncCheckMatches(
  record: SyncCheckRecord,
  version: number,
  source: HistoricalSyncJvmBuildLookup,
) {
  const { attempt, execution } = record;
  return matchingSyncCheck(
    attempt.subject,
    execution.receipt,
    version,
    record,
    attempt.recipe.name === "npm-test"
      ? undefined
      : source.historicalSyncJvmBuildFacts?.(attempt),
  );
}
type ReviewSubject = Readonly<{
  pinned: Pinned;
  candidate: SyncCandidate;
  subjectId: string;
  generation: number;
  previousReceipts: readonly string[];
  previousAttempts: readonly string[];
}> &
  (
    | Readonly<{ purpose: "pre-sync" }>
    | Readonly<{ purpose: "post-sync"; syncHead: SyncHeadReceipt }>
  );
type ReviewBasis = ReviewSubject &
  Readonly<{
    checks: SyncCheckSet;
    stageCheckGate: StageCheckGate;
    stageReview: StageReviewBinding;
    checkRecords: readonly SyncCheckRecord[];
  }>;
type CandidateFacts = Pick<
  SyncCommitFacts,
  "preview" | "ancestors" | "resolution" | "candidate" | "checks"
>;

function syncCheckSubject(b: ReviewSubject): SyncCheckSubject {
  const {
    repository,
    taskRef,
    taskHead,
    mainRef,
    mainTip,
    previewId,
    targetPinId,
    tree,
  } = b.candidate;
  return {
    owner: b.pinned.owner,
    binding: {
      repository,
      taskRef,
      taskHead,
      mainRef,
      mainTip,
      previewId,
      targetPinId,
    },
    tree,
    phase: b.purpose,
    sourceId: b.subjectId,
    generation: b.generation,
  };
}

function currentSyncBuildFacts(
  basis: ReviewSubject,
  subject: SyncCheckSubject,
  source: SyncJvmBuildLookup,
) {
  if (basis.pinned.active.profile.version === 1) return undefined;
  const observed = source.syncJvmBuildFacts?.(subject);
  if (!observed || basis.purpose === "pre-sync") return observed;
  // The trusted read supplies Git observations. Only the recovered sync receipt
  // can identify which durable merge the post-sync subject came from.
  const { id, owner, head, candidate, parents } = basis.syncHead;
  const receipt = observed.syncHead;
  return receipt?.id === id &&
    receipt.owner?.runId === owner.runId &&
    receipt.owner?.planRef === owner.planRef &&
    receipt.head === head &&
    receipt.candidate === candidate &&
    same(receipt.parents, parents) &&
    same(observed.observedParents, parents)
    ? observed
    : null;
}

const parseSyncCheckBindings = checkReceiptBindings.safeParse;
const parseSyncCheckReceipts = z.array(machineReceipt).safeParse;

function checkedBasis(
  basis: ReviewSubject,
  checks: SyncCheckSet | null,
  version: number,
  source: SyncLookup,
) {
  const { pinned, candidate, previousReceipts, previousAttempts } = basis;
  const subject = syncCheckSubject(basis);
  const gate = source.stageCheckGate?.(stageCheckKey(subject));
  const blocked = stageCheckBlock(gate, subject);
  if (blocked || !gate)
    return paused(blocked ?? "stage-check-status-unverified");
  if (
    !checks ||
    !same(checks.candidate, candidate) ||
    new Set(Object.values(checks.attempts)).size !== checks.bindings.length
  )
    return rejected("sync-checks-unverified");

  const bindings = parseSyncCheckBindings(checks.bindings);
  const receipts = parseSyncCheckReceipts(checks.receipts);
  if (!bindings.success || !receipts.success)
    return rejected("sync-checks-unverified");

  const profile = pinned.active.profile;
  const jvmBuildFacts = currentSyncBuildFacts(basis, subject, source);
  const checkRecords: SyncCheckRecord[] = [];
  for (const binding of bindings.data) {
    const receipt = receipts.data.find(
      (entry) => entry.id === binding.receiptId,
    );
    const record = receipt && source.syncCheck?.(receipt.attemptId);
    if (
      !receipt ||
      !record ||
      previousReceipts.includes(receipt.id) ||
      previousAttempts.includes(receipt.attemptId) ||
      !matchingSyncCheck(subject, receipt, version, record, jvmBuildFacts) ||
      (profile.version === 2 &&
        (!same(record.attempt.checker, profile.checker) ||
          !profile.checks.some((recipe) =>
            same(record.attempt.recipe, recipe),
          )))
    )
      return rejected("sync-checks-unverified");
    checkRecords.push(record);
  }
  if (
    !checksEvidenceComplete(
      profile,
      { scope: "stage" },
      bindings.data,
      receipts.data,
      {
        runId: pinned.owner.runId,
        planRef: pinned.owner.planRef,
        candidate: candidate.tree,
        attempts: checks.attempts,
        jvmBuild: checkRecords[0]?.attempt.jvmBuild,
      },
    )
  )
    return rejected("sync-checks-unverified");

  const stageReview: StageReviewBinding = {
    subject,
    checks: checkRecords.map(checkBinding),
  };
  if (!stageCheckAllowsReview(gate, stageReview))
    return rejected("sync-checks-superseded");
  return {
    kind: "checked" as const,
    basis: {
      ...basis,
      checks,
      checkRecords,
      stageReview,
      stageCheckGate: gate,
    },
  };
}
function preSyncSubject(
  c: SyncRequest,
  f: SyncFacts & CandidateFacts,
  port: SyncPlanLookup,
) {
  const pinned = pin(c, f, port);
  if (pinned.kind !== "pinned") return pinned;
  if (f.uncertain) return paused("effect-uncertain");
  if (pinned.chain.cards.length !== pinned.active.plan.cards.length)
    return paused("sync-cards-pending");
  const { candidate } = f;
  if (
    !candidate ||
    !onBranches(candidate, c.branch) ||
    !same(candidate.owner, pinned.owner) ||
    candidate.targetPinId !== pinned.targetPinId ||
    !matchesPreview(candidate, f) ||
    candidate.taskHead === candidate.mainTip ||
    !validVersion(candidate.previewVersion) ||
    candidate.previewVersion > f.stateVersion
  )
    return rejected("sync-candidate-unverified");
  const resolution = candidate.resolution;
  const basis: ReviewSubject = {
    pinned,
    candidate,
    purpose: "pre-sync",
    subjectId: candidate.previewId,
    generation: resolution?.recordedVersion ?? candidate.previewVersion,
    previousReceipts: [
      ...pinned.chain.receipts,
      ...pinned.priorSyncs.flatMap((receipt) => [
        receipt.id,
        receipt.reviewId,
        ...receipt.checkReceiptIds,
      ]),
      ...(resolution
        ? [resolution.observationId, resolution.resultEventId]
        : []),
    ],
    previousAttempts: [
      ...pinned.chain.attempts,
      ...pinned.priorSyncs.flatMap((receipt) => [
        receipt.reviewAttemptId,
        ...receipt.checkAttemptIds,
      ]),
      ...(resolution ? [resolution.attemptId] : []),
    ],
  };
  return { kind: "checkable" as const, basis };
}
function preSyncBasis(
  c: SyncRequest,
  f: SyncFacts & CandidateFacts,
  port: SyncLookup,
) {
  const result = preSyncSubject(c, f, port);
  return result.kind === "checkable"
    ? checkedBasis(result.basis, f.checks, f.stateVersion, port)
    : result;
}

function validateReviewAssignment(
  a: ModelAssignment,
  b: ReviewBasis,
): SyncReviewApproval | null {
  const { pinned, candidate, checks } = b;
  const contributors = [
    ...new Set([
      pinned.active.profile.identity.operator,
      ...pinned.chain.authors.map((author) => author.actor),
      ...(candidate.resolution ? [candidate.resolution.worker] : []),
    ]),
  ];
  const worker =
    candidate.resolution?.worker ?? pinned.active.profile.identity.operator;
  const {
    repository,
    taskRef,
    taskHead,
    mainRef,
    mainTip,
    previewId,
    targetPinId,
  } = candidate;
  const binding: SyncBinding = {
    repository,
    taskRef,
    taskHead,
    mainRef,
    mainTip,
    previewId,
    targetPinId,
  };
  const checkReceipts = checks.bindings.map((item) => item.receiptId);
  const checkAttempts = checks.bindings.map(
    (item) => checks.attempts[item.recipeId]!,
  );
  if (
    !sameOwner(a, pinned.owner) ||
    a.role !== "reviewer" ||
    a.scope.kind !== "stage" ||
    [a.actor, a.id, a.attemptId, a.reviewId].some(
      (value) => !id.safeParse(value).success,
    ) ||
    !a.reviewId ||
    a.generation !== 1 ||
    a.profileId !== pinned.active.profile.id ||
    a.input !== candidate.tree ||
    a.files.length ||
    a.worktree.access !== "read" ||
    contributors.includes(a.actor) ||
    [...b.previousReceipts, ...checkReceipts].includes(a.reviewId) ||
    [...b.previousAttempts, ...checkAttempts].includes(a.attemptId) ||
    !same(a.requested, pinned.active.profile.roles.reviewer) ||
    !same(a.reviewSubject, {
      worker,
      ref: taskRef,
      head: taskHead,
      claimId: null,
      generation: null,
      workerAttemptId: null,
    })
  )
    return null;
  return {
    kind: "sync-review",
    assignment: a,
    binding,
    purpose: b.purpose,
    subjectId: b.subjectId,
    stageReview: b.stageReview,
    checkRecords: b.checkRecords,
    contributors,
    approvalProofId: pinned.active.approval!.proofId,
    planReviewId: pinned.active.review!.receiptId,
  };
}
function verifiedReview(record: SyncReviewRecord | null, b: ReviewBasis) {
  if (
    !record ||
    !same(
      record.approval,
      validateReviewAssignment(record.approval.assignment, b),
    )
  )
    return false;
  return reviewMatchesCompletion(
    record.id,
    record.approval,
    record.completion,
    record.effect,
  );
}
const reviewSubmission = z.strictObject({
  reviewId: id,
  reviewer: id,
  ref: id,
  tree: gitObject,
  findings: z.array(z.unknown()),
});
function reviewMatchesCompletion(
  idValue: string,
  a: SyncReviewApproval,
  r: RoleCompletionIntent,
  effect: EffectSlot,
) {
  const t = r.expected.reservation.target;
  const o = r.evidence.observation;
  const subject = a.stageReview.subject;
  const submission =
    o.result.kind === "review"
      ? reviewSubmission.safeParse(o.result.submission)
      : null;
  return (
    effect.state === "observed" &&
    same(effect.reservation, r.expected.reservation) &&
    idValue === a.assignment.reviewId &&
    r.state === "review-evidence" &&
    r.effect === "observed" &&
    r.evidence.review?.kind === "passed" &&
    o.exit === "stopped" &&
    submission?.success === true &&
    submission.data.reviewId === idValue &&
    submission.data.reviewer === a.assignment.actor &&
    submission.data.ref === subject.binding.taskRef &&
    submission.data.tree === subject.tree &&
    same(t.assignment, a.assignment) &&
    same(t.sync, a.binding) &&
    same(t.stageReview, a.stageReview) &&
    r.transition.expectedStateVersion >
      r.expected.reservation.expectedVersion &&
    a.checkRecords.every(
      (record) =>
        record.recordedVersion <= r.expected.reservation.expectedVersion,
    ) &&
    sameOwner(r.expected.reservation.owner, a.assignment) &&
    sameOwner(subject.owner, a.assignment) &&
    r.transition.runId === a.assignment.runId &&
    r.transition.planRef === a.assignment.planRef &&
    same(subject.binding, a.binding) &&
    subject.phase === a.purpose &&
    subject.sourceId === a.subjectId &&
    same(o.assignment, a.assignment) &&
    o.reservationId === r.expected.reservation.id &&
    r.transition.result === "completed" &&
    r.transition.attemptId === t.assignment.attemptId &&
    r.event.attemptId === t.assignment.attemptId &&
    r.event.id === r.transition.eventId &&
    r.event.transitionId === r.transition.id &&
    r.event.runId === a.assignment.runId &&
    r.event.planRef === a.assignment.planRef &&
    r.event.evidenceIds.includes(o.observationId) &&
    same(r.event.evidenceIds, r.transition.evidenceIds)
  );
}
type SyncReviewFacts = SyncFacts &
  CandidateFacts &
  Readonly<{
    workerEffects: readonly unknown[];
    reviewSlot: SyncReviewApproval | null;
    syncHead?: StoredSync;
    observedSync?: CommitObservation;
  }>;
function validateSyncReviewInput(
  expectedVersion: number,
  assignment: ModelAssignment,
  f: SyncReviewFacts,
  basis: ReviewBasis,
) {
  if (
    !validVersion(expectedVersion) ||
    expectedVersion !== f.stateVersion ||
    f.reviewSlot !== null ||
    f.workerEffects.length ||
    !validVersion(f.sessionsStarted) ||
    f.sessionsStarted >= basis.pinned.active.profile.limits.sessions ||
    !usdAmount.nullable().safeParse(f.spentUsd).success ||
    budgetStatus(f.spentUsd, basis.pinned.active.profile.limits.budgetUsd) !==
      "available"
  )
    return rejected("sync-review-unavailable");
  const approval = validateReviewAssignment(assignment, basis);
  if (!approval) return rejected("sync-review-unverified");
  return { kind: "validated" as const, approval, slot: f.reviewSlot };
}

/** A sync review is a regular read-only model assignment with its own attempt and
 * checked subject, independent of the F3b card/stage HEAD assumptions. */
export function decideSyncReview(
  c: Readonly<{
    request: SyncRequest;
    purpose: "pre-sync" | "post-sync";
    expectedVersion: number;
    assignment: ModelAssignment;
  }>,
  f: SyncReviewFacts,
  port: SyncLookup,
) {
  const result =
    c.purpose === "pre-sync"
      ? preSyncBasis(c.request, f, port)
      : postSyncBasis(c.request, f, port);
  if (result.kind !== "checked") return result;
  const basis: ReviewBasis = result.basis;
  const input = validateSyncReviewInput(
    c.expectedVersion,
    c.assignment,
    f,
    basis,
  );
  if (input.kind !== "validated") return input;
  const { approval, slot } = input;
  // The adapter CASes the checked subject, full contributor inventory, role slot,
  // current refs, counters and assignment with the reservation of this role.
  return snapshot({
    kind: "eligible" as const,
    approval,
    expected: {
      version: f.stateVersion,
      slot,
      candidate: basis.candidate,
      checks: basis.checks,
      sessionsStarted: f.sessionsStarted,
      spentUsd: f.spentUsd,
      stageCheckGate: basis.stageCheckGate ?? null,
      ...(basis.pinned.verifiedApproval
        ? { verifiedApproval: basis.pinned.verifiedApproval }
        : {}),
    },
  });
}
export interface SyncReviewPort
  extends SyncCheckLookup, SyncJvmBuildLookup, SyncApprovalLookup {
  /** CAS the recorded role transition, effect and the exact durable review approval with
   * the current authoritative check receipts and stage gate before storing this receipt.
   * Compare the verified JVM approval and revalidate live Git facts against the
   * recorded check seals under the write guard. */
  apply(
    record: SyncReviewRecord,
    expectedVersion: number,
    gate: StageCheckGate,
    verifiedApproval?: VerifiedSyncApproval,
  ): Promise<"recorded" | "conflict">;
}

function validateReviewChecks(
  expectedVersion: number,
  version: number,
  review: SyncReviewRecord,
  port: SyncReviewPort,
) {
  const { approval, completion } = review;
  const stageReview = approval.stageReview;
  const gate = port.stageCheckGate?.(stageCheckKey(stageReview.subject));
  const blocked = stageCheckBlock(gate, stageReview.subject);
  if (blocked || !gate)
    return paused(blocked ?? "stage-check-status-unverified");
  if (
    !validVersion(expectedVersion) ||
    expectedVersion !== version ||
    expectedVersion <= completion.transition.expectedStateVersion ||
    !stageCheckAllowsReview(gate, stageReview) ||
    !same(approval.checkRecords.map(checkBinding), stageReview.checks)
  )
    return rejected("sync-review-unverified");

  const jvmBuildFacts = approval.checkRecords.some(
    ({ attempt }) => attempt.recipe.name !== "npm-test",
  )
    ? port.syncJvmBuildFacts?.(stageReview.subject)
    : undefined;
  if (
    !approval.checkRecords.every(
      (record) =>
        record.execution.receipt.passed &&
        same(port.syncCheck?.(record.attempt.id), record) &&
        matchingSyncCheck(
          stageReview.subject,
          record.execution.receipt,
          completion.expected.reservation.expectedVersion,
          record,
          jvmBuildFacts,
        ),
    )
  )
    return rejected("sync-review-unverified");
  return { kind: "validated" as const, gate };
}

function validateReviewPromotionApproval(
  plan: PlanCommand | undefined,
  expectedVersion: number,
  version: number,
  approval: SyncReviewApproval,
  source: SyncApprovalLookup,
) {
  const active = plan?.state.history.at(-1);
  if (
    !plan ||
    active?.profile.version !== 2 ||
    expectedVersion !== version ||
    plan.state.runId !== approval.assignment.runId ||
    plan.planRef !== approval.assignment.planRef ||
    active.approval?.proofId !== approval.approvalProofId ||
    active.review?.receiptId !== approval.planReviewId
  )
    return null;
  const authorization = syncPlanAuthorization(
    plan,
    approval.assignment.repository,
    active.head,
    version,
    source,
  );
  return authorization.kind === "eligible"
    ? (authorization.verifiedApproval ?? null)
    : null;
}

export async function recordSyncReview(
  c: Readonly<{ expectedVersion: number; reviewId: string }>,
  f: Readonly<{
    version: number;
    approval: SyncReviewApproval;
    completion: RoleCompletionIntent;
    effect: EffectSlot | null;
    previous: SyncReviewRecord | null;
    /** The plan snapshot observed alongside the current effect's version. */
    plan?: PlanCommand;
  }>,
  port: SyncReviewPort,
) {
  const { approval, completion, effect } = f;
  if (
    !effect ||
    !reviewMatchesCompletion(c.reviewId, approval, completion, effect)
  )
    return rejected("sync-review-unverified");
  const review = { id: c.reviewId, approval, completion, effect };
  if (f.previous)
    return same(review, f.previous)
      ? snapshot({ kind: "duplicate" as const, reviewId: c.reviewId })
      : rejected("sync-review-conflict");

  const requiresCurrentApproval =
    f.plan?.state.history.at(-1)?.profile.version === 2 ||
    approval.checkRecords.some(
      ({ attempt }) => attempt.recipe.name !== "npm-test",
    );
  const verifiedApproval = requiresCurrentApproval
    ? validateReviewPromotionApproval(
        f.plan,
        c.expectedVersion,
        f.version,
        approval,
        port,
      )
    : null;
  if (requiresCurrentApproval && !verifiedApproval)
    return rejected("sync-review-unverified");

  const checks = validateReviewChecks(
    c.expectedVersion,
    f.version,
    review,
    port,
  );
  if (checks.kind !== "validated") return checks;
  return (await port.apply(
    snapshot(review),
    c.expectedVersion,
    snapshot(checks.gate),
    ...(verifiedApproval ? [verifiedApproval] : []),
  )) === "recorded"
    ? snapshot({ kind: "recorded" as const, reviewId: c.reviewId })
    : rejected("sync-state-conflict");
}
type SyncEffect = EffectReservation<Extract<EffectTarget, { kind: "sync" }>>;

function canReserveSyncEffect(slot: EffectSlot | null, next: SyncEffect) {
  if (!slot) return slot === null;
  const previous = slot.reservation;
  return (
    slot.state === "verified-absent" &&
    previous.target.kind === "sync" &&
    validEffectReservation(previous) &&
    previous.id !== next.id &&
    previous.expectedVersion + 1 < next.expectedVersion &&
    sameOwner(previous.owner, next.owner) &&
    same(effectKey(previous), effectKey(next)) &&
    differentForwardPin(previous.target.binding, next.target.binding)
  );
}

function validateSyncCommitInput(
  c: SyncCommit,
  f: SyncCommitFacts,
  basis: ReviewBasis,
) {
  const { candidate, checks } = basis;
  const { commit } = c;
  const review = f.review;
  if (
    c.expectedVersion !== f.stateVersion ||
    !validVersion(c.expectedVersion + 1) ||
    !id.safeParse(c.reservationId).success ||
    !same(c.candidate, candidate) ||
    !gitObject.safeParse(commit).success ||
    commit === candidate.taskHead ||
    commit === candidate.mainTip ||
    !same(c.checkBindings, checks.bindings) ||
    !review ||
    review.id !== c.reviewId ||
    !verifiedReview(review, basis)
  )
    return rejected("sync-evidence-unverified");
  return { kind: "validated" as const, commit, review };
}

/** Only this commit effect updates the task ref. The local main ref and both ordered parents
 * must remain pinned through the adapter's compare-and-set. */
export function decideSyncCommit(
  c: SyncCommit,
  f: SyncCommitFacts,
  port: SyncLookup,
) {
  const result = preSyncBasis(c, f, port);
  if (result.kind !== "checked") return result;
  const { basis } = result;
  const input = validateSyncCommitInput(c, f, basis);
  if (input.kind !== "validated") return input;
  const { commit, review } = input;
  const { candidate, pinned, checks } = basis;

  const reservation: SyncEffect = {
    id: c.reservationId,
    expectedVersion: c.expectedVersion,
    owner: pinned.owner,
    target: {
      kind: "sync",
      binding: review.approval.binding,
      stageReview: review.approval.stageReview,
      update: {
        ref: candidate.taskRef,
        commit,
        tree: candidate.tree,
        parents: [candidate.taskHead, candidate.mainTip],
        mainTip: candidate.mainTip,
      },
    },
  };
  if (!canReserveSyncEffect(f.effectSlot, reservation))
    return rejected("sync-effect-slot-unavailable");
  return snapshot({
    kind: "eligible" as const,
    reservation,
    effectKey: effectKey(reservation),
    expected: {
      candidate,
      checks,
      review,
      stageCheckGate: basis.stageCheckGate,
      checkRecords: basis.checkRecords,
      effectSlot: f.effectSlot,
      pin: f.targetPin ?? null,
      ...(pinned.verifiedApproval
        ? { verifiedApproval: pinned.verifiedApproval }
        : {}),
      ...(pinned.priorSyncs.length ? { priorSyncs: pinned.priorSyncs } : {}),
    },
  });
}

type CommitIdentity = Branches & Readonly<{ commit: string; tree: string }>;
type CommitObservation = CommitIdentity &
  Readonly<{ parents: readonly string[]; clean: boolean }>;
export function verifySyncCommit(
  expected: CommitIdentity,
  observed: CommitObservation | null,
) {
  if (
    !observed ||
    expected.taskRef === "refs/heads/main" ||
    expected.mainRef !== "refs/heads/main" ||
    expected.taskHead === expected.mainTip ||
    observed.taskHead !== expected.commit ||
    !onBranches({ ...expected, taskHead: expected.commit }, observed) ||
    !observed.clean ||
    observed.commit !== expected.commit ||
    observed.tree !== expected.tree ||
    !same(observed.parents, [expected.taskHead, expected.mainTip])
  )
    return paused("sync-effect-uncertain");
  return snapshot({ kind: "verified" as const, observation: observed });
}

type SyncIntent = Extract<
  ReturnType<typeof decideSyncCommit>,
  { kind: "eligible" }
>;
export interface SyncCommitPort {
  /** Compare the current refs and authorized pin, complete check records, bound review,
   * stage gate, run version and logical effect slot. Reserve the unused effect ID and
   * advance the active slot atomically. Preserve any exact absent predecessor and its
   * settlement observations as history, including its original reservation ID.
   * For JVM, compare the verified approval and revalidate live Git facts against the seals. */
  apply(intent: SyncIntent): Promise<"recorded" | "conflict">;
}

export async function reserveSyncCommit(
  command: SyncCommit,
  facts: SyncCommitFacts,
  source: SyncLookup,
  port: SyncCommitPort,
) {
  const decision = decideSyncCommit(command, facts, source);
  if (decision.kind !== "eligible") return decision;
  return (await port.apply(decision)) === "recorded"
    ? snapshot({
        kind: "reserved" as const,
        reservationId: decision.reservation.id,
      })
    : rejected("sync-state-conflict");
}

type StoredSync = Readonly<{
  intent: SyncIntent;
  status:
    "reserved" | "executing" | "uncertain" | "verified-absent" | "recorded";
  receipt: SyncHeadReceipt | null;
}>;
type SyncHeadCommand = Readonly<{
  expectedVersion: number;
  reservationId: string;
  receiptId: string;
}>;

function validateSyncHeadInput(c: SyncHeadCommand, s: StoredSync | null) {
  const t = s?.intent.reservation.target;
  if (
    !s ||
    t?.kind !== "sync" ||
    s.status === "reserved" ||
    s.status === "verified-absent" ||
    s.intent.reservation.id !== c.reservationId ||
    !id.safeParse(c.receiptId).success ||
    !validVersion(c.expectedVersion) ||
    t.update.parents.length !== 2
  )
    return rejected("sync-reservation-unverified");
  const [taskHead, mainTip] = t.update.parents;
  const { candidate, review } = s.intent.expected;
  if (
    t.update.mainTip !== mainTip ||
    !same(t.binding, review.approval.binding) ||
    !same(t.stageReview, review.approval.stageReview) ||
    candidate.taskHead !== taskHead ||
    candidate.mainTip !== mainTip ||
    candidate.taskRef !== t.update.ref ||
    candidate.tree !== t.update.tree ||
    !same(candidate.owner, s.intent.reservation.owner)
  )
    return rejected("sync-reservation-unverified");
  return { kind: "validated" as const, sync: s, target: t, taskHead, mainTip };
}

function validateSyncReceiptVersion(
  c: SyncHeadCommand,
  s: StoredSync,
  version: number,
) {
  const recordedVersion =
    s.status === "recorded"
      ? s.receipt?.recordedVersion
      : c.expectedVersion + 1;
  if (
    recordedVersion === undefined ||
    !validVersion(recordedVersion) ||
    recordedVersion <= s.intent.reservation.expectedVersion ||
    (s.status === "recorded" && recordedVersion > version)
  )
    return rejected("sync-receipt-version-unverified");
  return { kind: "validated" as const, recordedVersion };
}

/** Recover only one committed sync from its durable authorized intent and exact Git
 * observation. This proof advances the task HEAD for downstream stage checks and review.
 * It carries no stage verification or owner acceptance. */
export function decideSyncHead(
  c: SyncHeadCommand,
  f: Readonly<{
    version: number;
    sync: StoredSync | null;
    observed: CommitObservation | null;
  }>,
) {
  const input = validateSyncHeadInput(c, f.sync);
  if (input.kind !== "validated") return input;
  const { sync: s, target: t, taskHead, mainTip } = input;
  const { candidate, checks, review } = s.intent.expected;
  const result = verifySyncCommit(
    {
      ...candidate,
      taskHead,
      mainTip,
      commit: t.update.commit,
      tree: t.update.tree,
    },
    f.observed,
  );
  if (result.kind !== "verified") return result;
  const version = validateSyncReceiptVersion(c, s, f.version);
  if (version.kind !== "validated") return version;
  const receipt: SyncHeadReceipt = {
    id: c.receiptId,
    reservationId: c.reservationId,
    recordedVersion: version.recordedVersion,
    owner: candidate.owner,
    taskRef: t.update.ref,
    head: t.update.commit,
    candidate: t.update.tree,
    parents: [taskHead, mainTip],
    previewId: candidate.previewId,
    targetPinId: candidate.targetPinId,
    checkReceiptIds: checks.bindings.map((binding) => binding.receiptId),
    reviewId: review.id,
    reviewAttemptId: review.approval.assignment.attemptId,
    checkAttemptIds: review.approval.stageReview.checks.map(
      (binding) => binding.attemptId,
    ),
  };
  if (s.status === "recorded")
    return same(s.receipt, receipt)
      ? snapshot({ kind: "duplicate" as const, receipt })
      : rejected("sync-receipt-conflict");
  if (
    c.expectedVersion !== f.version ||
    c.expectedVersion <= s.intent.reservation.expectedVersion ||
    s.receipt
  )
    return rejected("sync-state-conflict");
  return snapshot({
    kind: "eligible" as const,
    expected: s,
    observation: result.observation,
    expectedVersion: c.expectedVersion,
    receipt,
    invalidate: ["checks", "review", "verification"] as const,
  });
}

type SyncHeadIntent = Extract<
  ReturnType<typeof decideSyncHead>,
  { kind: "eligible" }
>;
export interface SyncHeadPort {
  /** CAS run state, durable effect and exact observed refs. Persist the receipt, new
   * execution HEAD and invalidations together, once per reservation. */
  apply(intent: SyncHeadIntent): Promise<"recorded" | "conflict">;
}

export async function recordSyncHead(
  c: Parameters<typeof decideSyncHead>[0],
  f: Parameters<typeof decideSyncHead>[1],
  port: SyncHeadPort,
) {
  const decision = decideSyncHead(c, f);
  if (decision.kind !== "eligible") return decision;
  return (await port.apply(decision)) === "recorded"
    ? snapshot({ kind: "recorded" as const, receipt: decision.receipt })
    : rejected("sync-state-conflict");
}

export function matchesSyncedHeadPin(
  receipt: SyncHeadReceipt,
  pin: TargetPin | null | undefined,
): pin is TargetPin {
  return (
    !!pin &&
    sameOwner(pin.owner, receipt.owner) &&
    pin.repository === receipt.owner.repository &&
    pin.taskRef === receipt.taskRef &&
    pin.taskHead === receipt.head &&
    pin.mainTip === receipt.head &&
    pin.id !== receipt.targetPinId
  );
}

/** A new pin at the recorded merge's exact HEAD supersedes the stage subject.
 * The original sync continues to prove the tree, parents and any resolver contribution. */
export function refreshedSyncStageCandidate(
  sync: StoredSync | null | undefined,
  pin: TargetPin | null | undefined,
  version: number,
): SyncCandidate | null {
  const receipt = sync?.receipt;
  if (
    !sync ||
    sync.status !== "recorded" ||
    !receipt ||
    !matchesSyncedHeadPin(receipt, pin) ||
    !validVersion(version) ||
    version <= receipt.recordedVersion
  )
    return null;
  return snapshot({
    ...sync.intent.expected.candidate,
    taskHead: receipt.head,
    mainTip: pin.mainTip,
    base: pin.mainTip,
    previewId: pin.id,
    previewVersion: version,
    targetPinId: pin.id,
  });
}

function postSyncSubject(
  c: SyncRequest,
  f: SyncReviewFacts,
  port: SyncPlanLookup,
) {
  const sync = f.syncHead;
  const stored = sync?.receipt;
  const observed = f.observedSync;
  const refresh =
    f.candidate &&
    refreshedSyncStageCandidate(sync, f.targetPin, f.candidate.previewVersion);
  if (
    !sync ||
    !stored ||
    sync.status !== "recorded" ||
    !observed ||
    f.uncertain ||
    f.workerEffects.length ||
    !onBranches(refresh ? { ...f, mainTip: stored.parents[1] } : f, observed)
  )
    return paused("sync-head-unverified");
  // The original check binds the merge's parents. A renewed pin binds the
  // recorded merge tip through the complete card and sync receipt chain.
  const priorSyncs = f.priorSyncs ?? [];
  const chain = [...priorSyncs, stored];
  const pinned = refresh
    ? pin(c, { ...f, priorSyncs: chain }, port)
    : pin(c, { ...f, taskHead: stored.parents[0] }, port);
  if (pinned.kind !== "pinned") return pinned;
  if (
    pinned.chain.cards.length !== pinned.active.plan.cards.length ||
    !sameOwner(stored.owner, pinned.owner) ||
    stored.head !== f.taskHead ||
    stored.taskRef !== f.taskRef ||
    (refresh
      ? refresh.targetPinId !== pinned.targetPinId ||
        refresh.previewVersion > f.stateVersion
      : stored.targetPinId !== pinned.targetPinId ||
        stored.parents[1] !== f.mainTip)
  )
    return paused("sync-stage-not-ready");
  const recovered = decideSyncHead(
    {
      expectedVersion: f.stateVersion,
      reservationId: stored.reservationId,
      receiptId: stored.id,
    },
    { version: f.stateVersion, sync, observed },
  );
  if (recovered.kind !== "duplicate" || !same(recovered.receipt, stored))
    return paused("sync-head-unverified");
  const candidate = refresh ?? {
    ...sync.intent.expected.candidate,
    taskHead: stored.head,
  };
  if (!same(candidate, f.candidate))
    return rejected("sync-stage-checks-unverified");
  const basis: ReviewSubject = {
    pinned: { ...pinned, priorSyncs },
    candidate,
    syncHead: recovered.receipt,
    generation: refresh?.previewVersion ?? stored.recordedVersion,
    purpose: "post-sync",
    subjectId: refresh?.previewId ?? stored.id,
    previousReceipts: [
      ...pinned.chain.receipts,
      ...chain.flatMap((receipt) => [
        receipt.id,
        receipt.reviewId,
        ...receipt.checkReceiptIds,
      ]),
    ],
    previousAttempts: [
      ...pinned.chain.attempts,
      ...chain.flatMap((receipt) => [
        receipt.reviewAttemptId,
        ...receipt.checkAttemptIds,
      ]),
      ...(candidate.resolution ? [candidate.resolution.attemptId] : []),
    ],
  };
  return { kind: "checkable" as const, basis };
}
function postSyncBasis(c: SyncRequest, f: SyncReviewFacts, port: SyncLookup) {
  const result = postSyncSubject(c, f, port);
  return result.kind === "checkable"
    ? checkedBasis(result.basis, f.checks, f.stateVersion, port)
    : result;
}

type OwnerStageCheckDecision = Readonly<{
  kind: "retry-stage-check";
  id: string;
  actor: string;
  proofId: string;
  subject: SyncCheckSubject;
  failureReceiptId: string;
  attemptId: string;
}>;
type StageRetryCommand = Readonly<{
  request: SyncRequest;
  expectedVersion: number;
  decision: OwnerStageCheckDecision;
}>;
type StageRetryFacts = SyncReviewFacts &
  Readonly<{ ownerDecision: OwnerStageCheckDecision | null }>;

function validateStageRetryInput(
  c: StageRetryCommand,
  f: StageRetryFacts,
  source: SyncLookup,
) {
  const result =
    c.decision.subject.phase === "pre-sync"
      ? preSyncSubject(c.request, f, source)
      : postSyncSubject(c.request, f, source);
  if (result.kind !== "checkable") return result;
  const subject = syncCheckSubject(result.basis);
  const decision = c.decision;
  const gate = source.stageCheckGate?.(stageCheckKey(subject));
  const failure = gate?.failures.find(
    (entry) => entry.receiptId === decision.failureReceiptId,
  );
  const recorded = failure ? source.syncCheck?.(failure.attemptId) : null;
  if (
    !gate ||
    !canAdoptStageSubject(gate, subject) ||
    !failure ||
    !recorded ||
    gate.pending.some(
      (entry) =>
        entry.recipe.recipeId === failure.recipeId ||
        entry.id === decision.attemptId,
    ) ||
    (gate.retry &&
      (same(gate.subject, subject) ||
        gate.retry.id === decision.id ||
        gate.retry.attemptId === decision.attemptId ||
        gate.pending.some((entry) => entry.id === gate.retry?.attemptId))) ||
    !same(stageCheckKey(recorded.attempt.subject), stageCheckKey(subject)) ||
    recorded.attempt.id !== failure.attemptId ||
    recorded.execution.receipt.passed ||
    recorded.execution.receipt.id !== failure.receiptId ||
    recorded.execution.receipt.recipeId !== failure.recipeId ||
    recorded.recordedVersion !== failure.recordedVersion ||
    !historicalSyncCheckMatches(recorded, f.stateVersion, source)
  )
    return rejected("stage-retry-unverified");

  if (
    c.expectedVersion !== f.stateVersion ||
    !validVersion(c.expectedVersion + 1) ||
    !same(decision, f.ownerDecision) ||
    decision.kind !== "retry-stage-check" ||
    decision.actor !== c.request.plan.operator ||
    !same(decision.subject, subject) ||
    [decision.id, decision.proofId, decision.attemptId].some(
      (value) => !id.safeParse(value).success,
    ) ||
    gate.failures.some((entry) => entry.attemptId === decision.attemptId) ||
    result.basis.previousAttempts.includes(decision.attemptId) ||
    source.syncCheck?.(decision.attemptId)
  )
    return rejected("stage-retry-unverified");
  const { pinned } = result.basis;
  const verifiedApproval = pinned.verifiedApproval;
  const retryBuild = verifiedApproval
    ? prepareSyncCheckAttempt(
        decision.attemptId,
        failure.recipeId,
        c.expectedVersion,
        subject,
        pinned.active.profile,
        decision.id,
        currentSyncBuildFacts(result.basis, subject, source),
      )?.jvmBuild
    : undefined;
  if (verifiedApproval && !retryBuild)
    return rejected("stage-retry-unverified");
  return {
    kind: "validated" as const,
    gate,
    subject,
    failure,
    decision,
    recorded,
    verifiedApproval,
    retryBuild,
  };
}

/** Record a trusted human decision for one failed stage recipe and one new attempt.
 * The adapter compares the exact owner authentication and stage gate with the
 * version. For JVM it also compares the current plan approval, historical failed
 * check and live Git facts for the retry subject under that write guard. */
export function decideStageCheckRetry(
  c: StageRetryCommand,
  f: StageRetryFacts,
  source: SyncLookup,
) {
  const input = validateStageRetryInput(c, f, source);
  if (input.kind !== "validated") return input;
  const { gate, subject, failure, decision } = input;
  const next: StageCheckGate = {
    ...gate,
    subject,
    current: same(gate.subject, subject) ? gate.current : [],
    retry: {
      id: decision.id,
      actor: decision.actor,
      proofId: decision.proofId,
      attemptId: decision.attemptId,
      recipeId: failure.recipeId,
      failureReceiptId: failure.receiptId,
      authorizedVersion: c.expectedVersion + 1,
    },
  };
  return snapshot({
    kind: "eligible" as const,
    expectedVersion: c.expectedVersion,
    expected: gate,
    decision,
    next,
    ...(input.verifiedApproval
      ? {
          verifiedApproval: input.verifiedApproval,
          failure: input.recorded,
          retryBuild: input.retryBuild,
        }
      : {}),
  });
}

type StageRetryIntent = Extract<
  ReturnType<typeof decideStageCheckRetry>,
  { kind: "eligible" }
>;
export interface StageRetryPort {
  apply(intent: StageRetryIntent): Promise<"recorded" | "conflict">;
}
export async function recordStageCheckRetry(
  c: Parameters<typeof decideStageCheckRetry>[0],
  f: Parameters<typeof decideStageCheckRetry>[1],
  source: SyncLookup,
  port: StageRetryPort,
) {
  const result = decideStageCheckRetry(c, f, source);
  if (result.kind !== "eligible") return result;
  return (await port.apply(result)) === "recorded"
    ? snapshot({ kind: "recorded" as const, retryId: result.decision.id })
    : rejected("sync-state-conflict");
}

/** Convert the same owner exception into one exact check retry, only after the
 * isolated resolver's terminal output is the currently verified candidate. */
function admitConflictRecoveryCheck(
  gate: StageCheckGate,
  basis: ReviewSubject,
  subject: SyncCheckSubject,
  command: Readonly<{
    attemptId: string;
    recipeId: string;
    expectedVersion: number;
  }>,
) {
  const recovery = gate.conflictRecovery;
  const resolution = basis.candidate.resolution;
  const permit = recovery?.permit;
  if (
    basis.purpose !== "pre-sync" ||
    !permit ||
    recovery.state !== "reserved" ||
    !resolution ||
    resolution.recoveryId !== permit.id ||
    resolution.attemptId !== permit.attemptId ||
    resolution.assignmentId !== permit.assignmentId ||
    !same(subject.binding, permit.binding) ||
    !sameOwner(subject.owner, permit.owner) ||
    command.attemptId !== permit.checkAttemptId ||
    command.recipeId !== permit.recipeId ||
    permit.authorizedVersion > command.expectedVersion ||
    gate.pending.length ||
    gate.retry ||
    !canAdoptStageSubject(gate, subject) ||
    !gate.failures.some(
      (failure) =>
        failure.recipeId === permit.recipeId &&
        failure.receiptId === permit.failureReceiptId,
    )
  )
    return gate;
  const next: StageCheckGate = {
    ...gate,
    subject,
    current: same(gate.subject, subject) ? gate.current : [],
    conflictRecovery: { permit, state: "check-admitted" },
    retry: {
      id: permit.id,
      actor: permit.actor,
      proofId: permit.proofId,
      attemptId: permit.checkAttemptId,
      recipeId: permit.recipeId,
      failureReceiptId: permit.failureReceiptId,
      authorizedVersion: permit.authorizedVersion,
    },
  };
  return next;
}

type SyncCheckCommand = Readonly<{
  request: SyncRequest;
  purpose: "pre-sync" | "post-sync";
  expectedVersion: number;
  recipeId: string;
  attemptId: string;
}>;
type SyncCheckFacts = SyncReviewFacts &
  Readonly<{ checkSlot: SyncCheckAttempt | null }>;

function validateSyncCheckInput(
  c: SyncCheckCommand,
  f: SyncCheckFacts,
  source: SyncLookup,
) {
  const result =
    c.purpose === "pre-sync"
      ? preSyncSubject(c.request, f, source)
      : postSyncSubject(c.request, f, source);
  if (result.kind !== "checkable") return result;
  if (
    c.expectedVersion !== f.stateVersion ||
    f.checkSlot !== null ||
    f.workerEffects.length ||
    result.basis.previousAttempts.includes(c.attemptId)
  )
    return rejected("sync-check-attempt-unavailable");
  const subject = syncCheckSubject(result.basis);
  const key = stageCheckKey(subject);
  const expectedGate = source.stageCheckGate?.(key);
  if (
    expectedGate === undefined ||
    (expectedGate && !same(stageCheckKey(expectedGate.subject), key))
  )
    return paused("stage-check-status-unverified");
  return {
    kind: "validated" as const,
    basis: result.basis,
    subject,
    key,
    expectedGate,
  };
}

function stageCheckReservationBlock(
  c: SyncCheckCommand,
  subject: SyncCheckSubject,
  gate: StageCheckGate,
) {
  const retry = gate.retry;
  if (
    (gate.failures.length || retry) &&
    (!retry ||
      !same(gate.subject, subject) ||
      retry.attemptId !== c.attemptId ||
      retry.recipeId !== c.recipeId ||
      retry.authorizedVersion > c.expectedVersion ||
      !gate.failures.some(
        (failure) =>
          failure.receiptId === retry.failureReceiptId &&
          failure.recipeId === retry.recipeId,
      ))
  )
    return paused("mandatory-stage-check-failed");
  if (
    gate.pending.some(
      (entry) =>
        entry.recipe.recipeId === c.recipeId || entry.id === c.attemptId,
    )
  )
    return paused("mandatory-stage-check-pending");
  if (!canAdoptStageSubject(gate, subject))
    return paused("stage-check-subject-stale");
  return null;
}

/** Reserve an exact check attempt before the adapter starts the independent checker.
 * CAS the current run version, subjects, recipe and unique attempt ID. For JVM,
 * compare the verified approval and revalidate live Git facts against the attempt seal. */
export function decideSyncCheck(
  c: SyncCheckCommand,
  f: SyncCheckFacts,
  source: SyncLookup,
) {
  const input = validateSyncCheckInput(c, f, source);
  if (input.kind !== "validated") return input;
  const { basis, subject, key, expectedGate } = input;
  const gate = admitConflictRecoveryCheck(
    expectedGate ?? newStageCheckGate(subject),
    basis,
    subject,
    c,
  );
  const blocked = stageCheckReservationBlock(c, subject, gate);
  if (blocked) return blocked;
  const jvmBuildFacts = currentSyncBuildFacts(basis, subject, source);
  const attempt = prepareSyncCheckAttempt(
    c.attemptId,
    c.recipeId,
    c.expectedVersion,
    subject,
    basis.pinned.active.profile,
    gate.retry?.id ?? null,
    jvmBuildFacts,
  );
  const next = attempt && reserveStageCheck(gate, attempt, jvmBuildFacts);
  // Reserve the attempt and replace/insert the stable gate in one CAS. A new
  // preview or pin can invalidate evidence but cannot insert a second stage index.
  return attempt && next
    ? snapshot({
        kind: "eligible" as const,
        attempt,
        stageKey: key,
        expectedGate,
        stageCheckGate: next,
        ...(basis.pinned.verifiedApproval
          ? { verifiedApproval: basis.pinned.verifiedApproval }
          : {}),
      })
    : rejected("sync-check-attempt-unverified");
}

type StageFacts = SyncReviewFacts &
  Readonly<{ review: SyncReviewRecord | null }>;
type StageCommand = Readonly<{
  request: SyncRequest;
  expectedVersion: number;
  verificationId: string;
  eventId: string;
}>;
function validateStageVerificationInput(
  c: StageCommand,
  f: StageFacts,
  basis: ReviewBasis,
) {
  const review = f.review;
  if (
    !validVersion(c.expectedVersion) ||
    c.expectedVersion !== f.stateVersion ||
    !id.safeParse(c.verificationId).success ||
    !id.safeParse(c.eventId).success ||
    !review ||
    !verifiedReview(review, basis) ||
    c.verificationId === review.id ||
    [
      ...basis.previousReceipts,
      ...basis.checks.bindings.map((item) => item.receiptId),
    ].includes(c.verificationId)
  )
    return rejected("sync-stage-evidence-unverified");
  return { kind: "validated" as const, review };
}

export function decideSyncedStageVerification(
  c: StageCommand,
  f: StageFacts,
  port: SyncLookup,
) {
  const result = postSyncBasis(c.request, f, port);
  if (result.kind !== "checked") return result;
  const { basis } = result;
  const input = validateStageVerificationInput(c, f, basis);
  if (input.kind !== "validated") return input;
  const { pinned, candidate, checks } = basis;
  return snapshot({
    kind: "eligible" as const,
    expectedVersion: c.expectedVersion,
    eventId: c.eventId,
    ...(pinned.verifiedApproval
      ? { verifiedApproval: pinned.verifiedApproval }
      : {}),
    expected: {
      syncHead: f.syncHead,
      observed: f.observedSync,
      ...(f.targetPin && basis.subjectId === f.targetPin.id
        ? { targetPin: f.targetPin }
        : {}),
      checks,
      review: input.review,
      contributors: basis.pinned.chain.authors,
      stageCheckGate: basis.stageCheckGate,
      links: c.request.links,
      ...(pinned.priorSyncs.length ? { priorSyncs: pinned.priorSyncs } : {}),
      planReviewId: pinned.active.review!.receiptId,
      approvalProofId: pinned.active.approval!.proofId,
    },
    verification: {
      id: c.verificationId,
      runId: pinned.owner.runId,
      planRef: pinned.owner.planRef,
      head: candidate.taskHead,
      candidate: candidate.tree,
    },
  });
}
type SyncedStageIntent = Extract<
  ReturnType<typeof decideSyncedStageVerification>,
  { kind: "eligible" }
>;
/** The ordinary F3b receipt is a projection. The authoritative record retains
 * the complete observed sync, check, review and gate binding that minted it. */
export type SyncedVerificationRecord = Readonly<{
  verification: SyncedStageIntent["verification"];
  evidence: SyncedStageIntent["expected"];
  recordedVersion: number;
  eventId: string;
}>;
type VerificationPosition = Readonly<{
  currentId: string | null;
  readyId: string | null;
}>;
interface SyncedVerificationLookup {
  syncedVerification?(id: string): SyncedVerificationRecord | null;
  verificationPosition?(
    runId: string,
    planRef: string,
  ): VerificationPosition | null;
}
type RecordVerificationIntent = SyncedStageIntent &
  Readonly<{
    record: SyncedVerificationRecord;
    expectedPosition: VerificationPosition;
    nextPosition: VerificationPosition;
  }>;
export interface SyncedStagePort extends SyncedVerificationLookup {
  /** CAS the exact chain, current refs, check/review provenance and previous
   * position. Insert the immutable receipt and event, then move the current pointer
   * and clear readiness together. Never overwrite an earlier receipt ID. */
  apply(intent: RecordVerificationIntent): Promise<"recorded" | "conflict">;
}

function validateVerificationPosition(
  c: StageCommand,
  verification: SyncedStageIntent["verification"],
  store: SyncedVerificationLookup,
) {
  const position = store.verificationPosition?.(
    verification.runId,
    verification.planRef,
  );
  const previous = position?.currentId
    ? store.syncedVerification?.(position.currentId)
    : null;
  if (
    !position ||
    !validVersion(c.expectedVersion + 1) ||
    (position.readyId !== null && position.readyId !== position.currentId) ||
    (position.currentId !== null &&
      (!previous ||
        previous.verification.id !== position.currentId ||
        previous.verification.runId !== verification.runId ||
        previous.verification.planRef !== verification.planRef ||
        !validVersion(previous.recordedVersion) ||
        previous.recordedVersion > c.expectedVersion))
  )
    return rejected("sync-verification-position-unverified");
  return { kind: "validated" as const, position };
}

export async function recordSyncedStageVerification(
  c: StageCommand,
  f: StageFacts,
  source: SyncLookup,
  store: SyncedStagePort,
) {
  const result = decideSyncedStageVerification(c, f, source);
  if (result.kind !== "eligible") return result;
  const { verification } = result;
  const current = validateVerificationPosition(c, verification, store);
  if (current.kind !== "validated") return current;
  const { position } = current;
  if (
    store.syncedVerification?.(verification.id) !== null ||
    position.currentId === verification.id
  )
    return rejected("sync-verification-id-unavailable");
  const record = {
    verification,
    evidence: result.expected,
    recordedVersion: c.expectedVersion + 1,
    eventId: result.eventId,
  };
  const intent: RecordVerificationIntent = {
    ...result,
    record,
    expectedPosition: position,
    nextPosition: { currentId: verification.id, readyId: null },
  };
  return (await store.apply(snapshot(intent))) === "recorded"
    ? snapshot({ kind: "recorded" as const, verification })
    : rejected("sync-state-conflict");
}
type FinishVerificationBinding = Readonly<{
  record: SyncedVerificationRecord;
  evidence: SyncedStageIntent["expected"];
  position: VerificationPosition;
  verifiedApproval?: SyncedStageIntent["verifiedApproval"];
}>;
export interface SyncedFinishPort
  extends
    SyncedVerificationLookup,
    Pick<FinishPort, "authenticatedAcceptance"> {
  /** Observe the current run phase, version and authenticated authority independently. */
  currentJvmHandoff?(
    owner: Owner,
    proofId: string,
  ): Pick<
    JvmFinishObservation,
    "runId" | "version" | "phase" | "authority"
  > | null;
  /** CAS the authoritative verification record, current and ready pointers, stage
   * evidence and run phase with readiness or authenticated human acceptance.
   * For JVM recheck the verified approval, live Git custody and decision proof. */
  apply(
    intent: FinishIntent,
    expected: FinishVerificationBinding,
  ): ReturnType<FinishPort["apply"]>;
}
type SyncedFinishCommand = Omit<
  FinishIntent,
  "planReviewId" | "approvalProofId" | "jvm"
> &
  Readonly<{ digest: (payload: string) => string }>;

function validateSyncedFinishInput(
  c: SyncedFinishCommand,
  checked: SyncedStageIntent,
  port: SyncedVerificationLookup,
) {
  const { verification } = checked;
  const stored = port.syncedVerification?.(verification.id);
  const position = port.verificationPosition?.(
    verification.runId,
    verification.planRef,
  );
  if (
    !stored ||
    !position ||
    position.currentId !== verification.id ||
    (position.readyId !== null && position.readyId !== position.currentId) ||
    !same(verification, c.verification) ||
    !same(stored.verification, verification) ||
    !same(stored.evidence, checked.expected) ||
    !validVersion(stored.recordedVersion) ||
    stored.recordedVersion > c.expectedVersion ||
    (c.action === "accept" && position.readyId !== verification.id) ||
    (!!checked.verifiedApproval &&
      c.action === "ready" &&
      position.readyId !== null)
  )
    return rejected("sync-stage-verification-stale");
  const expected = snapshot({
    record: stored,
    evidence: checked.expected,
    position,
    ...(checked.verifiedApproval
      ? { verifiedApproval: checked.verifiedApproval }
      : {}),
  });
  return { kind: "validated" as const, expected };
}

/** Reuse the ordinary F3b human acceptance gate with the projection of the exact
 * current durable sync verification. An older receipt cannot regain authority
 * when independently verified evidence changes at the same Git HEAD. */
export async function finishSyncedStage(
  c: SyncedFinishCommand,
  f: StageFacts,
  request: SyncRequest,
  source: SyncLookup,
  port: SyncedFinishPort,
) {
  const checked = decideSyncedStageVerification(
    {
      request,
      expectedVersion: c.expectedVersion,
      verificationId: c.verification.id,
      eventId: c.eventId,
    },
    f,
    source,
  );
  if (checked.kind !== "eligible") return checked;
  const input = validateSyncedFinishInput(c, checked, port);
  if (input.kind !== "validated") return input;
  const { expected } = input;
  return finishStage(c, {
    readCurrentApproval: (runId) => source.readCurrentApproval?.(runId) ?? null,
    authenticatedAcceptance: (runId, id) =>
      port.authenticatedAcceptance?.(runId, id) ?? null,
    observeJvmFinish: (intent) =>
      observeJvmSyncedFinish(intent, expected, port),
    verification: (id) =>
      id === checked.verification.id ? expected.record.verification : null,
    apply: (intent) => port.apply(intent, expected),
  });
}

function observeJvmSyncedFinish(
  intent: FinishIntent,
  expected: FinishVerificationBinding,
  port: SyncedFinishPort,
): JvmFinishObservation | null {
  const owner = expected.evidence.syncHead?.receipt?.owner;
  const observed = expected.evidence.observed;
  const approval = expected.verifiedApproval;
  if (
    !owner ||
    !observed ||
    !approval ||
    approval.stateVersion !== intent.expectedVersion ||
    !same(approval.state, intent.state)
  )
    return null;
  const current = port.currentJvmHandoff?.(owner, intent.authority.proofId);
  return current
    ? {
        ...current,
        observedHead: observed.commit,
        observedTree: observed.tree,
        observedRef: observed.taskRef.replace(/^refs\/heads\//, ""),
        clean: observed.clean,
      }
    : null;
}
