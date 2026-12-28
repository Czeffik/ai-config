import { z } from "zod";
import { identityKey, type Identity } from "./accounting.js";
import { addAmounts, decimal, decimalScale, scaledInteger } from "./decimal.js";
import { usageAmount, usageCount, usageIdentity } from "./validation.js";

export const RATE_SOURCE = "https://developers.openai.com/api/docs/pricing/";
export const RATE_TIER = "standard-short-context";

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
    inputUsdPerMillion: usageAmount.unwrap(),
    cachedInputUsdPerMillion: usageAmount.unwrap(),
    outputUsdPerMillion: usageAmount.unwrap(),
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

const segmentEvidence = z.strictObject({
  // Reconciliation supplies other evidence such as charge and reasoning. Pricing uses these fields.
  segment: z.object({
    identity: usageIdentity,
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
const aggregateCommand = z.strictObject({
  expected: z.array(usageIdentity),
  segments: z.array(segmentEvidence),
});

export type ApiEquivalentSegment = Readonly<{
  segment: Readonly<z.infer<typeof segmentEvidence.shape.segment>>;
  attemptStartedAt: string | null;
  observedModel: string | null;
  requestedModel: string | null;
  rateSnapshot: RateSnapshot | null;
}>;

type Estimate = Readonly<{
  kind: "estimated";
  amountUsd: string;
  modelBasis: "observed" | "requested";
  rateSnapshot: RateSnapshot;
}>;

type EstimateOutcome = typeof rejected | typeof unavailable | Estimate;

function validateEstimateInput(command: ApiEquivalentSegment) {
  const parsed = segmentEvidence.safeParse(command);
  return parsed.success ? parsed.data : null;
}

const localEvidence = segmentEvidence.extend({
  segment: segmentEvidence.shape.segment.omit({ identity: true }),
});
type PriceInput = Readonly<z.infer<typeof localEvidence>>;

/** Local turns have no production identity. Use the same dated rates and decimal arithmetic. */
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

/** Estimate a reconciled segment against its explicit rate binding. */
export function estimateApiEquivalent(
  command: ApiEquivalentSegment,
): EstimateOutcome {
  const segment = validateEstimateInput(command);
  return segment === null ? rejected : calculateEstimate(segment);
}

type AggregateInput = Readonly<{
  expected: readonly Identity[];
  segments: readonly ApiEquivalentSegment[];
}>;

function validateAggregateInput(command: AggregateInput) {
  const parsed = aggregateCommand.safeParse(command);
  if (!parsed.success) return null;
  const { expected, segments } = parsed.data;
  const inventory = new Set(expected.map(identityKey));
  if (inventory.size !== expected.length) return null;
  const unique = new Map<string, ApiEquivalentSegment>();
  const attempts = new Map<string, string>();
  const rates = new Map<string, RateSnapshot>();
  for (const value of segments) {
    const {
      segment,
      attemptStartedAt,
      observedModel,
      requestedModel,
      rateSnapshot,
    } = value;
    const key = identityKey(segment.identity);
    const prior = unique.get(key);
    const { runId, attemptId } = segment.identity;
    const attemptKey = JSON.stringify([runId, attemptId]);
    const binding = JSON.stringify([
      attemptStartedAt,
      observedModel,
      requestedModel,
    ]);
    const previousBinding = attempts.get(attemptKey);
    if (
      !inventory.has(key) ||
      (prior !== undefined &&
        JSON.stringify(prior) !== JSON.stringify(value)) ||
      (previousBinding !== undefined && previousBinding !== binding) ||
      (rateSnapshot !== null && conflictingRate(rates, rateSnapshot))
    )
      return null;
    unique.set(key, value);
    attempts.set(attemptKey, binding);
    if (rateSnapshot !== null) rates.set(rateKey(rateSnapshot), rateSnapshot);
  }
  return { inventory, unique };
}

type AggregateOutcome = Readonly<
  | typeof rejected
  | {
      kind: "aggregated";
      knownUsd: string | null;
      totalUsd: string | null;
      complete: boolean;
    }
>;

/** Sum declared, reconciled segments once and expose the subtotal even when evidence is incomplete. */
export function aggregateApiEquivalents(
  command: AggregateInput,
): AggregateOutcome {
  const input = validateAggregateInput(command);
  if (input === null) return rejected;
  const amounts: string[] = [];
  for (const segment of input.unique.values()) {
    const estimate = calculateEstimate(segment);
    if (estimate.kind === "rejected") return rejected;
    if (estimate.kind === "estimated") amounts.push(estimate.amountUsd);
  }
  const complete = amounts.length === input.inventory.size;
  const total = addAmounts(amounts);
  return Object.freeze({
    kind: "aggregated",
    knownUsd: amounts.length > 0 ? total : null,
    totalUsd: complete ? total : null,
    complete,
  });
}
