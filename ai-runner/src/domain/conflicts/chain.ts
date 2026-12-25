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
  same,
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
export type ConflictChainObservation = Readonly<{
  state: PlanState;
  operator: string;
  links: DeepReadonly<z.infer<typeof deliveryLink>[]>;
}>;
export interface ConflictChainLookup extends IntegrationLookup {
  digest?(payload: string): string;
}

export function completeConflictChain(
  owner: Owner,
  active: PlanRevision,
  chain: DeliveryChain,
) {
  if (
    !active.review ||
    !active.approval ||
    chain.cards.length !== active.plan.cards.length
  )
    return null;
  return snapshot({
    owner,
    head: chain.head,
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
    same(expected, completeConflictChain(expected.owner, active, actual))
  );
}
