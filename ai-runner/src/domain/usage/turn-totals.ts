import { freeze } from "../contract-values.js";
import type { estimateLocalUsage } from "./api-equivalent.js";
import { addAmounts } from "./decimal.js";

export const tokenFields = Object.freeze([
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
] as const);
export type TurnUsage = Readonly<
  Partial<Record<(typeof tokenFields)[number], number | null>>
>;

export function tokenTotals(
  started: readonly Readonly<{ usage?: TurnUsage | null }>[],
) {
  const known = Object.fromEntries(
    tokenFields.map((field) => {
      const values = started.flatMap(({ usage }) =>
        usage?.[field] == null ? [] : [usage[field]],
      );
      const sum = values.reduce((total, value) => total + value, 0);
      return [
        field,
        values.length && Number.isSafeInteger(sum) ? sum : null,
      ] as const;
    }),
  ) as Record<(typeof tokenFields)[number], number | null>;
  const total = Object.fromEntries(
    tokenFields.map((field) => [
      field,
      started.every(({ usage }) => usage?.[field] != null)
        ? known[field]
        : null,
    ]),
  ) as typeof known;
  return freeze({ known, total });
}

export function turnTotals(
  calls: readonly Readonly<{
    usage: TurnUsage | null;
    apiEquivalent: ReturnType<typeof estimateLocalUsage> | null;
    status?: "reserved" | "not-started" | "failed" | "completed";
  }>[],
) {
  const started = calls.filter(
    ({ status }) => status !== "not-started" && status !== "reserved",
  );
  const { known, total } = tokenTotals(started);
  const amounts = started.flatMap(({ apiEquivalent: price }) =>
    price?.kind === "estimated" ? [price.amountUsd] : [],
  );
  const knownUsd = amounts.length ? addAmounts(amounts) : null;
  return freeze({
    ...total,
    known,
    knownUsd,
    totalUsd: amounts.length === started.length ? knownUsd : null,
  });
}
