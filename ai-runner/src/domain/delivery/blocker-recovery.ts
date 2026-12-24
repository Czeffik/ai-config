import { independentExtension } from "./links.js";
import {
  questionDisposition,
  readBlocker,
  type Blocker,
  type BlockerLookup,
} from "./blocker.js";
import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
import {
  deliveryLink,
  type IntegrationLookup,
  validateDeliveryChain,
} from "./authorization.js";
const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const claim = z.strictObject({
  id,
  generation: z.number().int().positive().safe(),
  cardId: id,
  path: z.string().startsWith("/"),
  head: gitObject,
  attemptId: id,
});
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  observedHead: gitObject,
  links: z.array(deliveryLink),
  claim,
  observedClaim: claim,
  role: z.enum(["implementer", "reviewer", "correction"]),
  workerStatus: z.enum(["verified-stopped", "running", "uncertain"]),
  question: z.strictObject({
    id,
    generation: z.number().int().positive().safe(),
    text: id,
    consequence: id,
    recommendation: id,
    affectedIds: z.array(id).min(1),
  }),
  marker: z.strictObject({
    claimId: id,
    claimGeneration: z.number().int().positive().safe(),
    attemptId: id,
    questionId: id,
    questionGeneration: z.number().int().positive().safe(),
  }),
  questionRecorded: z.boolean(),
  eventId: id,
});
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type Input = z.infer<typeof command>;
export type BlockerRecoveryIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> &
    ReturnType<typeof questionDisposition> & {
      state: State;
      blocker: Blocker;
      planReviewId: string;
      approvalProofId: string;
    }
>;
/** CAS the current chain, observed HEAD, original claim base, stored claim generation, role result, stopped process, question generation and
 * current owner/plan. Persist a missing question and release only this exact claim in
 * one transaction; preserve the worker and never create an answer or start a role. */
export interface BlockerRecoveryPort extends IntegrationLookup, BlockerLookup {
  apply(
    intent: BlockerRecoveryIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function recoverBlockedClaim(
  raw: unknown,
  port: BlockerRecoveryPort,
) {
  const parsed = command.safeParse(raw);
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
    new Set(c.question.affectedIds).size !== c.question.affectedIds.length ||
    !c.question.affectedIds.includes(c.claim.cardId) ||
    c.question.affectedIds.some(
      (id) => !active.plan.cards.some((card: { id: string }) => card.id === id),
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const chain = validateDeliveryChain(
    active,
    state.runId,
    c.planRef,
    c.links,
    port,
  );
  const blocker =
    chain &&
    readBlocker(
      port,
      state.runId,
      c.planRef,
      c.claim.head,
      chain.attempts,
      c.marker.attemptId,
      c.claim,
      c.question,
    );
  if (
    !chain ||
    !blocker ||
    blocker.reservation.role !== c.role ||
    !independentExtension(active, c.claim.cardId, c.links, c.claim.head) ||
    chain.head !== c.observedHead ||
    c.workerStatus !== "verified-stopped" ||
    c.marker.claimId !== c.claim.id ||
    c.marker.claimGeneration !== c.claim.generation ||
    c.marker.questionId !== c.question.id ||
    c.marker.questionGeneration !== c.question.generation ||
    c.claim.id !== c.observedClaim.id ||
    c.claim.generation !== c.observedClaim.generation ||
    c.claim.cardId !== c.observedClaim.cardId ||
    c.claim.path !== c.observedClaim.path ||
    c.claim.head !== c.observedClaim.head ||
    c.claim.attemptId !== c.observedClaim.attemptId
  )
    return freeze({
      kind: "paused" as const,
      reason: "blocker-unresolved" as const,
    });
  const decision = questionDisposition(c.question.affectedIds, chain.cards);
  const { digest: _digest, ...rest } = c;
  const result = await port.apply(
    freeze({
      ...rest,
      ...decision,
      blocker,
      state: structuredClone(state),
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  if (
    result.kind === "recorded" &&
    decision.disposition === "owner-replan-required"
  )
    return freeze({
      kind: "paused" as const,
      reason: decision.disposition,
      questionId: c.question.id,
      generation: c.question.generation,
      eventId: c.eventId,
    });
  return result.kind === "recorded"
    ? freeze({
        kind: "recovered" as const,
        planRef: c.planRef,
        claimId: c.claim.id,
        generation: c.claim.generation,
        questionId: c.question.id,
        eventId: c.eventId,
      })
    : freeze({ kind: "paused" as const, reason: "state-conflict" as const });
}
