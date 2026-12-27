import { conflicts } from "./selection.js";
import { z } from "zod";
import { checkRecipeId, freeze } from "../contracts.js";
import {
  checkAttemptsByRecipe,
  checksEvidenceComplete,
  machineReceipt,
} from "../evidence.js";
import { commitIntent, reviewEvidence } from "../operations.js";
import { correctionFacts, validCorrection } from "./correction-binding.js";
import {
  contributor,
  type Contributor,
  validateContributors,
} from "./contributors.js";
import { passingCodeReview, reviewReceipt } from "./review-binding.js";
const id = z.string().refine((v) => v.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
export const deliveryLink = z.strictObject({
  id,
  runId: id,
  planRef: id,
  cardId: id,
  parent: gitObject,
  commit: gitObject,
  candidate: gitObject,
  checkBindings: z.array(
    z.strictObject({ recipeId: checkRecipeId, receiptId: id }),
  ),
  checkReceipts: z.array(machineReceipt),
  attempts: checkAttemptsByRecipe,
  review: reviewEvidence,
});

export const commitProof = correctionFacts.extend({
  link: deliveryLink,
  intent: commitIntent,
  codeReview: reviewReceipt,
  contributors: z.array(contributor),
});
export const observation = z.strictObject({
  commit: gitObject,
  tree: gitObject,
  parents: z.array(gitObject),
  clean: z.boolean(),
});
const integration = commitProof.extend({ observed: observation });
export function directChild(
  intent: z.infer<typeof commitIntent>,
  observed: z.infer<typeof observation>,
) {
  return (
    observed.clean &&
    observed.commit === intent.commit &&
    observed.tree === intent.tree &&
    observed.parents.length === 1 &&
    observed.parents[0] === intent.parent
  );
}
type Link = z.infer<typeof deliveryLink>;
export type CommitProof = z.infer<typeof commitProof>;
type Active = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"]["history"][number];
/** A trusted integration read joins the actual direct child with its independently
 * recorded intent, checked F7a decision and complete contributor inventory. */
export interface IntegrationLookup {
  integration?(id: string): unknown;
}

// The schema normalizes named fields. Recipe keys are dynamic and can arrive in any order.
function sameLink(stored: Link, requested: Link) {
  const { attempts, ...first } = stored;
  const { attempts: other, ...second } = requested;
  return (
    Object.keys(attempts).length === Object.keys(other).length &&
    Object.entries(attempts).every(
      ([recipe, id]) => Object.hasOwn(other, recipe) && other[recipe] === id,
    ) &&
    JSON.stringify(first) === JSON.stringify(second)
  );
}

/** Before requesting a commit and when reading its receipt, apply identical rules. */
export function validateDeliveryChain(
  active: Active,
  runId: string,
  planRef: string,
  links: Link[],
  facts: IntegrationLookup,
  pending?: CommitProof,
) {
  if (!active.review) return null;
  let head = active.head;
  const authors: Contributor[] = [];
  const cards = new Set<string>(),
    commits = new Set([head]),
    receipts = new Set([active.review.receiptId]),
    attempts = new Set<string>();
  const normalized = z.array(deliveryLink).safeParse(links);
  if (!normalized.success) return null;
  const entries = pending
    ? [...normalized.data, pending.link]
    : normalized.data;
  for (const entry of entries) {
    const stored =
      entry === pending?.link
        ? null
        : integration.safeParse(facts.integration?.(entry.id));
    if (
      stored &&
      (!stored.success ||
        !directChild(stored.data.intent, stored.data.observed))
    )
      return null;
    const proof = stored ? stored.data : pending;
    if (!proof || !sameLink(proof.link, entry)) return null;
    const { intent, codeReview } = proof;
    const { cardId, candidate, review, checkReceipts, checkBindings } = entry;
    const card = active.plan.cards.find((item) => item.id === cardId);
    const contributors = validateContributors(
      proof.contributors,
      runId,
      planRef,
      active.plan.cards.map((item) => item.id),
    );
    const worker = contributors?.find(
      (entry) => entry.attemptId === codeReview.workerAttemptId,
    );
    if (
      !worker ||
      !validCorrection(
        proof,
        entry,
        worker,
        (contributors ?? [])
          .filter(
            (author) =>
              author.cardId === cardId && author.role === "correction",
          )
          .map((author) => author.attemptId),
      ) ||
      !card ||
      !contributors ||
      cards.has(cardId) ||
      card.dependsOn.some((dep) => !cards.has(dep)) ||
      entry.runId !== runId ||
      entry.planRef !== planRef ||
      entry.parent !== head ||
      commits.has(entry.commit) ||
      intent.runId !== runId ||
      intent.planRef !== planRef ||
      intent.cardId !== cardId ||
      intent.parent !== head ||
      intent.tree !== candidate ||
      intent.commit !== entry.commit ||
      intent.reviewReceiptId !== review.id ||
      JSON.stringify(intent.checkReceipts) !== JSON.stringify(checkBindings) ||
      !passingCodeReview(codeReview, {
        runId,
        planRef,
        cardId,
        head,
        candidate,
        review,
        checkReceipts,
        contributors,
      }) ||
      !checksEvidenceComplete(
        active.profile,
        { scope: "card", cardId },
        checkBindings,
        checkReceipts,
        { runId, planRef, candidate, attempts: entry.attempts },
      )
    )
      return null;
    const correction = proof.correction;
    const receiptIds = [
      ...(correction?.previousCheckIds ?? []),
      ...(correction?.kind === "review" ? [correction.originalReviewId] : []),
      ...(correction?.recheckReceiptId ? [correction.recheckReceiptId] : []),
      entry.id,
      review.id,
      ...checkReceipts.map((check) => check.id),
    ];
    const cardAuthors = contributors.filter(
      (author) => author.cardId === cardId,
    );
    authors.push(...cardAuthors);
    const attemptIds = [
      ...cardAuthors.map((author) => author.attemptId),
      review.attemptId,
      ...checkReceipts.map((check) => check.attemptId),
    ];
    for (const id of receiptIds) {
      if (receipts.has(id)) return null;
      receipts.add(id);
    }
    for (const id of attemptIds) {
      if (attempts.has(id)) return null;
      attempts.add(id);
    }
    cards.add(cardId);
    commits.add(entry.commit);
    head = entry.commit;
  }
  return freeze({
    head,
    cards: [...cards],
    authors,
    receipts: [...receipts],
    attempts: [...attempts],
  });
}

/** After validating the complete direct-child chain, carry only the prior
 * context across independent integrations. Never adopt the original candidate. */
export function independentExtension(
  active: Active,
  cardId: string,
  links: readonly Link[],
  base: string,
) {
  const card = active.plan.cards.find((entry) => entry.id === cardId);
  const at = [active.head, ...links.map((link) => link.commit)].indexOf(base);
  if (!card || at < 0 || links.some((link) => link.cardId === cardId))
    return false;
  const prior = links.slice(0, at);
  if (card.dependsOn.some((dep) => !prior.some((link) => link.cardId === dep)))
    return false;
  return links.slice(at).every((link) => {
    const other = active.plan.cards.find((entry) => entry.id === link.cardId);
    return other && !conflicts(card, other);
  });
}
