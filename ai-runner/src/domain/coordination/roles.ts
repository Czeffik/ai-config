import { z } from "zod";
import type { DeepReadonly } from "../contracts.js";
import {
  readBlocker,
  type Blocker,
  type BlockerLookup,
} from "../delivery/blocker.js";
import {
  deliveryLink,
  matchesJvmTaskHead,
  validateDeliveryChain,
  type DeliveryReservationIntent,
  type JvmTaskHeadLookup,
} from "../delivery/authorization.js";
import { approvedPlanSnapshot, planSnapshot } from "../delivery/approval.js";
import type {
  AuthorizedCorrectionIntent,
  AuthorizedCorrectionPort,
} from "../delivery/correction.js";
import {
  sameJvmBuildContext,
  verifyJvmBuildContext,
} from "../jvm-build-context.js";
import type {
  CurrentDraftPlanApprovalReader,
  PlanState,
} from "../plans/lifecycle.js";
import { budgetStatus } from "../delivery/limits.js";
import { checksEvidenceComplete, type JvmBuildFacts } from "../evidence.js";
import { usdAmount } from "../usage.js";
import {
  outboxEvent,
  roleTransition,
  type OutboxEvent,
  type RoleTransition,
} from "../operations.js";
import { evaluateReview, type ReviewFacts } from "../review/contract.js";
import { pathsWithinScope } from "./worktrees.js";
import {
  gitObject,
  id,
  same,
  sameOwner,
  snapshot,
  validVersion,
  syncBindingMatches,
  type SyncBinding,
  type ModelAssignment,
  type Owner,
  type Worktree,
} from "./identity.js";
import {
  effectKey,
  type EffectReservation,
  type EffectTarget,
  type EffectSlot,
} from "./effects.js";
import type { ConflictPacket } from "../operations.js";

import {
  conflictChainCurrent,
  type ConflictChainLookup,
  type ConflictChainObservation,
  type CompletedConflictChain,
} from "../conflicts/chain.js";

import {
  stageCheckAllowsReview,
  conflictStageBlock,
  type ConflictStagePermit,
  checkBinding,
  matchingCheckRecord,
  matchingSyncCheck,
  stageCheckKey,
  type SyncCheckLookup,
  type SyncCheckSubject,
  type StageCheckGate,
  type SyncCheckRecord,
  type StageReviewBinding,
} from "../conflicts/checks.js";

import {
  ordinaryCheckCurrent,
  ordinaryCheckProof,
  sameOrdinaryCheckReceipts,
  type OrdinaryCheckLookup,
  type OrdinaryCheckObservation,
  type OrdinaryRun,
} from "./ordinary-checks.js";
import type { OrdinaryReviewReservation } from "./ordinary-delivery.js";

type DeliveryApproval =
  | Readonly<{ kind: "delivery"; intent: DeliveryReservationIntent }>
  | Readonly<{ kind: "correction"; intent: AuthorizedCorrectionIntent }>
  | (Readonly<{ kind: "ordinary-review" }> & OrdinaryReviewReservation);
/** A sync reservation is derived from the exact pinned preview and authorized conflict allowance. */
export type ConflictApproval = Readonly<{
  kind: "conflict";
  completedChain: CompletedConflictChain;
  stageRecovery: ConflictStagePermit | null;
  binding: SyncBinding;
  packet: ConflictPacket;
  owner: Pick<ModelAssignment, "runId" | "planRef" | "repository">;
  assignmentId: string;
  attemptId: string;
  generation: number;
  previewId: string;
  head: string;
  input: string;
  files: readonly string[];
  profileId: string;
  settings: ModelAssignment["requested"];
  approvalProofId: string;
  planReviewId: string;
}>;
/** Both sync review phases bind a read-only reviewer to F7a result evidence. */
export type SyncReviewApproval = Readonly<{
  kind: "sync-review";
  assignment: ModelAssignment;
  binding: SyncBinding;
  purpose: "pre-sync" | "post-sync";
  subjectId: string;
  stageReview: StageReviewBinding;
  checkRecords: readonly SyncCheckRecord[];
  contributors: readonly string[];
  approvalProofId: string;
  planReviewId: string;
}>;
type LaunchFacts = Readonly<{
  assignment: ModelAssignment;
  approval: DeliveryApproval | ConflictApproval | SyncReviewApproval;
  registered: Worktree;
  stateVersion: number;
  effectSlot: EffectSlot | null;
  sync?: SyncBinding | null;
  conflictPacket?: ConflictPacket | null;
  conflictChain?: ConflictChainObservation | null;
  stageCheckGate?: StageCheckGate | null;
  ordinaryCheck?: OrdinaryCheckObservation;
  approvalProofId: string;
  planReviewId: string;
}>;
const parseDeliveryLinks = z.array(deliveryLink).safeParse;

type CurrentJvmRole = Readonly<{
  owner: Owner;
  state: PlanState;
  version: number;
  phase: OrdinaryRun["phase"];
  approval: DeliveryApproval;
  status: "reserved" | "running" | "completed" | "uncertain";
  links: DeliveryApproval["intent"]["links"];
  liveRole: OrdinaryRun["liveRole"];
  checkerEffect: OrdinaryRun["checkerEffect"];
  refEffect: OrdinaryRun["refEffect"];
  ownerHold: string | null;
}>;

/** Read the sole durable reservation and current holds from trusted custody.
 * The version belongs to the independently observed run. When reserving the
 * model effect, compare this snapshot and reobserve Git under the write guard. */
export interface OrdinaryJvmRoleLookup
  extends
    OrdinaryCheckLookup,
    JvmTaskHeadLookup,
    Pick<AuthorizedCorrectionPort, "currentJvmCorrection"> {
  digest(value: string): string;
  ordinaryJvmRole(owner: Owner, attemptId: string): CurrentJvmRole | null;
}

type RoleLaunch = Readonly<{
  assignment: ModelAssignment;
  expectedVersion: number;
  reservationId: string;
  observedHead: string;
  environment: Readonly<{
    assignmentId: string;
    worktree: Worktree;
    settings: ModelAssignment["requested"];
    input: string;
    mode: "isolated";
    gitWrite: boolean;
    stateWrite: boolean;
    restricted: boolean;
  }>;
}>;
type ModelReservation = EffectReservation<
  Extract<EffectTarget, { kind: "model" }>
>;

type CurrentJvmSyncReview = Readonly<{
  owner: Owner;
  state: PlanState;
  version: number;
  reservedVersion: number;
  approval: SyncReviewApproval;
  status: CurrentJvmRole["status"];
  registered: Worktree;
  environment: RoleLaunch["environment"];
  effectSlot: EffectSlot | null;
  sync: SyncBinding;
  liveRole: OrdinaryRun["liveRole"];
  checkerEffect: OrdinaryRun["checkerEffect"];
  refEffect: OrdinaryRun["refEffect"];
  ownerHold: string | null;
  sessionsStarted: number;
  spentUsd: string | null;
}>;

export interface JvmSyncReviewLaunchLookup extends SyncCheckLookup {
  /** The held review and bound projection at the independently observed run version. */
  currentJvmSyncReview(
    owner: Owner,
    attemptId: string,
  ): CurrentJvmSyncReview | null;
  digest(value: string): string;
  readCurrentApproval: CurrentDraftPlanApprovalReader;
  /** Read live Git for the current pin and independently recover the merge for post-sync. */
  syncJvmBuildFacts(subject: SyncCheckSubject): JvmBuildFacts | null;
}

function verifyJvmSyncReview(
  c: RoleLaunch,
  facts: LaunchFacts,
  approval: SyncReviewApproval,
  source: JvmSyncReviewLaunchLookup,
) {
  const { runId, repository, planRef, attemptId, profileId, requested } =
    c.assignment;
  const owner = { runId, repository, planRef };
  const current = source.currentJvmSyncReview(owner, attemptId);
  if (
    !current ||
    !sameOwner(current.owner, owner) ||
    current.state.runId !== runId ||
    current.state.repository !== repository ||
    current.version !== c.expectedVersion ||
    !validVersion(current.reservedVersion) ||
    current.reservedVersion === 0 ||
    current.reservedVersion > current.version ||
    current.status !== "reserved" ||
    current.liveRole !== "none" ||
    current.checkerEffect !== null ||
    (current.refEffect !== null &&
      current.refEffect?.state !== "observed" &&
      current.refEffect?.state !== "verified-absent") ||
    current.ownerHold !== null ||
    current.effectSlot !== null ||
    !same(current.approval, approval) ||
    !same(current.registered, facts.registered) ||
    current.registered.head !== c.observedHead ||
    !same(current.environment, c.environment) ||
    !same(current.sync, facts.sync) ||
    !syncBindingMatches(approval.binding, current.sync)
  )
    return null;

  const plan = approvedPlanSnapshot(
    planSnapshot(current.state),
    {
      digest: source.digest.bind(source),
      authority: { actor: current.state.owner },
      operator: current.state.owner,
      planRef,
      expectedVersion: current.version,
    },
    source,
  );
  if (!plan) return null;
  const { profile } = plan.active;
  if (
    profile.version !== 2 ||
    profile.id !== profileId ||
    profile.sync.policy !== "merge-pinned-main" ||
    profile.target.repository !== repository ||
    `refs/heads/${profile.target.branch}` !== current.sync.taskRef ||
    current.sync.mainRef !== "refs/heads/main" ||
    plan.active.approval.proofId !== approval.approvalProofId ||
    plan.active.review.receiptId !== approval.planReviewId ||
    !same(profile.roles.reviewer, requested) ||
    !validVersion(current.sessionsStarted) ||
    current.sessionsStarted === 0 ||
    current.sessionsStarted > profile.limits.sessions ||
    !usdAmount.nullable().safeParse(current.spentUsd).success ||
    budgetStatus(current.spentUsd, profile.limits.budgetUsd) !== "available"
  )
    return null;

  const { stageReview, checkRecords } = approval;
  const gate = source.stageCheckGate?.(stageCheckKey(stageReview.subject));
  if (
    !gate ||
    !same(gate, facts.stageCheckGate) ||
    !checkRecords.every(
      (record) =>
        record.recordedVersion < current.reservedVersion &&
        same(record.attempt.checker, profile.checker) &&
        same(source.syncCheck?.(record.attempt.id), record) &&
        profile.checks.some((recipe) => same(record.attempt.recipe, recipe)),
    ) ||
    !checksEvidenceComplete(
      profile,
      { scope: "stage" },
      stageReview.checks.map(({ recipeId, receiptId }) => ({
        recipeId,
        receiptId,
      })),
      checkRecords.map(({ execution }) => execution.receipt),
      {
        runId,
        planRef,
        candidate: stageReview.subject.tree,
        attempts: Object.fromEntries(
          checkRecords.map(({ attempt }) => [
            attempt.recipe.recipeId,
            attempt.id,
          ]),
        ),
        jvmBuild: checkRecords[0]?.attempt.jvmBuild,
      },
    )
  )
    return null;

  const git = source.syncJvmBuildFacts(stageReview.subject);
  return git ? { current, git, gate } : null;
}

function ordinaryJvmRoleApproval(approval: LaunchFacts["approval"]) {
  return approval.kind !== "conflict" &&
    approval.kind !== "sync-review" &&
    approval.intent.state.history.at(-1)?.profile.version === 2
    ? approval
    : null;
}

function currentJvmRole(
  c: RoleLaunch,
  approval: DeliveryApproval,
  source: OrdinaryJvmRoleLookup,
) {
  const { runId, repository, planRef, attemptId, role, scope } = c.assignment;
  const owner = { runId, repository, planRef };
  const current = source.ordinaryJvmRole(owner, attemptId);
  const { intent } = approval;
  const { step } = intent;
  if (
    !current ||
    !sameOwner(current.owner, owner) ||
    current.version !== c.expectedVersion ||
    current.phase !== intent.phase ||
    current.status !== "reserved" ||
    current.liveRole !== "none" ||
    current.checkerEffect !== null ||
    (current.refEffect !== null &&
      current.refEffect?.state !== "observed" &&
      current.refEffect?.state !== "verified-absent") ||
    current.ownerHold !== null ||
    !same(current.approval, approval) ||
    !same(current.state, intent.state) ||
    !same(current.links, intent.links) ||
    !validVersion(intent.expectedVersion) ||
    intent.expectedVersion >= current.version ||
    step.runId !== runId ||
    step.planRef !== planRef ||
    step.role !== role ||
    step.scope !== scope.kind ||
    step.cardId !== (scope.kind === "card" ? scope.cardId : null) ||
    !same(intent.authority, source.authority(owner, intent.authority.proofId))
  )
    return null;
  const plan = approvedPlanSnapshot(
    planSnapshot(current.state),
    {
      digest: source.digest.bind(source),
      authority: intent.authority,
      operator: current.state.owner,
      planRef,
      expectedVersion: current.version,
    },
    source,
  );
  if (
    !plan ||
    plan.active.profile.version !== 2 ||
    !matchesJvmTaskHead(
      source,
      runId,
      {
        planRef,
        expectedVersion: current.version,
        observedHead: c.observedHead,
      },
      plan.active.profile.target,
    )
  )
    return null;
  return { current, plan };
}

function currentJvmCorrection(
  owner: Owner,
  version: number,
  intent: AuthorizedCorrectionIntent,
  source: OrdinaryJvmRoleLookup,
) {
  const { jvmCorrection: sealed, trigger } = intent;
  if (!sealed) return false;
  const { evidence } = trigger;
  const { source: _source, ...subject } = sealed.build;
  const current = source.currentJvmCorrection?.({
    owner,
    cardId: intent.cardId,
    authority: intent.authority,
    trigger: {
      kind: intent.review ? "review" : "check",
      attemptId: evidence.attemptId,
    },
  });
  return (
    !!current &&
    current.status.stateVersion === version &&
    current.status.ownerHold === null &&
    same(current.evidence, evidence) &&
    same(current.currentCheckReceiptIds, sealed.currentCheckReceiptIds) &&
    sameJvmBuildContext(sealed.build, current.sealedBuild) &&
    sameJvmBuildContext(
      sealed.build,
      verifyJvmBuildContext(subject, current.git),
    )
  );
}

function verifiedJvmRole(
  c: RoleLaunch,
  approval: DeliveryApproval,
  source: OrdinaryJvmRoleLookup | undefined,
) {
  if (!source) return null;
  const basis = currentJvmRole(c, approval, source);
  if (!basis) return null;
  const { current, plan } = basis;
  if (approval.kind === "ordinary-review") {
    const { intent, expected } = approval;
    const checked = ordinaryCheckProof(
      current.owner,
      current.version,
      source.digest.bind(source),
      source,
    );
    if (
      !checked?.proof.jvmBuild ||
      checked.run.phase !== "checked" ||
      checked.run.liveRole !== "none" ||
      !same(checked.run.state, plan.state) ||
      !same(checked.run.links, current.links) ||
      checked.run.subject.head !== c.observedHead ||
      checked.run.subject.tree !== intent.candidate ||
      checked.run.subject.ref !== intent.candidateRef ||
      expected.run.version !== intent.expectedVersion ||
      !same(expected.run.state, plan.state) ||
      !same(checked.proof, expected.proof) ||
      !sameJvmBuildContext(checked.proof.jvmBuild, intent.subject.jvmBuild) ||
      !sameOrdinaryCheckReceipts(checked.proof, intent.checkReceipts)
    )
      return null;
  } else {
    const { runId, planRef } = current.owner;
    const { intent } = approval;
    const links = parseDeliveryLinks(current.links);
    if (!links.success) return null;
    const chain = validateDeliveryChain(
      plan.active,
      runId,
      planRef,
      links.data,
      source,
    );
    if (
      !chain ||
      chain.head !== c.observedHead ||
      chain.attempts.includes(intent.attemptId) ||
      chain.cards.includes(approval.intent.cardId) ||
      (approval.kind === "correction" &&
        !currentJvmCorrection(
          current.owner,
          current.version,
          approval.intent,
          source,
        ))
    )
      return null;
  }
  return current;
}

function legacyReviewChecksMatch(
  approval: OrdinaryReviewReservation,
  version: number,
) {
  const { proof } = approval.expected;
  return (
    same(proof.records.map(checkBinding), proof.gate.current) &&
    proof.records.every(
      (record) =>
        record.execution.receipt.passed &&
        matchingCheckRecord(
          proof.gate.subject,
          record.execution.receipt,
          version,
          record,
        ),
    ) &&
    sameOrdinaryCheckReceipts(proof, approval.intent.checkReceipts)
  );
}

function authorized(
  a: ModelAssignment,
  f: LaunchFacts,
  observedHead: string,
  source: ConflictChainLookup | undefined,
  jvm: boolean,
  jvmSyncBuild?: JvmBuildFacts,
) {
  const b = f.approval;
  if (b.kind === "sync-review") {
    const subject = b.stageReview.subject;
    return (
      a.role === "reviewer" &&
      a.scope.kind === "stage" &&
      same(a, b.assignment) &&
      sameOwner(a, subject.owner) &&
      a.input === subject.tree &&
      b.purpose === subject.phase &&
      b.subjectId === subject.sourceId &&
      same(b.binding, subject.binding) &&
      b.checkRecords.length > 0 &&
      same(b.checkRecords.map(checkBinding), b.stageReview.checks) &&
      b.checkRecords.every(
        (record) =>
          record.execution.receipt.passed &&
          matchingSyncCheck(
            subject,
            record.execution.receipt,
            f.stateVersion,
            record,
            jvmSyncBuild,
          ),
      ) &&
      stageCheckAllowsReview(f.stageCheckGate, b.stageReview) &&
      syncBindingMatches(b.binding, f.sync) &&
      b.binding.taskHead === observedHead &&
      a.reviewSubject?.head === observedHead &&
      a.reviewSubject?.ref === b.binding.taskRef &&
      a.files.length === 0 &&
      !b.contributors.includes(a.actor) &&
      f.approvalProofId === b.approvalProofId &&
      f.planReviewId === b.planReviewId
    );
  }
  if (b.kind === "conflict") {
    return (
      a.role === "conflict-resolution" &&
      !!b.completedChain &&
      !!b.binding &&
      conflictChainCurrent(
        b.completedChain,
        b.binding,
        f.conflictChain,
        source,
      ) &&
      syncBindingMatches(b.binding, f.sync) &&
      same(b.packet, f.conflictPacket) &&
      b.packet.taskHead === b.binding.taskHead &&
      b.packet.mainTip === b.binding.mainTip &&
      b.packet.planRef === a.planRef &&
      a.scope.kind === "sync" &&
      a.scope.previewId === b.previewId &&
      sameOwner(a, b.owner) &&
      a.id === b.assignmentId &&
      a.attemptId === b.attemptId &&
      a.generation === b.generation &&
      observedHead === b.head &&
      a.input === b.input &&
      a.profileId === b.profileId &&
      same(b.settings, a.requested) &&
      same(a.files, b.files) &&
      f.approvalProofId === b.approvalProofId &&
      f.planReviewId === b.planReviewId
    );
  }
  const i = b.intent;
  const approved = i.state.history.at(-1);
  if (
    !approved ||
    approved.status !== "approved" ||
    approved.ref !== a.planRef ||
    i.state.runId !== a.runId ||
    i.state.repository !== a.repository ||
    i.attemptId !== a.attemptId ||
    i.step.generation !== a.generation ||
    i.observedHead !== observedHead ||
    i.approvalProofId !== f.approvalProofId ||
    i.planReviewId !== f.planReviewId ||
    approved.approval?.proofId !== f.approvalProofId ||
    approved.review?.receiptId !== f.planReviewId ||
    a.profileId !== approved.profile.id
  )
    return false;
  if (b.kind === "ordinary-review") {
    if (
      !ordinaryCheckCurrent(
        b.expected.proof,
        f.ordinaryCheck,
        f.stateVersion,
      ) ||
      (!jvm && !legacyReviewChecksMatch(b, f.stateVersion))
    )
      return false;
    const review = b.intent;
    return (
      a.role === "reviewer" &&
      a.actor === review.reviewer &&
      a.id === review.assignmentId &&
      a.actor !== review.worker &&
      !review.contributors.some(
        (entry) =>
          entry.actor === a.actor &&
          (review.scope.kind === "stage" ||
            entry.cardId === review.subject.cardId),
      ) &&
      a.input === review.candidate &&
      same(a.scope, review.scope) &&
      same(a.reviewSubject, {
        worker: review.worker,
        ref: review.candidateRef,
        head: review.observedHead,
        claimId: review.reservation?.claimId ?? null,
        generation: review.reservation?.generation ?? null,
        workerAttemptId: review.workerAttemptId,
      }) &&
      a.files.length === 0 &&
      same(a.requested, approved.profile.roles.reviewer)
    );
  }
  const card = b.intent.cardId;
  const scope =
    approved.profile.cards.find((entry) => entry.id === card)?.allowedFiles ??
    [];
  return (
    a.role === (b.kind === "delivery" ? "implementer" : "correction") &&
    a.scope.kind === "card" &&
    a.scope.cardId === card &&
    a.input === observedHead &&
    same(a.requested, approved.profile.roles.implementer) &&
    same(a.files, scope)
  );
}

function validateRoleLaunchInput(c: RoleLaunch, f: LaunchFacts | null) {
  const a = c.assignment;
  const w = a.worktree;
  if (f?.approval.kind === "conflict") {
    const approval = f.approval;
    const blocked = conflictStageBlock(
      f.stageCheckGate,
      {
        owner: approval.owner,
        binding: approval.binding,
        packet: approval.packet,
        assignmentId: approval.assignmentId,
        attemptId: approval.attemptId,
        version: f.stateVersion,
        permit: approval.stageRecovery,
      },
      "reserved",
    );
    if (blocked)
      return snapshot({ kind: "rejected" as const, reason: blocked });
  }
  if (
    !f ||
    f.effectSlot !== null ||
    !validVersion(c.expectedVersion) ||
    c.expectedVersion !== f.stateVersion ||
    ![c.reservationId, a.actor, a.id, a.sessionId].every(
      (value) => id.safeParse(value).success,
    ) ||
    !gitObject.safeParse(a.input).success ||
    !same(a, f.assignment) ||
    !same(w, f.registered) ||
    !sameOwner(a, w) ||
    w.generation !== a.generation ||
    w.attemptId !== a.attemptId ||
    w.access !== (a.role === "reviewer" ? "read" : "write") ||
    (w.access === "write" && w.head !== c.observedHead) ||
    (a.role === "reviewer"
      ? !id.safeParse(a.reviewId).success
      : a.reviewId !== null) ||
    a.toolPolicy !== "restricted-v1" ||
    (a.role === "reviewer" &&
      f.approval.kind !== "ordinary-review" &&
      f.approval.kind !== "sync-review")
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "launch-unverified" as const,
    });
  return { kind: "validated" as const, facts: f };
}

function matchesLaunchEnvironment(
  a: ModelAssignment,
  e: RoleLaunch["environment"],
) {
  return (
    e.assignmentId === a.id &&
    same(e.worktree, a.worktree) &&
    same(e.settings, a.requested) &&
    e.input === a.input &&
    e.mode === "isolated" &&
    !e.gitWrite &&
    !e.stateWrite &&
    e.restricted
  );
}

function modelTarget(
  assignment: ModelAssignment,
  approval: LaunchFacts["approval"],
  jvm: boolean,
): ModelReservation["target"] {
  const target = {
    kind: "model" as const,
    assignment,
    ...(jvm ? { jvmModel: true as const } : {}),
  };
  switch (approval.kind) {
    case "conflict":
      return {
        ...target,
        sync: approval.binding,
        conflictPacket: approval.packet,
        conflictChain: approval.completedChain,
        conflictRecovery: approval.stageRecovery,
      };
    case "sync-review":
      return {
        ...target,
        sync: approval.binding,
        stageReview: approval.stageReview,
      };
    case "ordinary-review": {
      const { gate, target: checkedTarget } = approval.expected.proof;
      return { ...target, ordinaryChecks: { gate, target: checkedTarget } };
    }
    default:
      return target;
  }
}

/** F3b supplies a durable scheduled role reservation. The independently verified adapter
 * binding supplies its actor, worktree, session and effective environment. The JVM
 * lookup verifies eligibility to reserve the effect. Dispatch needs its own authority. */
export function decideRoleLaunch(
  c: RoleLaunch,
  f: LaunchFacts | null,
  source?: ConflictChainLookup,
  jvmSource?: OrdinaryJvmRoleLookup,
  syncReviewSource?: JvmSyncReviewLaunchLookup,
) {
  const input = validateRoleLaunchInput(c, f);
  if (input.kind === "rejected") return input;
  const { facts } = input;
  const { assignment: a, environment: e } = c;
  const rejected = {
    kind: "rejected" as const,
    reason: "launch-unverified" as const,
  };
  if (!matchesLaunchEnvironment(a, e)) return snapshot(rejected);

  const { approval } = facts;
  const jvm = ordinaryJvmRoleApproval(approval);
  const verifiedSyncReview =
    approval.kind === "sync-review" && syncReviewSource
      ? verifyJvmSyncReview(c, facts, approval, syncReviewSource)
      : null;
  if (
    (approval.kind === "sync-review" &&
      syncReviewSource &&
      !verifiedSyncReview) ||
    !authorized(
      a,
      facts,
      c.observedHead,
      source,
      !!jvm,
      verifiedSyncReview?.git,
    )
  )
    return snapshot(rejected);

  const verifiedJvm = jvm ? verifiedJvmRole(c, jvm, jvmSource) : null;
  if (jvm && !verifiedJvm) return snapshot(rejected);
  const reservation: ModelReservation = {
    id: c.reservationId,
    expectedVersion: c.expectedVersion,
    owner: { runId: a.runId, planRef: a.planRef, repository: a.repository },
    target: modelTarget(a, approval, !!(verifiedJvm || verifiedSyncReview)),
  };
  return snapshot({
    kind: "eligible" as const,
    reservation,
    expected: facts,
    ...(verifiedJvm ? { verifiedJvm } : {}),
    ...(verifiedSyncReview
      ? { verifiedJvmSyncReview: verifiedSyncReview }
      : {}),
    environment: e,
    effectKey: effectKey(reservation),
  });
}

type JvmSyncReviewLaunchIntent = Extract<
  ReturnType<typeof decideRoleLaunch>,
  { kind: "eligible" }
> &
  Readonly<{
    verifiedJvmSyncReview: NonNullable<ReturnType<typeof verifyJvmSyncReview>>;
  }>;

export interface JvmSyncReviewLaunchPort {
  /** Under one guard, re-read the exact held review, fresh approval, Git, checks,
   * holds and projection. Reserve a unique ID and the vacant effect slot together. */
  apply(intent: JvmSyncReviewLaunchIntent): Promise<"recorded" | "conflict">;
}

export async function reserveJvmSyncReviewLaunch(
  c: RoleLaunch,
  f: LaunchFacts | null,
  source: JvmSyncReviewLaunchLookup,
  port: JvmSyncReviewLaunchPort,
) {
  if (f?.approval.kind !== "sync-review")
    return snapshot({
      kind: "rejected" as const,
      reason: "launch-unverified" as const,
    });
  const result = decideRoleLaunch(c, f, undefined, undefined, source);
  if (result.kind !== "eligible") return result;
  const { verifiedJvmSyncReview } = result;
  if (!verifiedJvmSyncReview)
    return snapshot({
      kind: "rejected" as const,
      reason: "launch-unverified" as const,
    });
  return (await port.apply(snapshot({ ...result, verifiedJvmSyncReview }))) ===
    "recorded"
    ? snapshot({ kind: "reserved" as const, reservation: result.reservation })
    : snapshot({
        kind: "rejected" as const,
        reason: "state-conflict" as const,
      });
}

type RoleResult =
  | Readonly<{
      kind: "candidate";
      tree: string;
      changedPaths: readonly string[];
    }>
  | Readonly<{
      kind: "resolution";
      tree: string;
      changedPaths: readonly string[];
      unresolvedPaths: readonly string[];
    }>
  | Readonly<{ kind: "review"; submission: unknown }>
  | Readonly<{ kind: "failed" | "cancelled" | "uncertain"; reason: string }>
  | Readonly<{
      kind: "blocker";
      question: Readonly<{
        id: string;
        generation: number;
        text: string;
        consequence: string;
        recommendation: string;
        affectedIds: readonly string[];
      }>;
    }>;
type CompletionObservation = Readonly<{
  assignment: ModelAssignment;
  reservationId: string;
  observationId: string;
  exit: "stopped" | "unknown";
  observed: Readonly<{ model: string | null; effort: string | null }>;
  result: RoleResult;
}>;
type Completion = Readonly<{
  assignment: ModelAssignment;
  expectedVersion: number;
  reservationId: string;
  transitionId: string;
  eventId: string;
  observationId: string;
}>;
export type RoleDisposition =
  | "candidate-pending"
  | "resolution-pending"
  | "review-evidence"
  | "correction-required"
  | "paused"
  | "failed"
  | "blocked"
  | "cancelled"
  | "uncertain";
type ReviewResult = ReturnType<typeof evaluateReview>;
type LaunchedRole = Readonly<{
  reservation: ModelReservation;
  state: "executing" | "observed" | "uncertain";
}>;
export type RoleCompletionIntent = Readonly<{
  expected: LaunchedRole;
  transition: RoleTransition;
  event: OutboxEvent;
  evidence: Readonly<{
    observation: CompletionObservation;
    matchedSettings: boolean;
    review: ReviewResult | null;
    blocker: DeepReadonly<Blocker> | null;
  }>;
  state: RoleDisposition;
  effect: "observed" | "uncertain";
  reconciles: Readonly<
    Pick<RoleCompletionIntent, "transition" | "event" | "evidence">
  > | null;
}>;
type CompletionFacts = Readonly<{
  version: number;
  role: LaunchedRole;
  observation: CompletionObservation | null;
  previous: RoleCompletionIntent | null;
  review?: ReviewFacts;
  blocker?: Readonly<{
    lookup: BlockerLookup;
    integratedAttempts: readonly string[];
  }>;
}>;
const reviewEnvelope = z.strictObject({
  reviewId: id,
  reviewer: id,
  ref: id,
  tree: gitObject,
  findings: z.array(z.unknown()),
});
function validateRoleReview(
  a: ModelAssignment,
  raw: unknown,
  facts: ReviewFacts | undefined,
) {
  const submission = reviewEnvelope.safeParse(raw);
  if (!submission.success || !facts || !a.reviewId) return null;
  const s = submission.data;
  const assignment = facts.reviewAssignment(a.reviewId);
  if (
    !assignment ||
    s.reviewId !== a.reviewId ||
    s.reviewer !== a.actor ||
    s.tree !== a.input ||
    s.ref !== a.reviewSubject?.ref ||
    s.ref !== assignment.ref ||
    assignment.worker !== a.reviewSubject.worker ||
    assignment.scope !== a.scope.kind
  )
    return null;
  const review = evaluateReview(raw, facts);
  return review.kind === "rejected" ? null : review;
}

function validateRoleBlocker(
  a: ModelAssignment,
  question: Extract<RoleResult, { kind: "blocker" }>["question"],
  facts: CompletionFacts["blocker"],
) {
  if (!facts || a.scope.kind !== "card" || a.role === "conflict-resolution")
    return null;
  const reviewSubject = a.reviewSubject;
  if (
    a.role === "reviewer" &&
    (!reviewSubject?.claimId ||
      !reviewSubject.generation ||
      !reviewSubject.workerAttemptId)
  )
    return null;
  const worktree = a.worktree;
  const blocker = readBlocker(
    facts.lookup,
    a.runId,
    a.planRef,
    reviewSubject?.head ?? worktree.head,
    facts.integratedAttempts,
    a.attemptId,
    {
      id: reviewSubject?.claimId ?? worktree.claimId,
      generation: reviewSubject?.generation ?? worktree.generation,
      cardId: a.scope.cardId,
      attemptId: reviewSubject?.workerAttemptId ?? worktree.attemptId,
    },
    question,
  );
  if (
    !blocker ||
    blocker.reservation.actor !== a.actor ||
    blocker.reservation.role !== a.role
  )
    return null;
  return blocker;
}

function validCandidate(
  files: readonly string[],
  result: Extract<RoleResult, { kind: "candidate" | "resolution" }>,
) {
  return (
    gitObject.safeParse(result.tree).success &&
    pathsWithinScope(files, result.changedPaths)
  );
}

const validateFailureReason = id.safeParse;

function classifyRoleResult(
  a: ModelAssignment,
  result: RoleResult,
  f: CompletionFacts,
) {
  let state: RoleDisposition;
  let review: ReviewResult | null = null;
  let blocker: Blocker | null = null;
  switch (result.kind) {
    case "candidate":
      if (
        a.role === "reviewer" ||
        a.role === "conflict-resolution" ||
        !validCandidate(a.files, result)
      )
        return null;
      state = "candidate-pending";
      break;
    case "resolution":
      if (
        a.role !== "conflict-resolution" ||
        !f.role.reservation.target.conflictPacket ||
        !validCandidate(a.files, result) ||
        !pathsWithinScope(a.files, result.unresolvedPaths)
      )
        return null;
      state = "resolution-pending";
      break;
    case "review":
      if (a.role !== "reviewer") return null;
      review = validateRoleReview(a, result.submission, f.review);
      if (!review) return null;
      state =
        review.kind === "paused" ||
        (review.kind === "blocked" && a.scope.kind !== "card")
          ? "paused"
          : review.kind === "blocked"
            ? "correction-required"
            : "review-evidence";
      break;
    case "blocker":
      blocker = validateRoleBlocker(a, result.question, f.blocker);
      if (!blocker) return null;
      state = "blocked";
      break;
    case "failed":
    case "cancelled":
    case "uncertain":
      if (!validateFailureReason(result.reason).success) return null;
      state = result.kind;
      break;
  }
  return { state, review, blocker };
}

function validateRoleCompletionInput(c: Completion, f: CompletionFacts) {
  const a = c.assignment;
  const o = f.observation;
  if (
    !o ||
    !same(a, o.assignment) ||
    !same(a, f.role.reservation.target.assignment) ||
    c.reservationId !== f.role.reservation.id ||
    c.reservationId !== o.reservationId ||
    c.observationId !== o.observationId ||
    (o.result.kind === "uncertain"
      ? o.exit !== "unknown"
      : o.exit !== "stopped") ||
    (o.observed.model !== null && o.observed.model !== a.requested.model) ||
    (o.observed.effort !== null && o.observed.effort !== a.requested.effort)
  )
    return null;
  const transition = roleTransition.safeParse({
    version: 1,
    id: c.transitionId,
    runId: a.runId,
    planRef: a.planRef,
    expectedStateVersion: c.expectedVersion,
    attemptId: a.attemptId,
    result:
      o.result.kind === "uncertain"
        ? "uncertain"
        : o.result.kind === "failed" || o.result.kind === "cancelled"
          ? "failed"
          : "completed",
    eventId: c.eventId,
    evidenceIds: [c.observationId],
  });
  const event = outboxEvent.safeParse({
    version: 1,
    id: c.eventId,
    runId: a.runId,
    planRef: a.planRef,
    transitionId: c.transitionId,
    attemptId: a.attemptId,
    kind: "role-result",
    evidenceIds: [c.observationId],
  });
  if (
    !transition.success ||
    !event.success ||
    !validVersion(c.expectedVersion) ||
    c.expectedVersion <= f.role.reservation.expectedVersion
  )
    return null;
  return { observation: o, transition: transition.data, event: event.data };
}

export function decideRoleCompletion(c: Completion, f: CompletionFacts) {
  const rejected = {
    kind: "rejected" as const,
    reason: "completion-unverified" as const,
  };
  const input = validateRoleCompletionInput(c, f);
  if (!input) return snapshot(rejected);
  const { observation: o, transition, event } = input;
  let reconciles: RoleCompletionIntent["reconciles"] = null;
  if (f.previous) {
    const previous = f.previous;
    const sameReservation = same(
      previous.expected.reservation,
      f.role.reservation,
    );
    if (
      sameReservation &&
      same(previous.transition, transition) &&
      same(previous.event, event) &&
      same(previous.evidence.observation, o)
    )
      return snapshot({ kind: "duplicate" as const, eventId: event.id });
    if (
      !sameReservation ||
      previous.state !== "uncertain" ||
      previous.effect !== "uncertain" ||
      previous.reconciles ||
      o.exit !== "stopped" ||
      c.transitionId === previous.transition.id ||
      c.eventId === previous.event.id ||
      c.observationId === previous.evidence.observation.observationId ||
      c.expectedVersion <= previous.transition.expectedStateVersion
    )
      return snapshot(rejected);
    reconciles = {
      transition: previous.transition,
      event: previous.event,
      evidence: previous.evidence,
    };
  } else if (f.role.state === "uncertain") {
    return snapshot(rejected);
  }
  if (c.expectedVersion !== f.version) return snapshot(rejected);

  const result = classifyRoleResult(c.assignment, o.result, f);
  if (!result) return snapshot(rejected);
  const { state, review, blocker } = result;
  const intent: RoleCompletionIntent = {
    expected: f.role,
    transition,
    event,
    state,
    effect: state === "uncertain" ? "uncertain" : "observed",
    reconciles,
    evidence: {
      observation: o,
      matchedSettings: o.observed.model !== null && o.observed.effort !== null,
      review,
      blocker,
    },
  };
  return snapshot({ kind: "eligible" as const, intent });
}

/** Compare the state version, durable launch, exact independent observation and review facts.
 * Use one logical result per (run, attempt), with a single terminal reconciliation
 * linked to any recorded uncertainty, and unique transition and event IDs. Commit attempt evidence, state and
 * the outbox event together. A role result cannot itself create a check or Git receipt. */
export interface RoleCompletionPort {
  apply(intent: RoleCompletionIntent): Promise<"recorded" | "conflict">;
}
export async function recordRoleCompletion(
  c: Completion,
  f: CompletionFacts,
  port: RoleCompletionPort,
) {
  const result = decideRoleCompletion(c, f);
  if (result.kind !== "eligible") return result;
  return (await port.apply(result.intent)) === "recorded"
    ? snapshot({ kind: "recorded" as const, eventId: result.intent.event.id })
    : snapshot({
        kind: "rejected" as const,
        reason: "state-conflict" as const,
      });
}
