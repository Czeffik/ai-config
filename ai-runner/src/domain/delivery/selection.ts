import { z } from "zod";
import { freeze } from "../contracts.js";
import { validateGraph } from "../plans/decisions.js";

const id = z.string().refine((value) => value.trim().length > 0);
export const workerEffect = z.strictObject({
  cardId: id,
  status: z.enum([
    "reserved",
    "running",
    "blocked-and-verified-stopped",
    "uncertain",
  ]),
});
export function workersAdmissible(
  cards: readonly {
    id: string;
    blocked: boolean;
    active?: boolean | undefined;
    recorded: boolean;
  }[],
  effects: readonly z.infer<typeof workerEffect>[],
) {
  return (
    effects.length === cards.filter((card) => card.active).length &&
    new Set(effects.map((effect) => effect.cardId)).size === effects.length &&
    effects.every(
      (effect) =>
        effect.status === "blocked-and-verified-stopped" &&
        cards.some(
          (card) =>
            card.id === effect.cardId &&
            card.active &&
            card.blocked &&
            !card.recorded,
        ),
    )
  );
}
export const card = z.strictObject({
  id,
  dependsOn: z.array(id),
  blocked: z.boolean(),
  recorded: z.boolean(),
  definesContract: z.boolean(),
  active: z.boolean().optional(),
  editConflicts: z.array(id).optional(),
});

type EditScope = { id: string; editConflicts?: readonly string[] | undefined };
export function conflicts(first: EditScope, second: EditScope) {
  return (
    first.editConflicts?.includes(second.id) ||
    second.editConflicts?.includes(first.id) ||
    false
  );
}

/** Select from already verified receipt facts; selection does not authorize a launch. */
export function selectCard(raw: unknown) {
  const input = validateCardSelectionInput(raw);
  if (input.kind === "rejected") return input;
  const { cards } = input;
  const excluded = new Set(
    cards.filter((item) => item.blocked).map((item) => item.id),
  );
  for (let changed = true; changed;) {
    changed = false;
    for (const item of cards)
      if (
        !excluded.has(item.id) &&
        item.dependsOn.some((dep) => excluded.has(dep))
      ) {
        excluded.add(item.id);
        changed = true;
      }
  }
  const eligible = cards.filter(
    (item) =>
      !excluded.has(item.id) &&
      !item.recorded &&
      !item.active &&
      !cards.some((other) => other.active && conflicts(item, other)) &&
      item.dependsOn.every((dep) =>
        cards.some(
          (other) => other.id === dep && other.recorded && !other.blocked,
        ),
      ),
  );
  if (cards.every((item) => item.recorded && !item.active && !item.blocked))
    return freeze({ kind: "complete" as const });
  const selected = eligible.find((item) => item.definesContract) ?? eligible[0];
  return selected
    ? freeze({ kind: "selected" as const, cardId: selected.id })
    : freeze({ kind: "waiting" as const });
}

export function selectWork(c: {
  cards: z.infer<typeof card>[];
  phase: string;
  corrections?: string[] | undefined;
  workerEffects: z.infer<typeof workerEffect>[];
}) {
  const corrections = c.corrections ?? [];
  if (!validCorrectionTargets(c.cards, corrections))
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  if (corrections.length && c.phase !== "fixing")
    return freeze({
      kind: "wait" as const,
      reason: "correction-required" as const,
    });
  if (c.phase === "fixing" && !corrections.length)
    return freeze({
      kind: "wait" as const,
      reason: "correction-target" as const,
    });
  if (
    corrections.some((id) =>
      c.cards.some((card) => card.id === id && card.recorded),
    )
  )
    return freeze({
      kind: "paused" as const,
      reason: "recorded-correction" as const,
    });
  for (const target of corrections) {
    const cards = c.cards.map((item) => ({
      ...item,
      definesContract: item.id === target,
      blocked:
        item.blocked || (item.id !== target && corrections.includes(item.id)),
    }));
    const result = selectCard({ cards, workerEffects: c.workerEffects });
    if (result.kind === "selected" && result.cardId === target)
      return freeze({ kind: "claim" as const, cardId: target });
  }
  const cards = c.cards.map((item) => ({
    ...item,
    blocked: item.blocked || corrections.includes(item.id),
  }));
  const selection = selectCard({ cards, workerEffects: c.workerEffects });
  if (selection.kind === "complete") return freeze({ kind: "verify" as const });
  return selection.kind === "selected"
    ? freeze({ kind: "claim" as const, cardId: selection.cardId })
    : selection;
}

function validateCardSelectionInput(raw: unknown) {
  const parsed = z
    .strictObject({
      cards: z.array(card),
      workerEffects: z.array(workerEffect).default([]),
    })
    .safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const cards = parsed.data.cards;
  if (
    !workersAdmissible(cards, parsed.data.workerEffects) ||
    validateGraph({
      cards: cards.map(({ id, dependsOn }) => ({ id, dependsOn })),
    }).kind !== "valid" ||
    new Set(cards.map((item) => item.id)).size !== cards.length ||
    cards.some(
      (item) =>
        (item.active && item.recorded) ||
        (item.editConflicts ?? []).some(
          (other) =>
            other === item.id || !cards.some((entry) => entry.id === other),
        ),
    ) ||
    cards.some((item) =>
      item.dependsOn.some(
        (dep) => dep === item.id || !cards.some((other) => other.id === dep),
      ),
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, cards };
}

function validCorrectionTargets(
  cards: readonly z.infer<typeof card>[],
  corrections: readonly string[],
) {
  return (
    new Set(corrections).size === corrections.length &&
    corrections.every((id) => cards.some((item) => item.id === id))
  );
}
