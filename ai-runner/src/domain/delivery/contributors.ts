import { z } from "zod";
const id = z.string().refine((value) => value.trim().length > 0);
export const contributor = z.strictObject({
  runId: id,
  planRef: id,
  cardId: id,
  attemptId: id,
  actor: id,
  role: z.enum(["implementer", "correction"]),
});
export type Contributor = z.infer<typeof contributor>;
export interface ContributorLookup {
  contributors?(runId: string, planRef: string): unknown;
}
/** An independent complete inventory is required for every reviewed scope. */
export function readContributors(
  port: ContributorLookup,
  runId: string,
  planRef: string,
  cardIds: readonly string[],
): Contributor[] | null {
  return validateContributors(
    port.contributors?.(runId, planRef),
    runId,
    planRef,
    cardIds,
  );
}

export function validateContributors(
  raw: unknown,
  runId: string,
  planRef: string,
  cardIds: readonly string[],
) {
  const parsed = z.array(contributor).min(1).safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.some(
      (entry) =>
        entry.runId !== runId ||
        entry.planRef !== planRef ||
        !cardIds.includes(entry.cardId),
    ) ||
    new Set(parsed.data.map((entry) => entry.attemptId)).size !==
      parsed.data.length
  )
    return null;
  if (
    parsed.data.some(
      ({ cardId }) =>
        !parsed.data.some(
          (entry) => entry.cardId === cardId && entry.role === "implementer",
        ),
    )
  )
    return null;
  return parsed.data;
}

/** A current inventory cannot erase contributors recorded by earlier integrations. */
export function includesAuthors(
  inventory: readonly Contributor[],
  history: readonly Contributor[],
) {
  return history.every((author) =>
    inventory.some(
      (entry) =>
        entry.attemptId === author.attemptId &&
        entry.cardId === author.cardId &&
        entry.actor === author.actor &&
        entry.role === author.role,
    ),
  );
}
