import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import { replan, type PlanState } from "../plans/lifecycle.js";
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
  workerEffect,
} from "./authorization.js";

const id = z.string().refine((value) => value.trim().length > 0);
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  eventId: id,
  observedHead: z.string().regex(/^[a-f0-9]{40}$/),
  links: z.array(deliveryLink),
  workerEffects: z.array(workerEffect),
  question: z.strictObject({
    id,
    generation: z.number().int().positive().safe(),
    affectedCards: z.array(id).min(1),
    text: id,
    askedAt: z.iso.datetime(),
    answer: z.null(),
  }),
  generation: z.number().int().positive().safe(),
  answer: id,
  answerKind: z.enum(["clarification", "requirement-change"]),
  at: z.iso.datetime(),
});
const decision = z.strictObject({
  runId: id,
  planRef: id,
  operator: id,
  eventId: id,
  question: command.shape.question.extend({
    answer: z.strictObject({
      text: id,
      kind: command.shape.answerKind,
      at: z.iso.datetime(),
    }),
  }),
});
const currentJvmQuestion = z.strictObject({
  runId: id,
  planRef: id,
  version: command.shape.expectedVersion,
  question: command.shape.question,
  workerEffects: command.shape.workerEffects,
});
const parseCurrentJvmQuestion = currentJvmQuestion.safeParse;
type Question = z.infer<typeof command>["question"];
export type ExecutionAnswerIntent = DeepReadonly<{
  previousState: PlanState;
  state: PlanState;
  previousQuestion: Question;
  question: Omit<Question, "answer"> & {
    answer: {
      text: string;
      kind: "clarification" | "requirement-change";
      at: string;
    };
  };
  expectedVersion: number;
  authority: { actor: string; proofId: string };
  planRef: string;
  observedHead: string;
  links: z.infer<typeof deliveryLink>[];
  workerEffects: z.infer<typeof workerEffect>[];
  event: {
    id: string;
    kind: "execution-question-answered";
    runId: string;
    questionId: string;
    generation: number;
  };
}>;
/** Compare stored plan and question and authenticate owner within one transaction;
 * verify the exact reviewed commit chain, worker process outcomes and current Git head, then persist the answer,
 * invalidated plan when applicable, and their event together. For JVM, recheck
 * the same verified approval, run version, clean task checkout and historical
 * proofs. Release only this current generation on clarification and require
 * all old plan effects to be settled before recording its invalidation. */
export interface ExecutionAnswerPort
  extends IntegrationLookup, PlanApprovalLookup, JvmTaskHeadLookup {
  /** Authenticate the owner and load the immutable decision and its original event.
   * Return null only for an unanswered generation. CAS that absence on apply. */
  recordedAnswer(
    runId: string,
    planRef: string,
    id: string,
    generation: number,
    authority: Readonly<{ actor: string; proofId: string }>,
  ): unknown;
  /** Independently read the current open generation and verified worker effects
   * from one run version. Return null if no generation is open. */
  currentJvmExecutionQuestion?(
    runId: string,
    planRef: string,
    id: string,
  ): unknown;
  apply(
    intent: ExecutionAnswerIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function answerAndReplan(raw: unknown, port: ExecutionAnswerPort) {
  const input = validateAnswerInput(raw);
  if (input.kind === "rejected") return input;
  const { c } = input;
  // A prior requirement change may already have invalidated this plan.
  const prior = validateRecordedAnswer(c, input.state, port);
  if (prior) return prior;
  const open = validateOpenQuestion(c, port);
  if (open.kind === "rejected") return open;
  const { state, chain, question, workerEffects } = open;

  if (
    c.answerKind === "clarification" &&
    question.affectedCards.some((id) => chain.cards.includes(id))
  )
    return freeze({
      kind: "paused" as const,
      reason: "owner-replan-required" as const,
    });
  let next = state;
  if (c.answerKind === "requirement-change") {
    const result = replan({
      state,
      digest: c.digest,
      planRef: c.planRef,
      operator: c.operator,
      reason: c.answer,
      at: c.at,
    });
    if (result.kind !== "replanned") return invalidState();
    next = { ...result.state, head: chain.head };
  }
  const result = await port.apply(
    freeze({
      previousState: structuredClone(state),
      state: structuredClone(next),
      previousQuestion: question,
      question: {
        ...question,
        answer: { text: c.answer, kind: c.answerKind, at: c.at },
      },
      expectedVersion: c.expectedVersion,
      authority: c.authority,
      planRef: c.planRef,
      observedHead: c.observedHead,
      links: c.links,
      workerEffects,
      event: {
        id: c.eventId,
        kind: "execution-question-answered",
        runId: state.runId,
        questionId: c.question.id,
        generation: c.generation,
      },
    }),
  );
  return result.kind === "recorded"
    ? freeze({
        kind: "answered" as const,
        planRef: c.planRef,
        questionId: c.question.id,
        generation: c.generation,
        eventId: c.eventId,
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}

type Input = z.infer<typeof command>;

function validateAnswerInput(raw: unknown) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  // Replay uses the original owner and reference even after the plan was
  // invalidated. Only a new answer requires current plan authorization.
  const state = c.state as PlanState;
  if (!state || typeof state !== "object" || !Array.isArray(state.history))
    return invalidState();
  if (
    c.authority.actor !== c.operator ||
    state.owner !== c.operator ||
    c.generation !== c.question.generation ||
    !state.history.some((plan) => plan?.ref === c.planRef)
  )
    return invalidState();
  return { kind: "valid" as const, c, state };
}

function validateRecordedAnswer(
  c: Input,
  state: PlanState,
  port: ExecutionAnswerPort,
) {
  const prior = decision
    .nullable()
    .safeParse(
      port.recordedAnswer?.(
        state.runId,
        c.planRef,
        c.question.id,
        c.generation,
        c.authority,
      ),
    );
  if (!prior.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-decision" as const,
    });
  if (prior.data) {
    const recorded = prior.data;
    const { answer, ...question } = recorded.question;
    if (
      recorded.runId !== state.runId ||
      recorded.planRef !== c.planRef ||
      recorded.operator !== c.operator ||
      answer.text !== c.answer ||
      answer.kind !== c.answerKind ||
      JSON.stringify({ ...question, answer: null }) !==
        JSON.stringify(c.question)
    )
      return freeze({
        kind: "rejected" as const,
        reason: "conflicting-decision" as const,
      });
    return freeze({
      kind: "answered" as const,
      planRef: c.planRef,
      questionId: c.question.id,
      generation: c.generation,
      eventId: recorded.eventId,
    });
  }
  return null;
}

function validateOpenQuestion(c: Input, port: ExecutionAnswerPort) {
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, port);
  if (!plan) return invalidState();
  const { state, active } = plan;
  const isJvm = active.profile.version === 2;
  const stored = isJvm ? readCurrentJvmQuestion(c, state.runId, port) : c;
  if (!stored) return invalidState();
  const { question, workerEffects } = stored;
  if (
    Date.parse(c.at) < Date.parse(question.askedAt) ||
    Date.parse(question.askedAt) < Date.parse(active.approval.at) ||
    new Set(question.affectedCards).size !== question.affectedCards.length ||
    question.affectedCards.some(
      (id) => !active.plan.cards.some((card: { id: string }) => card.id === id),
    )
  )
    return invalidState();
  if (
    workerEffects.some(
      (effect) => effect.status !== "blocked-and-verified-stopped",
    ) ||
    new Set(workerEffects.map((effect) => effect.cardId)).size !==
      workerEffects.length ||
    workerEffects.some(
      (effect) =>
        !active.plan.cards.some(
          (card: { id: string }) => card.id === effect.cardId,
        ),
    )
  )
    return invalidState();
  const chain = validateDeliveryChain(
    active,
    state.runId,
    c.planRef,
    c.links,
    port,
  );
  if (
    !chain ||
    chain.head !== c.observedHead ||
    (isJvm && !matchesJvmTaskHead(port, state.runId, c, active.profile.target))
  )
    return invalidState();
  return { kind: "valid" as const, state, chain, question, workerEffects };
}

function readCurrentJvmQuestion(
  c: Input,
  runId: string,
  port: ExecutionAnswerPort,
) {
  const stored = parseCurrentJvmQuestion(
    port.currentJvmExecutionQuestion?.(runId, c.planRef, c.question.id),
  );
  if (!stored.success) return null;
  const current = stored.data;
  if (
    current.version !== c.expectedVersion ||
    current.runId !== runId ||
    current.planRef !== c.planRef ||
    JSON.stringify(current.question) !== JSON.stringify(c.question) ||
    JSON.stringify(current.workerEffects) !== JSON.stringify(c.workerEffects)
  )
    return null;
  return current;
}

function invalidState() {
  return freeze({
    kind: "rejected" as const,
    reason: "invalid-state" as const,
  });
}
