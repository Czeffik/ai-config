import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import {
  evaluatePlanAuthorization,
  replan,
  type PlanState,
} from "../plans/lifecycle.js";
import {
  deliveryLink,
  type IntegrationLookup,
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
 * invalidated plan when applicable, and their event together. */
export interface ExecutionAnswerPort extends IntegrationLookup {
  /** Authenticate the owner and load the immutable decision and its original event.
   * Return null only for an unanswered generation. CAS that absence on apply. */
  recordedAnswer(
    runId: string,
    planRef: string,
    id: string,
    generation: number,
    authority: Readonly<{ actor: string; proofId: string }>,
  ): unknown;
  apply(
    intent: ExecutionAnswerIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function answerAndReplan(raw: unknown, port: ExecutionAnswerPort) {
  const input = validateAnswerInput(raw);
  if (input.kind === "rejected") return input;
  const { c, state } = input;
  // A prior requirement change may already have invalidated this plan.
  const prior = validateRecordedAnswer(c, state, port);
  if (prior) return prior;
  const question = validateOpenQuestion(c, state, port);
  if (question.kind === "rejected") return question;
  const { chain } = question;

  if (
    c.answerKind === "clarification" &&
    c.question.affectedCards.some((id) => chain.cards.includes(id))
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
      previousQuestion: c.question,
      question: {
        ...c.question,
        answer: { text: c.answer, kind: c.answerKind, at: c.at },
      },
      expectedVersion: c.expectedVersion,
      authority: c.authority,
      planRef: c.planRef,
      observedHead: c.observedHead,
      links: c.links,
      workerEffects: c.workerEffects,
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

function validateOpenQuestion(
  c: Input,
  state: PlanState,
  port: IntegrationLookup,
) {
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
    !active.approval
  )
    return invalidState();
  if (
    Date.parse(c.at) < Date.parse(c.question.askedAt) ||
    Date.parse(c.question.askedAt) < Date.parse(active.approval.at) ||
    new Set(c.question.affectedCards).size !==
      c.question.affectedCards.length ||
    c.question.affectedCards.some(
      (id) => !active.plan.cards.some((card: { id: string }) => card.id === id),
    )
  )
    return invalidState();
  if (
    c.workerEffects.some(
      (effect) => effect.status !== "blocked-and-verified-stopped",
    ) ||
    new Set(c.workerEffects.map((effect) => effect.cardId)).size !==
      c.workerEffects.length ||
    c.workerEffects.some(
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
  if (!chain || chain.head !== c.observedHead) return invalidState();
  return { kind: "valid" as const, chain };
}

function invalidState() {
  return freeze({
    kind: "rejected" as const,
    reason: "invalid-state" as const,
  });
}
