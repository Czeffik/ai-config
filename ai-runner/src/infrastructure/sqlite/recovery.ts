import {
  releaseIntegratedWorker,
  releaseRetainedReview,
} from "./worktree-release.js";
import { retireVerification } from "./ordinary.js";
import type { ClaimPort } from "../../domain/delivery/claim.js";
import { directChild } from "../../domain/delivery/links.js";
import type { RecoveryPort } from "../../domain/delivery/recovery.js";
import type { Schedule } from "../../domain/delivery/schedule.js";
import type { decideOrdinaryCardCommit } from "../../domain/coordination/ordinary-delivery.js";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import { same, type Worktree } from "../../domain/coordination/identity.js";
import {
  bump,
  requireApproval,
  requireRun,
  runEvent,
  uniqueEvidence,
  verdict,
  writeRun,
  type Supervisor,
} from "./ledger.js";
import { requireCurrent, type Storage } from "./storage.js";

type Commit = Extract<
  ReturnType<typeof decideOrdinaryCardCommit>,
  { kind: "eligible" }
>;
type EffectObservation = NonNullable<
  Parameters<
    typeof import("../../domain/coordination/effects.js").decideEffect
  >[0]["observation"]
>;

export function recovery(store: Storage, supervisor: Supervisor) {
  const integration = (id: string) =>
    store.read((tx) => tx.get("integration", [id]));
  const claim: ClaimPort = {
    integration,
    workerReservation: (id) =>
      store.read((tx) => tx.get("worker-reservation", [id])),
    async apply(intent) {
      return verdict(
        writeRun(store, supervisor, intent.state.runId, (tx) => {
          const owner = {
            runId: intent.state.runId,
            planRef: intent.planRef,
            repository: intent.state.repository,
          };
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          const slot = tx.get<Worktree>("worktree-proposal", [
            intent.attemptId,
          ]);
          requireCurrent(
            slot &&
              slot.claimId === intent.claimId &&
              slot.generation === intent.generation &&
              slot.path === intent.observedPath &&
              slot.head === intent.observedHead,
          );
          tx.expect("worktree", [slot.id], slot);
          tx.expect(
            "worker-reservation",
            [intent.attemptId],
            intent.reservation,
          );
          requireCurrent(
            same(
              tx.get("links", [owner.runId, owner.planRef]) ?? [],
              intent.links,
            ),
          );
          tx.insert("claim", [intent.claimId], {
            id: intent.claimId,
            generation: intent.generation,
            runId: owner.runId,
            planRef: owner.planRef,
            cardId: intent.cardId,
            attemptId: intent.attemptId,
            head: slot.head,
          });
          tx.put("worker-reservation", [intent.attemptId], {
            ...intent.reservation,
            status: "registered",
          });
          runEvent(
            tx,
            owner,
            `claim:${intent.claimId}`,
            "worktree-registered",
            slot,
          );
          bump(tx, run);
        }),
      );
    },
  };
  const commit: RecoveryPort = {
    integration,
    pendingCommit: (id, ref, card) =>
      store.read(
        (tx) =>
          tx.get<Commit>("commit-intent", [id, ref, card])?.delivery.proof ??
          null,
      ),
    async apply(intent) {
      return verdict(
        writeRun(store, supervisor, intent.state.runId, (tx) => {
          const owner = {
            runId: intent.state.runId,
            planRef: intent.planRef,
            repository: intent.state.repository,
          };
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          const scope = [owner.runId, owner.planRef];
          const pending = tx.get<Commit>("commit-intent", [
            ...scope,
            intent.intent.cardId,
          ]);
          requireCurrent(
            pending &&
              same(pending.delivery.proof, intent.proof) &&
              same(pending.delivery.intent, intent.intent) &&
              directChild(intent.intent, {
                ...intent.observed,
                parents: [...intent.observed.parents],
              }) &&
              same(tx.get("links", scope) ?? [], intent.links),
          );
          const slot = tx.get<EffectSlot>("effect", [pending.reservation.id]);
          const observation = tx.get<EffectObservation>(
            "effect-current-observation",
            [pending.reservation.id],
          );
          requireCurrent(
            slot?.state === "observed" &&
              same(slot.reservation, pending.reservation) &&
              observation?.status === "observed" &&
              observation.result.kind === "ref-updated" &&
              observation.result.clean &&
              observation.result.update.commit === intent.observed.commit &&
              observation.result.update.tree === intent.observed.tree &&
              same(observation.result.update.parents, intent.observed.parents),
          );
          const { link, contributors } = intent.proof;
          tx.expect(
            "code-review",
            [intent.proof.codeReview.review.id],
            intent.proof.codeReview,
          );
          for (const receipt of link.checkReceipts)
            tx.expect("check-receipt", [receipt.id], receipt);
          const scheduled = tx.get<Schedule>("schedule", scope);
          if (scheduled !== null) {
            requireCurrent(scheduled.checkedCardId === link.cardId);
            tx.put("schedule", scope, { ...scheduled, checkedCardId: null });
          }
          uniqueEvidence(tx, "integration", link.id, {
            ...intent.proof,
            observed: intent.observed,
          });
          tx.insert("integrated-card", [...scope, link.cardId], link.id);
          tx.put("links", scope, [...intent.links, link]);
          tx.put("execution-head", scope, link.commit);
          retireVerification(tx, owner, link.commit, link.id);
          tx.put("integrated-attempts", scope, [
            ...new Set([
              ...(tx.get<string[]>("integrated-attempts", scope) ?? []),
              ...contributors.map((c) => c.attemptId),
              link.review.attemptId,
            ]),
          ]);
          releaseIntegratedWorker(
            tx,
            pending.guard.worktree,
            link.id,
            link.candidate,
          );
          releaseRetainedReview(
            tx,
            owner,
            link.review.attemptId,
            "integration",
            link.id,
            link.candidate,
          );
          tx.delete("commit-intent", [...scope, link.cardId]);
          tx.delete("review-subject", scope);
          tx.delete("ordinary-subject", scope);
          runEvent(tx, owner, intent.eventId, "card-integrated", link);
          bump(tx, run, { phase: "implementing" });
        }),
      );
    },
  };
  return { claim, commit };
}
