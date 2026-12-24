import {
  commitProof,
  directChild,
  observation,
  type CommitProof,
} from "./links.js";
import { z } from "zod";
import { freeze } from "../contracts.js";
const id = z.string().refine((value) => value.trim().length > 0);
const command = z.strictObject({
  intent: z.strictObject({
    runId: id,
    planRef: id,
    expectedParent: id,
    expectedTree: id,
    expectedCommit: id,
  }),
  observed: z.strictObject({
    commit: id,
    parents: z.array(id),
    tree: id,
    clean: z.boolean(),
  }),
});
/** Intent and observation must be independently loaded from trusted storage and Git. This decision does not itself record a receipt. */
export function reconcileCommit(raw: unknown) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const { intent, observed } = parsed.data;
  if (
    !observed.clean ||
    observed.commit !== intent.expectedCommit ||
    observed.tree !== intent.expectedTree ||
    observed.parents.length !== 1 ||
    observed.parents[0] !== intent.expectedParent
  )
    return freeze({ kind: "pause" as const });
  return freeze({ kind: "record" as const, commit: observed.commit });
}

import { type DeepReadonly } from "../contracts.js";
import { commitIntent } from "../operations.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
import {
  deliveryLink,
  type IntegrationLookup,
  validateDeliveryChain,
} from "./authorization.js";

const recover = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  links: z.array(deliveryLink),
  intent: commitIntent,
  observed: observation,
  eventId: id,
});
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type RecoveryInput = z.infer<typeof recover>;
export type RecoveryIntent = DeepReadonly<
  Omit<RecoveryInput, "state" | "digest"> & {
    state: State;
    proof: CommitProof;
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS stored state, durable commit intent, ownership, Git observation, review/check
 * receipts and absence of an existing integration receipt. An ambiguous observation
 * must retain the work and pause; this operation never repeats a Git effect. */
export interface RecoveryPort extends IntegrationLookup {
  /** Returns only the still pending, durably prepared proof for this subject. */
  pendingCommit?(runId: string, planRef: string, cardId: string): unknown;
  apply(
    intent: RecoveryIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function recoverInterruptedCommit(
  raw: unknown,
  port: RecoveryPort,
) {
  const parsed = recover.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const state = c.state as State;
  if (!state || typeof state !== "object" || !Array.isArray(state.history))
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const active = state.history.at(-1);
  if (
    !active ||
    evaluatePlanAuthorization({
      state,
      digest: c.digest,
      planRef: c.planRef,
      operator: c.operator,
      repository: state.repository,
      head: active.head,
    }).kind !== "eligible" ||
    !active.review ||
    !active.approval ||
    c.authority.actor !== c.operator ||
    c.intent.runId !== state.runId
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  if (c.intent.planRef !== c.planRef)
    return freeze({
      kind: "paused" as const,
      reason: "reconciliation-required" as const,
    });
  const proof = commitProof.safeParse(
    port.pendingCommit?.(state.runId, c.planRef, c.intent.cardId),
  );
  if (
    !proof.success ||
    JSON.stringify(proof.data.intent) !== JSON.stringify(c.intent) ||
    !validateDeliveryChain(
      active,
      state.runId,
      c.planRef,
      c.links,
      port,
      proof.data,
    )
  )
    return freeze({
      kind: "paused" as const,
      reason: "reconciliation-required" as const,
    });
  if (!directChild(c.intent, c.observed))
    return freeze({
      kind: "paused" as const,
      reason: "reconciliation-required" as const,
    });
  const { digest: _digest, ...rest } = c;
  const result = await port.apply(
    freeze({
      ...rest,
      proof: proof.data,
      state: structuredClone(state),
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  return result.kind === "recorded"
    ? freeze({
        kind: "recorded" as const,
        planRef: c.planRef,
        eventId: c.eventId,
        commit: c.intent.commit,
      })
    : freeze({ kind: "paused" as const, reason: "state-conflict" as const });
}
