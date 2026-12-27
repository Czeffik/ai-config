import type { PlanState } from "../plans/lifecycle.js";
import { conflicts } from "./selection.js";
import { z } from "zod";
import { checkRecipeId, freeze, type DeepReadonly } from "../contracts.js";
import {
  checkAttemptsByRecipe,
  checksEvidenceComplete,
  jvmBuildContext,
  machineReceipt,
  sameJvmBuildContext,
} from "../evidence.js";
import { jvmCheck, jvmMachineReceipt } from "../jvm-contracts.js";
import { commitIntent, reviewEvidence } from "../operations.js";
import { correctionFacts, validCorrection } from "./correction-binding.js";
import {
  contributor,
  type Contributor,
  validateContributors,
} from "./contributors.js";
import { passingCodeReview, reviewReceipt } from "./review-binding.js";
import { reviewSubject, sameReviewedSubject } from "./subject.js";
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
const jvmCardProof = z.strictObject({
  intent: commitIntent,
  reviewedSubject: reviewSubject,
  checks: z.array(
    z.strictObject({
      attemptId: id,
      recipe: jvmCheck,
      jvmBuild: jvmBuildContext,
      receipt: jvmMachineReceipt,
    }),
  ),
  git: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("candidate"),
      taskHead: gitObject,
      ref: id,
      clean: z.literal(true),
      build: jvmBuildContext,
    }),
    z.strictObject({
      kind: z.literal("committed"),
      taskHead: gitObject.optional(),
      observed: observation,
      build: jvmBuildContext,
    }),
  ]),
});
const parseJvmCardProof = jvmCardProof.safeParse;
export function directChild(
  intent: z.infer<typeof commitIntent>,
  observed: DeepReadonly<z.infer<typeof observation>>,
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
export type JvmCardProof = DeepReadonly<z.infer<typeof jvmCardProof>>;
type Active = PlanState["history"][number];
type PendingMode = "prepare" | "recover";
export type JvmCardProofQuery = Readonly<{
  kind: "historical" | PendingMode;
  runId: string;
  planRef: string;
  cardId: string;
  integrationId: string;
}>;
/** A trusted integration read joins the actual direct child with its independently
 * recorded intent, checked F7a decision and complete contributor inventory. */
export interface IntegrationLookup {
  integration?(id: string): unknown;
  /** Read the intent, reviewed subject and settled checker attempts from
   * custody, with independent Git observations. For preparation, use the
   * sole current reviewed subject and the independently prepared intent. For
   * recovery, verify the live task tip against the durable intent. Historical
   * builds retain the original checked parent metadata. */
  jvmCardProof?(query: JvmCardProofQuery): unknown;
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

function validJvmGit(
  git: JvmCardProof["git"],
  intent: CommitProof["intent"],
  reviewedRef: string,
  mode: JvmCardProofQuery["kind"],
) {
  const { build } = git;
  if (
    build.phase !== "ordinary-card" ||
    build.runId !== intent.runId ||
    build.planRef !== intent.planRef ||
    build.head !== intent.parent ||
    build.tree !== intent.tree
  )
    return false;
  if (mode === "prepare")
    return (
      git.kind === "candidate" &&
      git.taskHead === intent.parent &&
      git.ref === reviewedRef
    );
  return (
    git.kind === "committed" &&
    directChild(intent, git.observed) &&
    (mode === "historical" || git.taskHead === intent.commit)
  );
}

function verifiedJvmCardProof(
  profile: Extract<Active["profile"], { version: 2 }>,
  proof: CommitProof,
  port: IntegrationLookup,
  kind: JvmCardProofQuery["kind"],
) {
  const { intent, codeReview, link } = proof;
  const { runId, planRef, cardId } = intent;
  const found = parseJvmCardProof(
    port.jvmCardProof?.({
      kind,
      runId,
      planRef,
      cardId,
      integrationId: link.id,
    }),
  );
  if (!found.success) return null;
  const { git, reviewedSubject, checks } = found.data;
  const jvmBuild = git.build;
  if (
    JSON.stringify(found.data.intent) !== JSON.stringify(intent) ||
    !validJvmGit(git, intent, link.review.reviewedRef, kind) ||
    reviewedSubject.runId !== runId ||
    reviewedSubject.planRef !== planRef ||
    reviewedSubject.phase !== "reviewed" ||
    !sameReviewedSubject(
      reviewedSubject,
      { ...codeReview, jvmBuild },
      proof.correction?.correctionAttemptId ?? null,
    ) ||
    checks.length !== link.checkReceipts.length
  )
    return null;
  const byRecipe = new Map(
    checks.map((record) => [record.recipe.recipeId, record]),
  );
  if (byRecipe.size !== checks.length) return null;
  for (const receipt of link.checkReceipts) {
    const record = byRecipe.get(receipt.recipeId);
    const recipe = profile.checks.find(
      (approved) => approved.recipeId === receipt.recipeId,
    );
    if (
      !record ||
      !recipe ||
      !Object.hasOwn(link.attempts, receipt.recipeId) ||
      record.attemptId !== link.attempts[receipt.recipeId] ||
      !sameJvmBuildContext(record.jvmBuild, jvmBuild) ||
      JSON.stringify(record.recipe) !== JSON.stringify(recipe) ||
      JSON.stringify(record.receipt) !== JSON.stringify(receipt)
    )
      return null;
  }
  return found.data;
}

/** Before requesting a commit and when reading its receipt, apply identical rules. */
export function validateDeliveryChain(
  active: Active,
  runId: string,
  planRef: string,
  links: Link[],
  facts: IntegrationLookup,
  pending?: CommitProof,
  pendingMode: PendingMode = "prepare",
) {
  if (
    !active.review ||
    (active.profile.version === 2 && active.ref !== planRef)
  )
    return null;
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
  let pendingJvmProof: JvmCardProof | undefined;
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
      })
    )
      return null;
    const jvmProof =
      active.profile.version === 2
        ? verifiedJvmCardProof(
            active.profile,
            proof,
            facts,
            stored ? "historical" : pendingMode,
          )
        : undefined;
    if (
      jvmProof === null ||
      !checksEvidenceComplete(
        active.profile,
        { scope: "card", cardId },
        checkBindings,
        checkReceipts,
        {
          runId,
          planRef,
          candidate,
          attempts: entry.attempts,
          jvmBuild: jvmProof?.git.build,
        },
      )
    )
      return null;
    if (!stored && jvmProof) pendingJvmProof = jvmProof;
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
    ...(pendingJvmProof && { pendingJvmProof }),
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
