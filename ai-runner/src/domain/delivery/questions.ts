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
/** An answer must be composed with the approved plan and actual replan decision. */
export { answerAndReplan as answerExecutionQuestion } from "./answers.js";
export type { ExecutionAnswerPort as AnswerPort } from "./answers.js";
const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const ask = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  observedHead: gitObject,
  links: z.array(deliveryLink),
  attemptId: id,
  claimId: id,
  claimGeneration: z.number().int().positive().safe(),
  questionId: id,
  generation: z.number().int().positive().safe(),
  priorGeneration: z.number().int().nonnegative().safe(),
  affectedIds: z.array(id).min(1),
  questionText: id,
  consequence: id,
  recommendation: id,
  existingOpen: z.boolean(),
  eventId: id,
  at: z.iso.datetime(),
});
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type Input = z.infer<typeof ask>;
export type AskIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> &
    ReturnType<typeof questionDisposition> & {
      state: State;
      blocker: Blocker;
      reportedAffectedIds: string[];
      claim: {
        id: string;
        generation: number;
        runId: string;
        planRef: string;
        cardId: string;
        attemptId: string;
        head: string;
      };
      planReviewId: string;
      approvalProofId: string;
    }
>;
/** CAS the full plan, chain, assignment, generation and existing blocks; verify the
 * trusted role output and owner authority, then store question and event atomically.
 * Notify only after the transaction succeeds. */
export interface AskPort extends IntegrationLookup, BlockerLookup {
  claim?(id: string): unknown;
  apply(
    intent: AskIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function askExecutionQuestion(raw: unknown, port: AskPort) {
  const parsed = ask.safeParse(raw);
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
    c.existingOpen ||
    c.generation !== c.priorGeneration + 1 ||
    Date.parse(c.at) < Date.parse(active.approval.at) ||
    new Set(c.affectedIds).size !== c.affectedIds.length ||
    c.affectedIds.some(
      (id) => !active.plan.cards.some((card: { id: string }) => card.id === id),
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const claimed = z
    .strictObject({
      id,
      generation: z.number().int().positive().safe(),
      runId: id,
      planRef: id,
      cardId: id,
      attemptId: id,
      head: gitObject,
    })
    .safeParse(port.claim?.(c.claimId));
  if (
    !claimed.success ||
    claimed.data.id !== c.claimId ||
    claimed.data.generation !== c.claimGeneration ||
    claimed.data.runId !== state.runId ||
    claimed.data.planRef !== c.planRef ||
    !active.plan.cards.some(
      (card: { id: string }) => card.id === claimed.data.cardId,
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-claim" as const,
    });
  const affectedIds = [...new Set([claimed.data.cardId, ...c.affectedIds])];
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
      claimed.data.head,
      chain.attempts,
      c.attemptId,
      claimed.data,
      {
        id: c.questionId,
        generation: c.generation,
        text: c.questionText,
        consequence: c.consequence,
        recommendation: c.recommendation,
        affectedIds,
      },
    );
  if (
    !chain ||
    chain.head !== c.observedHead ||
    !blocker ||
    JSON.stringify(blocker.result.affectedIds) !== JSON.stringify(c.affectedIds)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  if (
    !independentExtension(
      active,
      claimed.data.cardId,
      c.links,
      claimed.data.head,
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "stale-claim" as const,
    });
  const decision = questionDisposition(affectedIds, chain.cards);
  const { digest: _digest, ...rest } = c;
  const result = await port.apply(
    freeze({
      ...rest,
      ...decision,
      blocker,
      affectedIds,
      reportedAffectedIds: c.affectedIds,
      claim: claimed.data,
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
      questionId: c.questionId,
      generation: c.generation,
      eventId: c.eventId,
    });
  return result.kind === "recorded"
    ? freeze({
        kind: "asked" as const,
        planRef: c.planRef,
        questionId: c.questionId,
        generation: c.generation,
        eventId: c.eventId,
        affectedIds,
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}
