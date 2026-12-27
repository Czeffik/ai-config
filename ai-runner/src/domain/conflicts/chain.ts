import type { z } from "zod";
import type { DeepReadonly } from "../contracts.js";
import {
  validateDeliveryChain,
  type deliveryLink,
  type IntegrationLookup,
} from "../delivery/links.js";
import {
  evaluatePlanAuthorization,
  type askQuestion,
} from "../plans/lifecycle.js";
import {
  gitObject,
  same,
  sameOwner,
  snapshot,
  type Owner,
  type SyncBinding,
} from "../coordination/identity.js";

type PlanState = Extract<
  ReturnType<typeof askQuestion>,
  { kind: "asked" }
>["state"];
type PlanRevision = PlanState["history"][number];
type DeliveryChain = NonNullable<ReturnType<typeof validateDeliveryChain>>;
export type SyncHeadReceipt = Readonly<{
  id: string;
  reservationId: string;
  recordedVersion: number;
  owner: Owner;
  taskRef: string;
  head: string;
  candidate: string;
  parents: readonly [string, string];
  previewId: string;
  targetPinId: string | null;
  checkReceiptIds: readonly string[];
  reviewId: string;
  reviewAttemptId: string;
  checkAttemptIds: readonly string[];
}>;

/** The receipt reader authenticates each record against its durable Git effect. */
export function verifiedSyncAncestry(
  owner: Owner,
  taskRef: string,
  cardHead: string,
  expectedHead: string,
  sessionLimit: number,
  receipts: readonly SyncHeadReceipt[],
) {
  if (receipts.length > sessionLimit) return false;
  let head = cardHead;
  let version = 0;
  const seen = new Set([head]);
  for (const receipt of receipts) {
    if (
      !sameOwner(receipt.owner, owner) ||
      receipt.taskRef !== taskRef ||
      receipt.parents.length !== 2 ||
      receipt.parents[0] !== head ||
      receipt.parents[1] === head ||
      receipt.parents[1] === receipt.head ||
      !gitObject.safeParse(receipt.parents[1]).success ||
      !gitObject.safeParse(receipt.head).success ||
      seen.has(receipt.head) ||
      receipt.recordedVersion <= version
    )
      return false;
    head = receipt.head;
    version = receipt.recordedVersion;
    seen.add(head);
  }
  return head === expectedHead;
}
export type ConflictChainObservation = Readonly<{
  state: PlanState;
  operator: string;
  links: DeepReadonly<z.infer<typeof deliveryLink>[]>;
  priorSyncs?: readonly SyncHeadReceipt[];
}>;
export interface ConflictChainLookup extends IntegrationLookup {
  digest?(payload: string): string;
}

export function completeConflictChain(
  owner: Owner,
  active: PlanRevision,
  chain: DeliveryChain,
  priorSyncs: readonly SyncHeadReceipt[] = [],
) {
  if (
    !active.review ||
    !active.approval ||
    chain.cards.length !== active.plan.cards.length ||
    !verifiedSyncAncestry(
      owner,
      `refs/heads/${active.profile.target.branch}`,
      chain.head,
      priorSyncs.at(-1)?.head ?? chain.head,
      active.profile.limits.sessions,
      priorSyncs,
    )
  )
    return null;
  return snapshot({
    owner,
    head: priorSyncs.at(-1)?.head ?? chain.head,
    ...(priorSyncs.length ? { priorSyncs } : {}),
    cards: chain.cards,
    receipts: chain.receipts,
    attempts: chain.attempts,
    approvalProofId: active.approval.proofId,
    planReviewId: active.review.receiptId,
  });
}
export type CompletedConflictChain = NonNullable<
  ReturnType<typeof completeConflictChain>
>;

/** Re-read the current approved plan and actual F3b integration receipts before
 * spending a conflict session. A pinned target does not establish card completion. */
export function conflictChainCurrent(
  expected: CompletedConflictChain,
  binding: SyncBinding,
  observed: ConflictChainObservation | null | undefined,
  source: ConflictChainLookup | undefined,
) {
  const active = observed?.state.history.at(-1);
  const digest = source?.digest;
  if (
    !active ||
    !observed ||
    !source ||
    !digest ||
    binding.taskHead !== expected.head ||
    binding.repository !== expected.owner.repository ||
    observed.state.repository !== binding.repository ||
    observed.state.runId !== expected.owner.runId ||
    active.ref !== expected.owner.planRef ||
    evaluatePlanAuthorization({
      state: observed.state,
      operator: observed.operator,
      digest,
      planRef: expected.owner.planRef,
      repository: binding.repository,
      head: active.head,
    }).kind !== "eligible"
  )
    return false;
  const links = structuredClone(observed.links) as z.infer<
    typeof deliveryLink
  >[];
  const actual = validateDeliveryChain(
    active,
    expected.owner.runId,
    expected.owner.planRef,
    links,
    source,
  );
  return (
    !!actual &&
    same(
      expected,
      completeConflictChain(
        expected.owner,
        active,
        actual,
        observed.priorSyncs,
      ),
    )
  );
}
