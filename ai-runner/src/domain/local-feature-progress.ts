import {
  approveLocalFeaturePlan,
  prepareLocalFeatureRevision,
} from "./local-feature-increment.js";
import { freeze } from "./contract-values.js";
import { same } from "./coordination/identity.js";
import { taskForCumulativeFix } from "./local-feature-workflow.js";
import { isLocalFeatureCommitId } from "./local-feature.js";
import { maxCorrections, blockingFindings, type Review } from "./local.js";
import type {
  LocalFeaturePlanEvidence,
  LocalFeatureRevision,
} from "./local-feature-increment.js";
import type { LocalFeatureReservation } from "./local-feature.js";

type Actions = Readonly<{
  version: number;
  observed: number;
  plan: string;
  approved: string | null;
  digest: string | null;
  recovery: string;
  integration: string;
  verified: boolean;
}>;

export function localFeatureActions(state: Actions) {
  const pending: string[] = [];
  if (
    !Number.isSafeInteger(state.version) ||
    state.version < 1 ||
    state.version !== state.observed ||
    state.integration !== "pending"
  )
    pending.push("inspect journal");
  if (
    state.plan !== "accepted" ||
    !state.digest ||
    state.digest !== state.approved
  )
    pending.push(
      state.plan === "declined" || state.plan === "reopened"
        ? "new plan"
        : "plan approval",
    );
  if (state.recovery !== "clear") pending.push("recovery");
  if (state.verified !== true) pending.push("verification");
  const kind = pending.length ? "blocked" : "verified";
  return freeze({ kind, pending: [...pending, "integration"] } as const);
}

export type FinalReview = Readonly<{
  head: string;
  tree: string;
  digest: string;
  review: Review;
}>;

export function completeFeature(
  state: Readonly<{
    reservation: LocalFeatureReservation;
    evidence: LocalFeaturePlanEvidence | null;
    attempts: readonly LocalFeatureRevision[];
    reviews: readonly FinalReview[];
  }>,
) {
  const { evidence, attempts, reviews, reservation } = state;
  const last = attempts.at(-1);
  const final = reviews.at(-1);
  if (
    !last?.commit ||
    !final ||
    !evidence ||
    !evidence.review ||
    blockingFindings(evidence.review).length ||
    final.digest !== evidence.digest ||
    final.head !== last.commit ||
    final.tree !== last.subject.tree ||
    blockingFindings(final.review).length
  )
    return false;
  const completed = new Map<string, string>();
  let parent = reservation.start;
  let previous: LocalFeatureRevision | undefined;
  let corrections = 0;
  let fixed = 0;
  const commits = new Set([parent]);
  for (const revision of attempts) {
    const { subject, check, review, fixOf, correctionOf, paths, rationale } =
      revision;
    const retry = previous?.commit === null ? previous : null;
    if (
      subject.parent !== parent ||
      !same(revision.reservation, reservation) ||
      !same(revision.approvedCheck, evidence.check) ||
      subject.attempt !== (retry ? retry.subject.attempt + 1 : 1) ||
      !check ||
      !review ||
      !review.independent ||
      !same(check.subject, subject) ||
      !same(review.subject, subject) ||
      check.image !== evidence.check.image ||
      check.recipe !== evidence.check.recipe ||
      typeof check.result.passed !== "boolean"
    )
      return false;
    const original = completed.get(subject.taskId);
    if (retry) {
      if (subject.taskId !== retry.subject.taskId || fixOf !== retry.fixOf)
        return false;
      corrections++;
    } else if (original) {
      const prior = reviews[fixed++];
      if (
        fixOf !== original ||
        completed.size !== evidence.plan.tasks.length ||
        !prior ||
        prior.head !== parent ||
        prior.tree !== previous?.subject.tree ||
        prior.digest !== subject.planDigest
      )
        return false;
      const required = blockingFindings(prior.review);
      if (
        !required.length ||
        taskForCumulativeFix(evidence.plan, required)?.id !== subject.taskId
      )
        return false;
      corrections++;
    } else if (
      fixOf !== null ||
      subject.taskId !== evidence.plan.tasks[completed.size]?.id
    )
      return false;
    if (corrections > maxCorrections) return false;
    previous = revision;
    const approved = approveLocalFeaturePlan(
      reservation,
      { ...evidence, rationale },
      subject.taskId,
      parent,
      fixOf,
    );
    if (approved.kind !== "approved") return false;
    const result = prepareLocalFeatureRevision(approved.plan, {
      subject,
      paths,
      check,
      review,
      correctionOf,
      roleExited: true,
      exactSnapshot: true,
    });
    if (revision.commit === null) {
      if (result.kind !== "unverified") return false;
      continue;
    }
    if (
      result.kind !== "verified" ||
      !isLocalFeatureCommitId(revision.commit) ||
      commits.has(revision.commit)
    )
      return false;
    commits.add(revision.commit);
    completed.set(subject.taskId, revision.commit);
    parent = revision.commit;
  }
  return (
    fixed + 1 === reviews.length &&
    completed.size === evidence.plan.tasks.length
  );
}
