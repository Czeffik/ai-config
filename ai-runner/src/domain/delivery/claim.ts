import {
  readWorker,
  type WorkerLookup,
  type WorkerReservation,
} from "./worker.js";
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
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  observedHead: gitObject,
  links: z.array(deliveryLink),
  cardId: id,
  attemptId: id,
  claimId: id,
  generation: z.number().int().positive().safe(),
  observedGeneration: z.number().int().positive().safe(),
  path: z.string().startsWith("/"),
  observedPath: z.string().startsWith("/"),
  phase: z.literal("pending"),
  uncertain: z.boolean(),
});
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type Input = z.infer<typeof command>;
export type ClaimIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: State;
    reservation: WorkerReservation;
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS full plan and chain, authenticate owner, compare durable reserved attempt,
 * claim generation, phase, observed worktree identity, path and HEAD. Reject stale
 * registrations without effects and record the registration before worker launch. */
export interface ClaimPort extends WorkerLookup, IntegrationLookup {
  apply(
    intent: ClaimIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function registerClaim(raw: unknown, port: ClaimPort) {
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
    c.uncertain ||
    c.generation !== c.observedGeneration ||
    c.path !== c.observedPath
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
  const card = active.plan.cards.find(
    (item: { id: string }) => item.id === c.cardId,
  );
  if (
    !chain ||
    !card ||
    chain.head !== c.observedHead ||
    chain.cards.includes(c.cardId) ||
    card.dependsOn.some((dep: string) => !chain.cards.includes(dep))
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const reservation = readWorker(port, {
    runId: state.runId,
    planRef: c.planRef,
    cardId: c.cardId,
    attemptId: c.attemptId,
    head: chain.head,
    status: "pending",
  });
  if (
    !reservation ||
    reservation.generation !== c.generation ||
    reservation.claimId !== c.claimId ||
    reservation.path !== c.path
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-reservation" as const,
    });
  const { digest: _digest, ...rest } = c;
  const result = await port.apply(
    freeze({
      ...rest,
      reservation,
      state: structuredClone(state),
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  return result.kind === "recorded"
    ? freeze({
        kind: "registered" as const,
        planRef: c.planRef,
        claimId: c.claimId,
        generation: c.generation,
        attemptId: c.attemptId,
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}
