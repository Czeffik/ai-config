import { independentExtension } from "./links.js";
import {
  questionDisposition,
  readBlocker,
  type Blocker,
  type BlockerLookup,
} from "./blocker.js";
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
  type IntegrationLookup,
  type JvmTaskHeadLookup,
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
type Input = z.infer<typeof ask>;
export type AskIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> &
    ReturnType<typeof questionDisposition> & {
      state: PlanState;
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
 * For JVM, revalidate the task checkout and historical proofs against the same
 * version and independently verified approval. Notify only after recording. */
export interface AskPort
  extends
    IntegrationLookup,
    BlockerLookup,
    PlanApprovalLookup,
    JvmTaskHeadLookup {
  claim?(id: string): unknown;
  apply(
    intent: AskIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function askExecutionQuestion(raw: unknown, port: AskPort) {
  const input = validateQuestionInput(raw, port);
  if (input.kind === "rejected") return input;
  const { c, state, active } = input;
  const claimed = validateClaim(input, port);
  if (claimed.kind === "rejected") return claimed;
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
    (active.profile.version === 2 &&
      !matchesJvmTaskHead(port, state.runId, c, active.profile.target)) ||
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

function validateQuestionInput(raw: unknown, port: PlanApprovalLookup) {
  const parsed = ask.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, port);
  if (
    !plan ||
    c.existingOpen ||
    c.generation !== c.priorGeneration + 1 ||
    Date.parse(c.at) < Date.parse(plan.active.approval.at) ||
    new Set(c.affectedIds).size !== c.affectedIds.length ||
    c.affectedIds.some(
      (id) => !plan.active.plan.cards.some((card) => card.id === id),
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, c, ...plan };
}

type ValidatedQuestion = Extract<
  ReturnType<typeof validateQuestionInput>,
  { kind: "valid" }
>;

function validateClaim({ c, state, active }: ValidatedQuestion, port: AskPort) {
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
  return { kind: "valid" as const, data: claimed.data };
}
