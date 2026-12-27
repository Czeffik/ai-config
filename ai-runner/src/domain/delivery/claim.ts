import {
  readWorker,
  type WorkerLookup,
  type WorkerReservation,
} from "./worker.js";
import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import type { PlanState } from "../plans/lifecycle.js";
import {
  approvedPlanSnapshot,
  planSnapshot,
  type PlanApprovalLookup,
} from "./approval.js";
import {
  deliveryLink,
  matchesJvmTaskHead,
  validateDeliveryChain,
  type IntegrationLookup,
  type JvmTaskHeadLookup,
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
type Input = z.infer<typeof command>;
export type ClaimIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: PlanState;
    reservation: WorkerReservation;
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS full plan and chain, authenticate owner, compare durable reserved attempt,
 * claim generation, phase, observed worktree identity, path and HEAD. Reject stale
 * registrations without effects and record the registration before worker launch.
 * For JVM, revalidate the verified approval, clean task HEAD, historical Git proofs
 * and current reservation and worker checkout in the same guarded write. */
export interface ClaimPort
  extends
    WorkerLookup,
    IntegrationLookup,
    PlanApprovalLookup,
    JvmTaskHeadLookup {
  /** Independently read the card's current pending or registered slot and
   * checkout custody at the reported version. Each consumer requires the
   * status appropriate to its decision. */
  currentJvmWorkerReservation?(
    runId: string,
    planRef: string,
    cardId: string,
  ): Readonly<{ version: number; reservation: unknown }> | null;
  apply(
    intent: ClaimIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function registerClaim(raw: unknown, port: ClaimPort) {
  const input = validateClaimInput(raw, port);
  if (input.kind === "rejected") return input;
  const { c, state, active } = input;
  const jvm = active.profile.version === 2;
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
    (jvm &&
      (chain.attempts.includes(c.attemptId) ||
        !matchesJvmTaskHead(port, state.runId, c, active.profile.target))) ||
    card.dependsOn.some((dep: string) => !chain.cards.includes(dep))
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const workerLookup = jvm ? currentJvmWorker(port, state.runId, c) : port;
  const reservation = readWorker(workerLookup, {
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

function currentJvmWorker(
  port: ClaimPort,
  runId: string,
  c: Input,
): WorkerLookup {
  const current = port.currentJvmWorkerReservation?.(
    runId,
    c.planRef,
    c.cardId,
  );
  return {
    workerReservation: () =>
      current?.version === c.expectedVersion ? current.reservation : null,
  };
}

function validateClaimInput(raw: unknown, port: PlanApprovalLookup) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, port);
  if (
    !plan ||
    c.uncertain ||
    c.generation !== c.observedGeneration ||
    c.path !== c.observedPath
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, c, ...plan };
}
