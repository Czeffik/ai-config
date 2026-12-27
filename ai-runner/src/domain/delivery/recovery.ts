import {
  commitProof,
  directChild,
  observation,
  type CommitProof,
  type JvmCardProof,
} from "./links.js";
import { z } from "zod";
import { freeze } from "../contracts.js";
import { jvmBuildContext, sameJvmBuildContext } from "../evidence.js";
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
const validateReconciliationInput = command.safeParse;

/** Intent and observation must be independently loaded from trusted storage and Git. This decision does not itself record a receipt. */
export function reconcileCommit(raw: unknown) {
  const parsed = validateReconciliationInput(raw);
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
import type { PlanState } from "../plans/lifecycle.js";
import {
  approvedPlanSnapshot,
  planSnapshot,
  type PlanApprovalLookup,
} from "./approval.js";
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
const parseLegacyPending = commitProof.transform((proof) => ({
  proof,
  jvmBuild: undefined,
})).safeParse;
const parseJvmPending = z.strictObject({
  proof: commitProof,
  jvmBuild: jvmBuildContext,
}).safeParse;
const reconciliationRequired = freeze({
  kind: "paused" as const,
  reason: "reconciliation-required" as const,
});
type RecoveryInput = z.infer<typeof recover>;
export type RecoveryIntent = DeepReadonly<
  Omit<RecoveryInput, "state" | "digest"> & {
    state: PlanState;
    proof: CommitProof;
    jvmProof?: JvmCardProof;
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS stored state, durable commit intent, ownership, Git observation, review/check
 * receipts and absence of an existing integration receipt. Recheck the exact JVM
 * approval, durable build seal and proof of the current committed tip under the same
 * guard. An ambiguous observation retains the work and pauses. The only write records
 * the verified commit. */
export interface RecoveryPort extends IntegrationLookup, PlanApprovalLookup {
  /** Returns the still pending CommitProof for v1. For JVM, read { proof, jvmBuild }
   * from the same durable record, with jvmBuild retained from the prepared Git proof. */
  pendingCommit?(runId: string, planRef: string, cardId: string): unknown;
  apply(
    intent: RecoveryIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function recoverInterruptedCommit(
  raw: unknown,
  port: RecoveryPort,
) {
  const input = validateRecoveryInput(raw, port);
  if (input.kind === "rejected") return input;
  const { c, state, active } = input;
  if (c.intent.planRef !== c.planRef) return reconciliationRequired;
  const proof = validatePendingCommit(input, port);
  if (proof.kind === "paused") return proof;
  if (!directChild(c.intent, c.observed)) return reconciliationRequired;
  const { digest: _digest, ...rest } = c;
  const result = await port.apply(
    freeze({
      ...rest,
      proof: proof.data,
      ...(proof.jvmProof && { jvmProof: proof.jvmProof }),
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

function validateRecoveryInput(raw: unknown, lookup: PlanApprovalLookup) {
  const parsed = recover.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, lookup);
  if (!plan || c.intent.runId !== plan.state.runId)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, c, ...plan };
}

type ValidatedRecovery = Extract<
  ReturnType<typeof validateRecoveryInput>,
  { kind: "valid" }
>;

function validatePendingCommit(
  { c, state, active }: ValidatedRecovery,
  port: RecoveryPort,
) {
  const stored = port.pendingCommit?.(state.runId, c.planRef, c.intent.cardId);
  const pending =
    active.profile.version === 2
      ? parseJvmPending(stored)
      : parseLegacyPending(stored);
  if (
    !pending.success ||
    JSON.stringify(pending.data.proof.intent) !== JSON.stringify(c.intent)
  )
    return reconciliationRequired;
  const { proof, jvmBuild } = pending.data;
  const chain = validateDeliveryChain(
    active,
    state.runId,
    c.planRef,
    c.links,
    port,
    proof,
    "recover",
  );
  if (
    !chain ||
    !sameJvmBuildContext(jvmBuild, chain.pendingJvmProof?.git.build)
  )
    return reconciliationRequired;
  return {
    kind: "valid" as const,
    data: proof,
    jvmProof: chain.pendingJvmProof,
  };
}
