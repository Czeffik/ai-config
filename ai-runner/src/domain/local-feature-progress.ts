import {
  approveLocalFeaturePlan,
  prepareLocalFeatureRevision,
} from "./local-feature-increment.js";
import { freeze } from "./contract-values.js";
import { same } from "./coordination/identity.js";
import { taskForCumulativeFix } from "./local-feature-workflow.js";
import { isLocalFeatureCommitId } from "./local-feature.js";
import {
  maxCorrections,
  blockingFindings,
  type Check,
  type Review,
} from "./local-feature-delivery.js";
import { reviewSchema } from "./local-types.js";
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
    (state.integration !== "pending" && state.integration !== "integrated")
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
  return freeze({
    kind,
    pending:
      state.integration === "integrated"
        ? pending
        : [...pending, "integration"],
  } as const);
}

export type FinalReview = Readonly<{
  head: string;
  tree: string;
  digest: string;
  review: Review;
}>;

export type LocalFeatureProgress = Readonly<{
  reservation: LocalFeatureReservation;
  evidence: LocalFeaturePlanEvidence | null;
  attempts: readonly LocalFeatureRevision[];
  reviews: readonly FinalReview[];
}>;

function verifiedPrefix(state: LocalFeatureProgress) {
  const { evidence, attempts, reviews, reservation } = state;
  if (
    !evidence ||
    !reviewSchema.safeParse(evidence.review).success ||
    approveLocalFeaturePlan(reservation, evidence).kind !== "approved"
  )
    return null;

  const checks: Check[] = [];
  const codeReviews: Review[] = [];
  const completed = new Map<string, string>();
  let head = reservation.start;
  let previous: LocalFeatureRevision | undefined;
  let corrections = 0;
  let fixed = 0;
  const commits = new Set([head]);
  for (const revision of attempts) {
    const { subject, check, review, fixOf, correctionOf, paths, rationale } =
      revision;
    const retry = previous?.commit === null ? previous : null;
    if (
      subject.parent !== head ||
      !same(revision.reservation, reservation) ||
      !same(revision.approvedCheck, evidence.check) ||
      subject.attempt !== (retry ? retry.subject.attempt + 1 : 1) ||
      !check ||
      !review ||
      review.independent !== true ||
      !same(check.subject, subject) ||
      !same(review.subject, subject) ||
      check.image !== evidence.check.image ||
      check.recipe !== evidence.check.recipe ||
      typeof check.result.passed !== "boolean" ||
      typeof check.result.output !== "string" ||
      !reviewSchema.safeParse(review.result).success
    )
      return null;

    const original = completed.get(subject.taskId);
    if (retry) {
      if (subject.taskId !== retry.subject.taskId || fixOf !== retry.fixOf)
        return null;
      corrections++;
    } else if (original) {
      const prior = reviews[fixed++];
      if (
        fixOf !== original ||
        completed.size !== evidence.plan.tasks.length ||
        !prior ||
        prior.head !== head ||
        prior.tree !== previous?.subject.tree ||
        prior.digest !== evidence.digest ||
        !reviewSchema.safeParse(prior.review).success
      )
        return null;
      const required = blockingFindings(prior.review);
      if (
        !required.length ||
        taskForCumulativeFix(evidence.plan, required)?.id !== subject.taskId
      )
        return null;
      corrections++;
      codeReviews.push(prior.review);
    } else if (
      fixOf !== null ||
      subject.taskId !== evidence.plan.tasks[completed.size]?.id
    )
      return null;
    if (corrections > maxCorrections) return null;
    previous = revision;

    const approved = approveLocalFeaturePlan(
      reservation,
      { ...evidence, rationale },
      subject.taskId,
      head,
      fixOf,
    );
    if (approved.kind !== "approved") return null;
    const result = prepareLocalFeatureRevision(approved.plan, {
      subject,
      paths,
      check,
      review,
      correctionOf,
      roleExited: true,
      exactSnapshot: true,
    });
    checks.push(check.result);
    codeReviews.push(review.result);
    if (
      result.kind === "rejected" ||
      !same(result.revision, { ...revision, commit: null })
    )
      return null;
    if (revision.commit === null) {
      if (result.kind !== "unverified") return null;
      continue;
    }
    if (
      result.kind !== "verified" ||
      !isLocalFeatureCommitId(revision.commit) ||
      commits.has(revision.commit)
    )
      return null;
    commits.add(revision.commit);
    completed.set(subject.taskId, revision.commit);
    head = revision.commit;
  }

  if (previous?.commit === null) return null;
  const allTasks = completed.size === evidence.plan.tasks.length;
  const cumulative = reviews[fixed] ?? null;
  if (
    reviews.length !== fixed + Number(cumulative !== null) ||
    (cumulative &&
      (!allTasks ||
        !previous ||
        cumulative.digest !== evidence.digest ||
        cumulative.head !== head ||
        cumulative.tree !== previous.subject.tree ||
        !reviewSchema.safeParse(cumulative.review).success))
  )
    return null;
  if (cumulative) codeReviews.push(cumulative.review);
  return freeze(
    structuredClone({
      head,
      tree: previous?.subject.tree ?? null,
      parent: previous?.subject.parent ?? null,
      completedTasks: completed.size,
      corrections,
      checks,
      codeReviews,
      cumulative: cumulative?.review ?? null,
      complete:
        cumulative !== null && !blockingFindings(cumulative.review).length,
    }),
  );
}

export function inspectLocalFeaturePrefix(state: LocalFeatureProgress) {
  // Durable journals are decoded by the adapter. Missing nested fields must
  // still hold the task when a recorded revision is incomplete.
  try {
    return verifiedPrefix(state);
  } catch {
    return null;
  }
}

export function completeFeature(state: LocalFeatureProgress) {
  return inspectLocalFeaturePrefix(state)?.complete === true;
}
