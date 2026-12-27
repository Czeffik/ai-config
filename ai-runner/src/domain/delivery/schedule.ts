import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import {
  selectWork,
  selectCard,
  workerEffect,
  workersAdmissible,
} from "./selection.js";

const id = z.string().refine((value) => value.trim().length > 0);

export { workerEffect };
const schedule = z.strictObject({
  phase: z.enum(["implementing", "fixing", "checked", "reviewed"]),
  corrections: z.array(id),
  blockedCards: z.array(id),
  workerEffects: z.array(workerEffect),
  checkedCardId: id.nullable(),
});
export type Schedule = z.infer<typeof schedule>;
export interface ScheduleLookup {
  /** Independently load the current phase, pending corrections, questions and claims. */
  schedule?(runId: string, planRef: string): unknown;
  activeEffects?(runId: string): unknown;
}

type PlanCard = {
  id: string;
  dependsOn: readonly string[];
  definesContract?: boolean | undefined;
  editConflicts?: readonly string[] | undefined;
};
type Request = {
  phase: Schedule["phase"];
  planRef: string;
  workerEffects: Schedule["workerEffects"];
};
const parseSchedule = schedule.safeParse;

const parseWorkerEffects = z.array(workerEffect).safeParse;

export function readSchedule(
  port: ScheduleLookup,
  runId: string,
  request: Request,
  cards: readonly PlanCard[],
  recorded: readonly string[],
) {
  const parsed = parseSchedule(port.schedule?.(runId, request.planRef));
  const observed = parseWorkerEffects(port.activeEffects?.(runId));
  if (!parsed.success || !observed.success) return null;
  const s = parsed.data;
  const active = s.workerEffects.map((effect) => effect.cardId);
  if (
    s.phase !== request.phase ||
    JSON.stringify(s.workerEffects) !== JSON.stringify(observed.data) ||
    JSON.stringify(s.workerEffects) !== JSON.stringify(request.workerEffects) ||
    !workersAdmissible(
      cards.map((card) => ({
        id: card.id,
        blocked: s.blockedCards.includes(card.id),
        active: active.includes(card.id),
        recorded: recorded.includes(card.id),
      })),
      s.workerEffects,
    ) ||
    // Questioned receipts stay recorded and block their dependents pending replan.
    [...active, ...s.corrections].some((id) => recorded.includes(id)) ||
    [active, s.blockedCards, s.corrections].some(
      (ids) =>
        new Set(ids).size !== ids.length ||
        ids.some((id) => !cards.some((card) => card.id === id)),
    ) ||
    ((s.phase === "implementing" || s.phase === "fixing") &&
      s.checkedCardId !== null)
  )
    return null;
  return s;
}

function schedulingCards(
  schedule: DeepReadonly<Schedule>,
  cards: readonly PlanCard[],
  recorded: readonly string[],
  excluded: readonly string[] = [],
) {
  return cards.map((card) => ({
    id: card.id,
    dependsOn: [...card.dependsOn],
    definesContract: card.definesContract ?? false,
    editConflicts: [...(card.editConflicts ?? [])],
    active: schedule.workerEffects.some((effect) => effect.cardId === card.id),
    blocked:
      schedule.blockedCards.includes(card.id) || excluded.includes(card.id),
    recorded: recorded.includes(card.id),
  }));
}

/** Both launch commands and preview use the same selected card and operation. */
export function selectScheduledWork(
  schedule: DeepReadonly<Schedule>,
  cards: readonly PlanCard[],
  recorded: readonly string[],
  excluded: readonly string[] = [],
) {
  const selection = selectWork({
    phase: schedule.phase,
    corrections: [...schedule.corrections],
    workerEffects: [...schedule.workerEffects],
    cards: schedulingCards(schedule, cards, recorded, excluded),
  });
  if (selection.kind !== "claim") return freeze({ selection, operation: null });
  const operation = schedule.corrections.includes(selection.cardId)
    ? ("fix" as const)
    : ("assign" as const);
  return freeze({ selection, operation });
}

export function selectedWork(
  schedule: Schedule,
  cards: readonly PlanCard[],
  recorded: readonly string[],
  cardId: string,
  correction: boolean,
  excluded: readonly string[] = [],
) {
  const { selection, operation } = selectScheduledWork(
    schedule,
    cards,
    recorded,
    excluded,
  );
  return (
    operation === (correction ? "fix" : "assign") && selection.cardId === cardId
  );
}

/** The checked subject is pinned even when another card has become eligible. */
export function checkedSubject(
  schedule: Schedule,
  cards: readonly PlanCard[],
  recorded: readonly string[],
  cardId: string | null,
) {
  if (schedule.checkedCardId !== cardId) return false;
  const selection = selectCard({
    workerEffects: schedule.workerEffects,
    cards: schedulingCards(schedule, cards, recorded).map((card) => ({
      ...card,
      definesContract: card.id === cardId,
    })),
  });
  return cardId === null
    ? selection.kind === "complete" && !schedule.corrections.length
    : selection.kind === "selected" && selection.cardId === cardId;
}
