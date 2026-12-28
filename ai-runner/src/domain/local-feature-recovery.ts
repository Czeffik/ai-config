import { containsCredential, freeze } from "./contract-values.js";
import { same } from "./coordination/identity.js";
import { isLocalFeatureCommitId } from "./local-feature.js";
import {
  confirmLocalFeatureCommit,
  localFeatureSignature,
  type LocalFeatureCommitIntent,
  type LocalFeatureCommitObservation,
} from "./local-feature-increment.js";
import {
  inspectLocalFeaturePrefix,
  type LocalFeatureProgress,
} from "./local-feature-progress.js";
import {
  deliverApprovedLocalBranch,
  localOutcome,
  type Files,
  type Outcome,
  type Ports,
} from "./local-feature-delivery.js";
import type { Progress } from "./local-types.js";

export type LocalFeatureRecoveryState = LocalFeatureProgress &
  Readonly<{
    active: boolean;
    assignment: Readonly<{ taskId: string; fixOf: string | null }> | null;
    pending: LocalFeatureCommitIntent | null;
    reopened: boolean;
  }>;

export type LocalFeatureRecoveryFacts = Readonly<{
  ownerUid: number;
  writer: "stopped" | "active" | "unknown";
  custody: boolean;
  allocation: "absent" | "bound" | "partial" | "unknown";
  observation:
    | (LocalFeatureCommitObservation & Readonly<{ signatureMatches: boolean }>)
    | null;
}>;

function hold<Reason extends string>(reason: Reason) {
  return freeze({ kind: "held", reason } as const);
}

function preplan(state: LocalFeatureRecoveryState) {
  return (
    state.evidence === null &&
    state.pending === null &&
    state.assignment === null &&
    state.attempts.length === 0 &&
    state.reviews.length === 0
  );
}

function observeIntendedChild(
  state: LocalFeatureRecoveryState,
  intent: LocalFeatureCommitIntent,
  observed: NonNullable<LocalFeatureRecoveryFacts["observation"]>,
) {
  const { revision, signature } = intent;
  const checked = state.attempts.at(-1);
  if (
    !checked ||
    !revision?.subject ||
    !signature ||
    !state.assignment ||
    !same(revision.reservation, state.reservation) ||
    state.assignment.taskId !== revision.subject.taskId ||
    state.assignment.fixOf !== revision.fixOf ||
    !same({ ...checked, review: null }, { ...revision, review: null }) ||
    (checked.review !== null && !same(checked.review, revision.review)) ||
    !isLocalFeatureCommitId(intent.commit) ||
    !Number.isSafeInteger(signature.timestamp) ||
    signature.timestamp < 0 ||
    !same(signature, localFeatureSignature(revision, signature.timestamp))
  )
    return hold("invalid-commit-intent");

  if (observed.signatureMatches !== true) return hold("unconfirmed-commit");
  const result = confirmLocalFeatureCommit(intent, observed);
  if (result.kind !== "recorded") return hold(result.reason);

  const attempts = [...state.attempts.slice(0, -1), result.revision];
  if (!inspectLocalFeaturePrefix({ ...state, attempts }))
    return hold("invalid-verified-prefix");
  return result;
}

export function decideLocalFeatureRecovery(
  state: LocalFeatureRecoveryState,
  facts: LocalFeatureRecoveryFacts,
) {
  const { reservation, pending } = state;
  if (
    !Number.isSafeInteger(facts.ownerUid) ||
    facts.ownerUid < 0 ||
    facts.ownerUid !== reservation.ownerUid ||
    facts.custody !== true
  )
    return hold("unverified-custody");
  if (facts.writer !== "stopped") return hold("writer-not-proven-stopped");
  if (state.active !== false) return hold("unsettled-role");
  if (state.reopened !== false) return hold("plan-reopened");
  if (
    reservation.plan !== "pending" ||
    reservation.recovery !== "clear" ||
    reservation.integration !== "pending" ||
    !isLocalFeatureCommitId(reservation.start) ||
    typeof reservation.branch?.name !== "string" ||
    reservation.branch.ref !== `refs/heads/${reservation.branch.name}` ||
    (pending !== null && (!pending || typeof pending !== "object")) ||
    !Array.isArray(state.attempts) ||
    !Array.isArray(state.reviews)
  )
    return hold("invalid-journal");

  const { observation } = facts;
  if (facts.allocation === "absent") {
    return preplan(state) && observation === null
      ? freeze({ kind: "absent" } as const)
      : hold("unconfirmed-allocation");
  }
  if (facts.allocation !== "bound") return hold("unconfirmed-allocation");
  if (
    !observation ||
    observation.owned !== true ||
    observation.clean !== true ||
    observation.taskId !== reservation.taskId ||
    observation.featureRef !== reservation.branch.ref ||
    !isLocalFeatureCommitId(observation.tree) ||
    !Array.isArray(observation.parents)
  )
    return hold("unconfirmed-worktree");

  if (preplan(state)) {
    return observation.head === reservation.start
      ? freeze({ kind: "allocated" } as const)
      : hold("unconfirmed-worktree");
  }
  if (pending) return observeIntendedChild(state, pending, observation);
  if (state.assignment !== null) return hold("unsettled-assignment");
  if (state.evidence?.decision?.kind !== "accepted")
    return hold("plan-approval-required");
  const prefix = inspectLocalFeaturePrefix(state);
  if (!prefix) return hold("invalid-verified-prefix");
  if (
    observation.head !== prefix.head ||
    (prefix.tree !== null && observation.tree !== prefix.tree) ||
    (prefix.parent !== null && !same(observation.parents, [prefix.parent]))
  )
    return hold("unconfirmed-worktree");
  return freeze({ kind: "settled", complete: prefix.complete } as const);
}

type ResumeCheckpoint = LocalFeatureProgress &
  Readonly<{ original: Files; executionAuthorized: boolean }>;

export async function resumeLocalBranch(
  task: string,
  checkpoint: ResumeCheckpoint,
  ports: Ports & Readonly<{ branch: NonNullable<Ports["branch"]> }>,
): Promise<Outcome> {
  const { original, evidence } = checkpoint;
  const progress: Progress = {
    plan: null,
    planReviews: [],
    implementations: [],
    checks: [],
    codeReviews: [],
    corrections: [],
  };
  if (checkpoint.executionAuthorized !== true)
    return localOutcome(
      progress,
      "stopped",
      "Renewed execution authorization is required.",
    );
  const requirement = typeof task === "string" ? task.trim() : "";
  if (
    !requirement ||
    containsCredential(requirement) ||
    !original ||
    typeof original !== "object" ||
    Array.isArray(original) ||
    Object.values(original).some((content) => typeof content !== "string") ||
    containsCredential(original)
  )
    return localOutcome(
      progress,
      "stopped",
      "The original task or repository context is unsafe.",
    );
  const prefix = inspectLocalFeaturePrefix(checkpoint);
  if (
    !prefix ||
    !evidence?.review ||
    !same(Object.keys(original).sort(), [...evidence.baselinePaths].sort())
  )
    return localOutcome(
      progress,
      "stopped",
      "The approved checkpoint could not be verified.",
    );

  const plan = freeze(structuredClone(evidence.plan));
  progress.plan = plan;
  progress.planReviews.push(freeze(structuredClone(evidence.review)));
  progress.checks.push(...prefix.checks);
  progress.codeReviews.push(...prefix.codeReviews);
  try {
    return await deliverApprovedLocalBranch(
      requirement,
      plan,
      original,
      ports.branch,
      ports,
      progress,
      prefix,
    );
  } catch {
    return localOutcome(progress, "stopped", "A local operation failed.");
  }
}
