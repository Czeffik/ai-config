import {
  RATE_SOURCE,
  RATE_TIER,
  type RateSnapshot,
  validateRateSnapshots,
} from "../../domain/usage/api-equivalent.js";

const invalidDocument = "Unrecognised OpenAI pricing document";
type RateEvidence = Pick<
  RateSnapshot,
  "priceDate" | "acquiredAt" | "evidenceDigest"
>;

function snapshot(
  evidence: RateEvidence,
  model: string,
  inputUsdPerMillion: string,
  outputUsdPerMillion: string,
  cachedInputUsdPerMillion: string,
): RateSnapshot {
  return {
    version: 1,
    ...evidence,
    model,
    source: RATE_SOURCE,
    tier: RATE_TIER,
    inputUsdPerMillion,
    outputUsdPerMillion,
    cachedInputUsdPerMillion,
  };
}

function validatedRates(snapshots: RateSnapshot[]): readonly RateSnapshot[] {
  const result = validateRateSnapshots({ snapshots });
  if (result.kind !== "validated" || result.snapshots.length === 0)
    throw new Error(invalidDocument);
  return result.snapshots;
}

// GPT-6 Standard short-context prices observed from the OpenAI pricing page at this instant.
const bundledEvidence = {
  priceDate: "2026-12-27",
  acquiredAt: "2026-12-27T15:41:04.000Z",
  evidenceDigest:
    "6afeb283f6b6c552a91a5157be8b1c81dc9090d0f189e1f7ad8988fbf4917030",
};
const bundledRows = [
  ["gpt-6.3-astra", "8.00", "40.00", "0.40"],
  ["gpt-6.2-sol", "2.00", "10.00", "0.10"],
  ["gpt-6.1-terra", "1.00", "5.00", "0.05"],
  ["gpt-6-luna", "0.10", "0.50", "0.01"],
  ["gpt-6.2-astra", "8.00", "40.00", "0.40"],
  ["gpt-6-astra", "10.00", "50.00", "1.00"],
  ["gpt-6.1-sol", "2.00", "10.00", "0.10"],
  ["gpt-6-sol", "2.00", "10.00", "0.20"],
] as const;
export const bundledRates: readonly RateSnapshot[] = validatedRates(
  bundledRows.map(([model, input, output, cached]) =>
    snapshot(bundledEvidence, model, input, output, cached),
  ),
);
