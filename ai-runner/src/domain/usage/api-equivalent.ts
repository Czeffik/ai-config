import { z } from "zod";
import { decimal, decimalScale, scaledInteger } from "./decimal.js";

export const RATE_SOURCE = "https://developers.openai.com/api/docs/pricing/";
export const RATE_TIER = "standard-short-context";

const usageCount = z.number().int().nonnegative().safe().nullable();
const usageAmount = z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/);
const modelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const priceDate = z.iso.date();
const attemptStart = z.iso.datetime({ offset: true });
const rateRecord = z
  .strictObject({
    version: z.literal(1),
    priceDate,
    model: modelName,
    source: z.literal(RATE_SOURCE),
    tier: z.literal(RATE_TIER),
    acquiredAt: z.iso.datetime(),
    evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    inputUsdPerMillion: usageAmount,
    cachedInputUsdPerMillion: usageAmount,
    outputUsdPerMillion: usageAmount,
  })
  .refine((value) => value.acquiredAt.slice(0, 10) >= value.priceDate);
const rateCommand = z.strictObject({ snapshots: z.array(rateRecord) });

export type RateSnapshot = Readonly<z.infer<typeof rateRecord>>;
const rejected = Object.freeze({ kind: "rejected" as const });
const unavailable = Object.freeze({ kind: "unavailable" as const });

function rateKey(rate: RateSnapshot): string {
  return JSON.stringify([rate.priceDate, rate.model]);
}

function conflictingRate(
  rates: ReadonlyMap<string, RateSnapshot>,
  rate: RateSnapshot,
): boolean {
  const previous = rates.get(rateKey(rate));
  return (
    previous !== undefined && JSON.stringify(previous) !== JSON.stringify(rate)
  );
}

/** Validate records together before retaining new evidence alongside existing snapshots. */
export function validateRateSnapshots(
  command: Readonly<{ snapshots: unknown }>,
): Readonly<
  typeof rejected | { kind: "validated"; snapshots: readonly RateSnapshot[] }
> {
  const parsed = rateCommand.safeParse(command);
  if (!parsed.success) return rejected;
  const rates = new Map<string, RateSnapshot>();
  for (const rate of parsed.data.snapshots) {
    if (conflictingRate(rates, rate)) return rejected;
    rates.set(rateKey(rate), Object.freeze(rate));
  }
  return Object.freeze({
    kind: "validated",
    snapshots: Object.freeze([...rates.values()]),
  });
}

function validateAttemptStart(value: string): boolean {
  return attemptStart.safeParse(value).success;
}

/** Project an explicit zoned start instant onto the supported UTC price calendar. */
export function utcPriceDate(timestamp: string | null): string | null {
  if (timestamp === null || !validateAttemptStart(timestamp)) return null;
  const date = new Date(timestamp).toISOString().split("T")[0]!;
  return date.length === 10 ? date : null;
}

const localEvidence = z.strictObject({
  segment: z.object({
    input: usageCount,
    cachedInput: usageCount,
    output: usageCount,
  }),
  attemptStartedAt: attemptStart
    .transform((value) => new Date(value).toISOString())
    .nullable(),
  observedModel: z.string().min(1).nullable(),
  requestedModel: z.string().min(1).nullable(),
  rateSnapshot: rateRecord.nullable(),
});
type Estimate = Readonly<{
  kind: "estimated";
  amountUsd: string;
  modelBasis: "observed" | "requested";
  rateSnapshot: RateSnapshot;
}>;

type EstimateOutcome = typeof rejected | typeof unavailable | Estimate;

type PriceInput = Readonly<z.infer<typeof localEvidence>>;

/** Price a project turn using the rate for its model and UTC start date. */
export function estimateLocalUsage(
  call: Omit<PriceInput, "rateSnapshot">,
  rates: readonly RateSnapshot[],
): EstimateOutcome {
  const day = utcPriceDate(call.attemptStartedAt);
  const model = call.observedModel ?? call.requestedModel;
  const rateSnapshot =
    rates.find((row) => row.priceDate === day && row.model === model) ?? null;
  const parsed = validateLocalEvidence({ ...call, rateSnapshot });
  return parsed.success ? calculateEstimate(parsed.data) : rejected;
}

function validateLocalEvidence(input: PriceInput) {
  return localEvidence.safeParse(input);
}

function calculateEstimate(segment: PriceInput): EstimateOutcome {
  const { input, cachedInput, output } = segment.segment;
  const { attemptStartedAt, observedModel, requestedModel, rateSnapshot } =
    segment;
  const day = utcPriceDate(attemptStartedAt);
  const model = observedModel ?? requestedModel;
  if (
    (input !== null && cachedInput !== null && cachedInput > input) ||
    (rateSnapshot !== null &&
      ((day !== null && rateSnapshot.priceDate !== day) ||
        (model !== null && rateSnapshot.model !== model)))
  )
    return rejected;
  if (
    day === null ||
    model === null ||
    input === null ||
    cachedInput === null ||
    output === null ||
    rateSnapshot === null
  )
    return unavailable;

  const { inputUsdPerMillion, cachedInputUsdPerMillion, outputUsdPerMillion } =
    rateSnapshot;
  const scale = Math.max(
    decimalScale(inputUsdPerMillion),
    decimalScale(cachedInputUsdPerMillion),
    decimalScale(outputUsdPerMillion),
  );
  const amount =
    BigInt(input - cachedInput) * scaledInteger(inputUsdPerMillion, scale) +
    BigInt(cachedInput) * scaledInteger(cachedInputUsdPerMillion, scale) +
    BigInt(output) * scaledInteger(outputUsdPerMillion, scale);
  return Object.freeze({
    kind: "estimated",
    amountUsd: decimal(amount, scale + 6),
    modelBasis: observedModel === null ? "requested" : "observed",
    rateSnapshot: Object.freeze(rateSnapshot),
  });
}
