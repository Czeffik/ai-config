import type { Identity } from "../../domain/usage/accounting.js";
import {
  aggregateApiEquivalents,
  estimateApiEquivalent,
  RATE_TIER,
  utcPriceDate,
  validateRateSnapshots,
  type ApiEquivalentSegment,
  type RateSnapshot,
} from "../../domain/usage/api-equivalent.js";

type PricingRow = Readonly<
  Pick<
    ApiEquivalentSegment,
    "attemptStartedAt" | "observedModel" | "requestedModel"
  > & {
    identity: Identity;
    segment: ApiEquivalentSegment["segment"] | undefined;
  }
>;
type Alias = (kind: string, value: string) => string;

function safeRate(rate: RateSnapshot, alias: Alias) {
  return {
    version: rate.version,
    priceDate: rate.priceDate,
    model: alias("model", rate.model),
    source: rate.source,
    tier: rate.tier,
    acquiredAt: rate.acquiredAt,
    evidenceDigest: alias("evidence", rate.evidenceDigest),
    inputUsdPerMillion: rate.inputUsdPerMillion,
    cachedInputUsdPerMillion: rate.cachedInputUsdPerMillion,
    outputUsdPerMillion: rate.outputUsdPerMillion,
  };
}

const assumptions = [
  "OpenAI Standard short-context text token prices",
  "Reasoning tokens are included in output tokens",
  "Excludes cache write surcharges, long-context uplifts and tools",
] as const;

export function projectApiEquivalent(
  rows: readonly PricingRow[],
  rates: readonly RateSnapshot[],
  alias: Alias,
) {
  const validatedRates = validateRateSnapshots({ snapshots: rates });
  const ratesByModelDay = new Map(
    validatedRates.kind === "validated"
      ? validatedRates.snapshots.map(
          (rate) =>
            [JSON.stringify([rate.priceDate, rate.model]), rate] as const,
        )
      : [],
  );
  const priced: ApiEquivalentSegment[] = [];
  const segments = rows.map(
    ({ segment, attemptStartedAt, observedModel, requestedModel }) => {
      const day = utcPriceDate(attemptStartedAt);
      const model = observedModel ?? requestedModel;
      if (!segment || day === null || model === null) return null;
      const rateSnapshot = ratesByModelDay.get(JSON.stringify([day, model]));
      if (!rateSnapshot) return null;
      const evidence = {
        segment,
        attemptStartedAt,
        observedModel,
        requestedModel,
        rateSnapshot,
      };
      const estimate = estimateApiEquivalent(evidence);
      if (estimate.kind !== "estimated") return null;
      priced.push(evidence);
      return {
        amountUsd: estimate.amountUsd,
        modelBasis: estimate.modelBasis,
        rateSnapshot: safeRate(estimate.rateSnapshot, alias),
      };
    },
  );
  const totals = aggregateApiEquivalents({
    expected: rows.map(({ identity }) => identity),
    segments: priced,
  });
  const valid = totals.kind === "aggregated";
  return {
    summary: {
      basis: RATE_TIER,
      assumptions,
      knownUsd: valid ? totals.knownUsd : null,
      estimatedSegments: valid ? priced.length : 0,
    },
    complete: valid && rows.length > 0 && totals.complete,
    totalUsd: valid ? totals.totalUsd : null,
    segments: valid ? segments : [],
  };
}
