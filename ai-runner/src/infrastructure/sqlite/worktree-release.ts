import {
  same,
  sameOwner,
  type Owner,
  type Worktree,
} from "../../domain/coordination/identity.js";
import type { decideWorktree } from "../../domain/coordination/worktrees.js";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { CommitProof } from "../../domain/delivery/links.js";
import type { Reader } from "./ledger.js";
import { requireCurrent, type Transaction } from "./storage.js";

type Proof = NonNullable<Parameters<typeof decideWorktree>[0]["proof"]>;
type Evidence =
  "integration" | "ordinary-verification" | "synced-verification" | "sync-head";
type Release = Readonly<{
  proof: Proof;
  source: Evidence;
  reviewerAttempt?: string;
}>;

function retainedTree(tx: Reader, source: Evidence, id: string, owner: Owner) {
  if (source === "sync-head") {
    const receipt = tx.get<{ owner: Owner; candidate: string }>(source, [id]);
    return receipt && sameOwner(receipt.owner, owner)
      ? receipt.candidate
      : null;
  }
  const record =
    source === "integration"
      ? tx.get<CommitProof>(source, [id])?.link
      : tx.get<{
          verification: { runId: string; planRef: string; candidate: string };
        }>(source, [id])?.verification;
  return record?.runId === owner.runId && record.planRef === owner.planRef
    ? record.candidate
    : null;
}

function stoppedReview(
  tx: Reader,
  owner: Owner,
  attempt: string,
  candidate: string,
) {
  const completion = tx.get<RoleCompletionIntent>("role-result", [
    owner.runId,
    attempt,
  ]);
  const observation = completion?.evidence.observation;
  if (
    !observation ||
    !completion ||
    observation.exit !== "stopped" ||
    completion.effect !== "observed" ||
    completion.evidence.review?.kind !== "passed" ||
    observation.result.kind !== "review"
  )
    return null;
  const a = observation.assignment;
  const slot = tx.get<EffectSlot>("effect", [observation.reservationId]);
  const observed = tx.get("role-observation", [observation.observationId]);
  const used = tx.get("role-observation-used", [observation.observationId]);
  return same(observed, observation) &&
    used === completion.transition.id &&
    sameOwner(a, owner) &&
    a.attemptId === attempt &&
    a.role === "reviewer" &&
    a.input === candidate &&
    a.worktree.access === "read" &&
    slot?.state === "observed" &&
    same(slot.reservation, completion.expected.reservation)
    ? a.worktree
    : null;
}

export function worktreeRelease(tx: Reader, id: string) {
  const release = tx.get<Release>("worktree-release", [id]);
  if (
    !release ||
    retainedTree(
      tx,
      release.source,
      release.proof.id,
      release.proof.worktree,
    ) !== release.proof.candidate
  )
    return null;
  if (
    release.reviewerAttempt &&
    !same(
      release.proof.worktree,
      stoppedReview(
        tx,
        release.proof.worktree,
        release.reviewerAttempt,
        release.proof.candidate,
      ),
    )
  )
    return null;
  return release.proof;
}

export function releaseIntegratedWorker(
  tx: Transaction,
  worktree: Worktree,
  id: string,
  candidate: string,
) {
  requireCurrent(
    worktree.access === "write" &&
      retainedTree(tx, "integration", id, worktree) === candidate,
  );
  tx.insert("worktree-release", [worktree.id], {
    source: "integration",
    proof: { kind: "integrated", id, worktree, candidate },
  } satisfies Release);
}

export function releaseRetainedReview(
  tx: Transaction,
  owner: Owner,
  reviewerAttempt: string,
  source: Evidence,
  id: string,
  candidate: string,
) {
  const worktree = stoppedReview(tx, owner, reviewerAttempt, candidate);
  if (!worktree || !same(worktree, tx.get("worktree", [worktree.id]))) return;
  requireCurrent(retainedTree(tx, source, id, owner) === candidate);
  if (!worktreeRelease(tx, worktree.id))
    tx.insert("worktree-release", [worktree.id], {
      source,
      reviewerAttempt,
      proof: { kind: "integrated", id, worktree, candidate },
    } satisfies Release);
}
