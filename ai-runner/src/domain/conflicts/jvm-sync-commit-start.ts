import type { z } from "zod";
import type { DeepReadonly } from "../contracts.js";
import {
  holdsCustody,
  same,
  sameOwner,
  snapshot,
  validVersion,
  type Owner,
  type SyncBinding,
  type Worktree,
  type WorktreeCustody,
} from "../coordination/identity.js";
import type {
  EffectReservation,
  EffectSlot,
  RefUpdate,
} from "../coordination/effect-identity.js";
import type { OrdinaryRun } from "../coordination/ordinary-checks.js";
import {
  validateDeliveryChain,
  type deliveryLink,
  type IntegrationLookup,
} from "../delivery/links.js";
import type {
  checkReceiptBindings,
  JvmBuildFacts,
  machineReceipt,
} from "../evidence.js";
import type { ConflictPacket } from "../operations.js";
import {
  evaluatePlanAuthorization,
  type CurrentDraftPlanApprovalReader,
  type PlanState,
} from "../plans/lifecycle.js";
import { verifiedSyncAncestry, type SyncHeadReceipt } from "./chain.js";
import {
  matchingSyncCheck,
  stageCheckKey,
  type StageCheckGate,
  type StageReviewBinding,
  type SyncCheckLookup,
  type SyncCheckRecord,
  type SyncCheckSubject,
} from "./checks.js";
import {
  sameTargetBranches,
  targetPinMatches,
  type TargetBranches,
  type TargetPin,
} from "./target.js";

export type SyncPreview = TargetBranches &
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

export type SyncCandidate = TargetBranches &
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

export type SyncCheckSet = Readonly<{
  candidate: SyncCandidate;
  bindings: readonly z.infer<typeof checkReceiptBindings>[number][];
  receipts: readonly z.infer<typeof machineReceipt>[];
  attempts: Readonly<Record<string, string>>;
}>;

type DeliveryLinks = DeepReadonly<z.infer<typeof deliveryLink>[]>;
type VerifiedApproval = Readonly<{ state: PlanState; stateVersion: number }>;
type SyncReview = Readonly<{
  id: string;
  approval: Readonly<{
    binding: SyncBinding;
    stageReview: StageReviewBinding;
    checkRecords: readonly SyncCheckRecord[];
  }>;
}>;

type SyncCommitBasis = Readonly<{
  candidate: SyncCandidate;
  checks: SyncCheckSet;
  review: SyncReview;
  stageCheckGate: StageCheckGate;
  checkRecords: readonly SyncCheckRecord[];
  effectSlot: EffectSlot | null;
  pin: TargetPin | null;
  priorSyncs?: readonly SyncHeadReceipt[];
  verifiedApproval?: VerifiedApproval;
}>;

type JvmSyncCommitBinding = Readonly<{
  expected: SyncCommitBasis & Readonly<{ verifiedApproval: VerifiedApproval }>;
  links: DeliveryLinks;
  preview: SyncPreview;
}>;

export type SyncCommitTarget = Readonly<{
  kind: "sync";
  update: RefUpdate;
  binding: SyncBinding;
  stageReview: StageReviewBinding;
  jvmSyncCommit?: JvmSyncCommitBinding;
}>;

type SyncCommitReservation = EffectReservation<SyncCommitTarget>;
type OriginalSyncCommitIntent = Readonly<{
  reservation: SyncCommitReservation;
  expected: SyncCommitBasis;
  effectKey: readonly string[];
}>;

type SyncCommitRun = Pick<
  OrdinaryRun,
  "state" | "version" | "phase" | "checkerEffect" | "refEffect" | "liveRole"
> &
  Readonly<{
    links: DeliveryLinks;
    priorSyncs: readonly SyncHeadReceipt[];
    pin: TargetPin | null;
    preview: SyncPreview | null;
    candidate: SyncCandidate | null;
    worktree: Worktree;
    custody: WorktreeCustody;
  }>;

type SyncCommitGit = TargetBranches &
  Readonly<{
    base: string;
    worktree: Worktree;
    gitCommonDirectory: string;
    clean: boolean;
    expectedMerge: RefUpdate;
  }>;

export interface SyncCommitStartLookup
  extends IntegrationLookup, SyncCheckLookup {
  /** Read the current run independently of the effect snapshot. Authenticate
   * prior sync receipts against their durable observations and read the
   * current integration checkout from registered custody. */
  syncCommitRun(owner: Owner): SyncCommitRun | null;
  syncCommitSlot(owner: Owner, reservationId: string): EffectSlot | null;
  /** Independently confirm that the writer's START fence is clear for this
   * held ordinal. Missing proof holds the reservation for reconciliation. */
  syncCommitStartFence?(
    owner: Owner,
    reservationId: string,
    generation: number,
  ): "clear" | "reconciliation-required" | null;
  syncCommitIntent(
    owner: Owner,
    reservationId: string,
  ): OriginalSyncCommitIntent | null;
  /** Read the full passing review record with its completion and effect. */
  syncCommitReview(owner: Owner, reviewId: string): SyncReview | null;
  /** Observe both refs, merge base and the clean linked checkout. Re-derive
   * the merge from the original preparation in custody without advancing refs
   * or requiring the proposed commit to exist. */
  syncCommitGit(owner: Owner, reservationId: string): SyncCommitGit | null;
  readCurrentApproval: CurrentDraftPlanApprovalReader;
  syncJvmBuildFacts(subject: SyncCheckSubject): JvmBuildFacts | null;
}

type StartObservation = Pick<OrdinaryRun, "version"> &
  Readonly<{
    slot: EffectSlot | null;
    checkerHold?: OrdinaryRun["checkerEffect"] | undefined;
    refHold?: OrdinaryRun["refEffect"] | undefined;
    stageCheckGate?: StageCheckGate | null | undefined;
  }>;

function verifySyncCommitPosition(
  reservation: SyncCommitReservation,
  observed: StartObservation,
  run: SyncCommitRun,
  source: SyncCommitStartLookup,
) {
  const { owner, id, expectedVersion, target } = reservation;
  const seal = target.jvmSyncCommit;
  if (!seal?.expected?.verifiedApproval || !seal.preview) return null;
  const { expected, links, preview } = seal;
  const { candidate } = expected;
  const { binding, stageReview } = target;
  const slot = source.syncCommitSlot(owner, id);
  const original = source.syncCommitIntent(owner, id);
  if (
    !slot ||
    slot.state !== "reserved" ||
    slot.generation !== expectedVersion + 1 ||
    !same(slot, observed.slot) ||
    !same(slot.reservation, reservation) ||
    source.syncCommitStartFence?.(owner, id, slot.generation) !== "clear" ||
    !original ||
    !same(original.reservation, reservation) ||
    !same(original.expected, expected) ||
    !same(original.effectKey, [
      owner.repository,
      "ref-update",
      target.update.ref,
      target.update.parents[0],
    ]) ||
    run.version !== observed.version ||
    !validVersion(run.version + 1) ||
    run.phase !== "reviewed" ||
    run.liveRole !== "none" ||
    run.checkerEffect !== null ||
    run.checkerEffect !== observed.checkerHold ||
    !same(run.refEffect, observed.refHold) ||
    !same(run.state, expected.verifiedApproval.state) ||
    expected.verifiedApproval.stateVersion !== expectedVersion ||
    !same(run.links, links) ||
    !same(run.priorSyncs, expected.priorSyncs ?? []) ||
    !same(run.pin, expected.pin) ||
    !same(run.preview, preview) ||
    !same(run.candidate, candidate) ||
    !same(expected.checks.candidate, candidate) ||
    !sameOwner(candidate.owner, owner) ||
    !sameTargetBranches(candidate, binding) ||
    !sameTargetBranches(candidate, preview) ||
    candidate.previewId !== binding.previewId ||
    candidate.previewId !== preview.previewId ||
    candidate.previewVersion !== preview.observedVersion ||
    candidate.targetPinId !== binding.targetPinId ||
    candidate.base !== preview.base ||
    candidate.tree !== target.update.tree ||
    candidate.tree !== stageReview.subject.tree ||
    stageReview.subject.sourceId !== candidate.previewId ||
    stageReview.subject.generation !==
      (candidate.resolution?.recordedVersion ?? candidate.previewVersion) ||
    (preview.kind === "clean" &&
      (preview.tree !== candidate.tree || candidate.resolution !== null)) ||
    (preview.kind === "conflict" &&
      (preview.ambiguous || !candidate.resolution)) ||
    !same(expected.stageCheckGate, observed.stageCheckGate)
  )
    return null;
  return { slot, original };
}

function authorizeCurrentSync(
  reservation: SyncCommitReservation,
  run: SyncCommitRun,
  digest: (value: string) => string,
  source: SyncCommitStartLookup,
) {
  const { owner, target } = reservation;
  const { binding } = target;
  const active = run.state.history.at(-1);
  if (
    !active?.approval ||
    !active.review ||
    active.profile.version !== 2 ||
    active.profile.sync.policy !== "merge-pinned-main" ||
    run.state.runId !== owner.runId ||
    run.state.repository !== owner.repository ||
    binding.repository !== owner.repository ||
    binding.taskRef !== `refs/heads/${active.profile.target.branch}` ||
    binding.mainRef !== "refs/heads/main"
  )
    return null;

  const approval = evaluatePlanAuthorization(
    {
      state: run.state,
      operator: active.approval.operator,
      planRef: owner.planRef,
      repository: owner.repository,
      head: active.head,
      digest,
    },
    {
      expectedStateVersion: run.version,
      readCurrentApproval: source.readCurrentApproval.bind(source),
    },
  );
  if (approval.kind !== "eligible" || !approval.verifiedApproval) return null;

  const links = structuredClone(run.links) as z.infer<typeof deliveryLink>[];
  const chain = validateDeliveryChain(
    active,
    owner.runId,
    owner.planRef,
    links,
    source,
  );
  if (
    !chain ||
    chain.cards.length !== active.plan.cards.length ||
    !verifiedSyncAncestry(
      owner,
      binding.taskRef,
      chain.head,
      binding.taskHead,
      active.profile.limits.sessions,
      run.priorSyncs,
    ) ||
    (run.pin
      ? run.pin.id !== binding.targetPinId ||
        !targetPinMatches(
          run.pin,
          binding,
          owner,
          active.profile.target.mainTip,
          active.review.receiptId,
          active.approval.proofId,
          {
            baseline: active.head,
            links: [
              ...links,
              ...run.priorSyncs.map(({ id, parents, head }) => ({
                id,
                parent: parents[0],
                commit: head,
              })),
            ],
          },
        )
      : binding.targetPinId !== null ||
        binding.mainTip !== active.profile.target.mainTip)
  )
    return null;
  return { verifiedApproval: approval.verifiedApproval, chain };
}

function observeSyncProof(
  reservation: SyncCommitReservation,
  expected: SyncCommitBasis,
  version: number,
  source: SyncCommitStartLookup,
) {
  const { owner, target } = reservation;
  const { subject, checks } = target.stageReview;
  const gate = source.stageCheckGate?.(stageCheckKey(subject));
  const review = source.syncCommitReview(owner, expected.review.id);
  if (
    !gate ||
    !same(gate, expected.stageCheckGate) ||
    !review ||
    !same(review, expected.review) ||
    !same(review.approval.binding, target.binding) ||
    !same(review.approval.stageReview, target.stageReview) ||
    !same(review.approval.checkRecords, expected.checkRecords) ||
    !checks.length ||
    checks.length !== expected.checkRecords.length
  )
    return null;

  const build = source.syncJvmBuildFacts(subject);
  if (!build) return null;
  const records = expected.checkRecords.map((record) =>
    source.syncCheck?.(record.attempt.id),
  );
  if (
    !same(records, expected.checkRecords) ||
    !records.every(
      (record) =>
        record?.attempt.jvmBuild &&
        matchingSyncCheck(
          subject,
          record.execution.receipt,
          version,
          record,
          build,
        ),
    )
  )
    return null;
  return { gate, review, build, records };
}

/** Re-prove the existing reservation with live evidence. The task tip is
 * still the first parent at START. Commit existence belongs to recovery. */
export function verifyJvmSyncCommitStart(
  reservation: SyncCommitReservation,
  observed: StartObservation,
  run: SyncCommitRun,
  digest: (value: string) => string,
  source: SyncCommitStartLookup,
) {
  const position = verifySyncCommitPosition(reservation, observed, run, source);
  if (!position) return null;
  const authorization = authorizeCurrentSync(reservation, run, digest, source);
  if (!authorization) return null;
  const { owner, target } = reservation;
  const proof = observeSyncProof(
    reservation,
    position.original.expected,
    run.version,
    source,
  );
  if (!proof) return null;
  const git = source.syncCommitGit(owner, reservation.id);
  const { candidate } = position.original.expected;
  if (
    !git ||
    git.clean !== true ||
    !sameOwner(run.worktree, owner) ||
    run.worktree.ref !== target.binding.taskRef ||
    run.worktree.access !== "write" ||
    !same(run.worktree, git.worktree) ||
    !holdsCustody(
      run.custody,
      git.worktree,
      git.gitCommonDirectory,
      "linked",
    ) ||
    !sameTargetBranches(target.binding, git) ||
    git.base !== candidate.base ||
    !same(git.expectedMerge, target.update)
  )
    return null;

  const { chain, verifiedApproval } = authorization;
  return snapshot({
    verifiedApproval,
    jvmSyncCommitStart: { ...position, run, git, chain, ...proof },
  });
}
