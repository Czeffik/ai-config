import { describe, expect, it } from "vitest";
import {
  reconcileSegments,
  type Observation,
} from "../../../src/domain/usage/accounting.js";
import {
  aggregateApiEquivalents,
  estimateApiEquivalent,
  estimateLocalUsage,
  RATE_SOURCE,
  RATE_TIER,
  utcPriceDate,
  validateRateSnapshots,
  type ApiEquivalentSegment,
  type RateSnapshot,
} from "../../../src/domain/usage/api-equivalent.js";

import { turnTotals } from "../../../src/domain/usage/turn-totals.js";

const rate: RateSnapshot = {
  version: 1,
  priceDate: "2026-12-27",
  model: "gpt-6.2-sol",
  source: RATE_SOURCE,
  tier: RATE_TIER,
  acquiredAt: "2026-12-27T15:00:00.000Z",
  // Synthetic evidence fingerprint for this unit fixture.
  evidenceDigest: "a".repeat(64),
  inputUsdPerMillion: "2",
  cachedInputUsdPerMillion: "0.1",
  outputUsdPerMillion: "10",
};

const observation = {
  identity: {
    runId: "run",
    approvedRef: "plan",
    scope: "card",
    scopeId: "card",
    role: "implementer",
    assignmentId: "assignment",
    attemptId: "attempt",
    segmentId: "segment",
  },
  receiptId: "receipt",
  mode: "incremental",
  epoch: "0",
  sequence: 0,
  input: 100,
  cachedInput: 20,
  output: 10,
  reasoning: 4,
  context: null,
  chargeUsd: null,
} as const satisfies Observation;

function entry(usage: Observation = observation): ApiEquivalentSegment {
  const reconciled = reconcileSegments({ observations: [usage, usage] });
  if (reconciled.kind !== "reconciled" || !reconciled.segments[0])
    throw new Error("Expected a reconciled usage segment");
  return {
    segment: reconciled.segments[0],
    attemptStartedAt: "2026-12-27T23:59:59.999Z",
    observedModel: rate.model,
    requestedModel: "other-model",
    rateSnapshot: rate,
  };
}

const laterRate = {
  ...rate,
  priceDate: "2026-12-28",
  acquiredAt: "2026-12-28T15:00:00.000Z",
  evidenceDigest: "b".repeat(64),
  outputUsdPerMillion: "20",
};

describe("dated rate snapshots", () => {
  it("keeps independent acquisition and price dates and freezes a copy of each unique record", () => {
    // given: an offline backfill, replay and distinct day for the same model
    const backfill = { ...rate, acquiredAt: "2026-12-30T00:00:00Z" };
    // when: validating the records together
    const result = validateRateSnapshots({
      snapshots: [backfill, laterRate, { ...backfill }],
    });
    backfill.outputUsdPerMillion = "12";
    // then: replay keeps the original unmodified record once
    expect(result).toEqual({
      kind: "validated",
      snapshots: [{ ...rate, acquiredAt: "2026-12-30T00:00:00Z" }, laterRate],
    });
    if (result.kind !== "validated") throw new Error("Expected valid rates");
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.snapshots)).toBe(true);
    expect(Object.isFrozen(result.snapshots[0])).toBe(true);
  });

  it.each([
    { version: 2 },
    { priceDate: "2026-02-29" },
    { acquiredAt: "2026-12-26T23:59:00Z" },
    { acquiredAt: "2026-12-27" },
    { source: "https://example.test/prices" },
    { tier: "batch" },
    { model: " gpt-6.2-sol " },
    { evidenceDigest: "sha256-invalid" },
    { inputUsdPerMillion: 2 },
    { cachedInputUsdPerMillion: "1e-1" },
    { outputUsdPerMillion: "-10" },
    { currency: "EUR" },
  ])("rejects an unsupported rate record %j", (change) => {
    // given: altered rate evidence
    // when: validating it
    // then: the batch is rejected
    expect(
      validateRateSnapshots({ snapshots: [laterRate, { ...rate, ...change }] }),
    ).toEqual({ kind: "rejected" });
  });

  it("rejects conflicting values or provenance for the same model and day", () => {
    // given: attempted replacements for an existing rate
    // when: validating combined records
    // then: neither prices nor reference evidence can be substituted
    for (const change of [
      { inputUsdPerMillion: "3" },
      { evidenceDigest: "c".repeat(64) },
    ]) {
      expect(
        validateRateSnapshots({ snapshots: [rate, { ...rate, ...change }] }),
      ).toEqual({ kind: "rejected" });
    }
  });
});

describe("API-equivalent estimates", () => {
  it("prices the reconciled uncached input, cached subset and output once", () => {
    // given: replayed token evidence with reasoning included in output
    const input = entry();
    // when: pricing the attempt on its exact start day
    const estimate = estimateApiEquivalent(input);
    // then: (80 × 2 + 20 × 0.1 + 10 × 10) / 1,000,000 USD
    expect(estimate).toEqual({
      kind: "estimated",
      amountUsd: "0.000262",
      modelBasis: "observed",
      rateSnapshot: rate,
    });
  });

  it("keeps decimal precision and multiplies safe counters without numeric overflow", () => {
    // given: very small and high-precision decimal rates with large counters
    const input = entry({
      ...observation,
      input: Number.MAX_SAFE_INTEGER,
      cachedInput: 1,
      output: 1,
      reasoning: null,
    });
    // when: applying the recorded rates
    const estimate = estimateApiEquivalent({
      ...input,
      rateSnapshot: {
        ...rate,
        inputUsdPerMillion: "0.000000000000000001",
        cachedInputUsdPerMillion: "0.000000000000000003",
        outputUsdPerMillion: "1.1234567890123456789",
      },
    });
    // then: all digits survive the sum and per-million conversion
    expect(estimate).toMatchObject({
      kind: "estimated",
      amountUsd: "0.0000011324639882670866719",
    });
  });

  it("derives the UTC price date from the attempt start and labels a requested fallback", () => {
    // given: local time lies on the next calendar date and the observed model is unavailable
    const attemptStartedAt = "2026-12-28T01:15:00+02:00";
    // when: deriving the day and pricing an attempt
    const estimate = estimateApiEquivalent({
      ...entry(),
      attemptStartedAt,
      observedModel: null,
      requestedModel: rate.model,
    });
    // then: the UTC day and the model basis stay explicit
    expect(utcPriceDate(attemptStartedAt)).toBe("2026-12-27");
    expect(estimate).toMatchObject({
      kind: "estimated",
      modelBasis: "requested",
      rateSnapshot: { priceDate: "2026-12-27" },
    });
    expect(utcPriceDate("2026-02-29T00:00:00Z")).toBeNull();
    expect(utcPriceDate("2026-12-27T00:00:00")).toBeNull();
  });

  it("leaves missing pricing facts unknown and preserves a genuine zero", () => {
    // given: missing counts, rates, dates and models in independent segments
    const input = entry();
    const noRate = { ...input, rateSnapshot: null };
    const missing = [
      { ...input, segment: { ...input.segment, input: null } },
      { ...input, segment: { ...input.segment, cachedInput: null } },
      { ...input, segment: { ...input.segment, output: null } },
      noRate,
      { ...noRate, attemptStartedAt: null },
      { ...noRate, observedModel: null, requestedModel: null },
    ];
    // when: estimating each segment
    // then: only attested zero counts give a zero estimate
    for (const segment of missing)
      expect(estimateApiEquivalent(segment)).toEqual({ kind: "unavailable" });
    expect(
      estimateApiEquivalent(
        entry({
          ...observation,
          input: 0,
          cachedInput: 0,
          output: 0,
          reasoning: null,
        }),
      ),
    ).toMatchObject({ kind: "estimated", amountUsd: "0" });
  });

  it.each([
    { attemptStartedAt: null },
    { observedModel: null, requestedModel: null },
    { observedModel: "vendor/private", rateSnapshot: null },
    { requestedModel: "openai/unlisted-model", rateSnapshot: null },
  ])(
    "preserves other estimates when an attempt cannot be priced (%#)",
    (missing) => {
      const first = entry();
      const next = {
        ...entry({
          ...observation,
          identity: {
            ...observation.identity,
            attemptId: "another",
            segmentId: "second",
          },
        }),
        ...missing,
      };
      expect(estimateApiEquivalent(next)).toEqual({ kind: "unavailable" });
      expect(
        aggregateApiEquivalents({
          expected: [first.segment.identity, next.segment.identity],
          segments: [first, next],
        }),
      ).toEqual({
        kind: "aggregated",
        knownUsd: "0.000262",
        totalUsd: null,
        complete: false,
      });
    },
  );

  it("treats two offsets for the same attempt instant as identical evidence", () => {
    const first = {
      ...entry(),
      requestedModel: "vendor/private",
      attemptStartedAt: "2026-12-27T23:59:59Z",
    };
    const replay = { ...first, attemptStartedAt: "2026-12-28T00:59:59+01:00" };
    const next = {
      ...replay,
      segment: {
        ...first.segment,
        identity: { ...first.segment.identity, segmentId: "second" },
      },
    };
    expect(
      aggregateApiEquivalents({
        expected: [first.segment.identity, next.segment.identity],
        segments: [first, replay, next],
      }),
    ).toMatchObject({
      kind: "aggregated",
      knownUsd: "0.000524",
      complete: true,
    });
  });

  it("rejects snapshots bound to a different UTC day or model", () => {
    // given: a known observed model and attempt day
    const input = entry();
    // when: supplying another day's rate or the requested model's rate
    // then: neither can substitute for the bound model and day
    expect(
      estimateApiEquivalent({ ...input, rateSnapshot: laterRate }),
    ).toEqual({ kind: "rejected" });
    expect(
      estimateApiEquivalent({
        ...input,
        rateSnapshot: { ...rate, model: "other-model" },
      }),
    ).toEqual({ kind: "rejected" });
    expect(
      estimateApiEquivalent({
        ...input,
        segment: { ...input.segment, cachedInput: 101 },
      }),
    ).toEqual({ kind: "rejected" });
  });

  it("combines retries by their own days, deduplicates replay and keeps incomplete totals explicit", () => {
    // given: two observed attempts and an attempt awaiting usage
    const first = entry();
    const retry = {
      ...entry({
        ...observation,
        identity: {
          ...observation.identity,
          attemptId: "retry",
          segmentId: "retry-segment",
        },
      }),
      attemptStartedAt: "2026-12-28T00:00:00Z",
      rateSnapshot: laterRate,
    };
    const expected = [first.segment.identity, retry.segment.identity];
    const segments = [first, retry, { ...first }];
    // when: aggregating complete and incomplete inventories
    // then: one estimate per observed segment and no estimate for missing usage
    expect(aggregateApiEquivalents({ expected, segments })).toEqual({
      kind: "aggregated",
      knownUsd: "0.000624",
      totalUsd: "0.000624",
      complete: true,
    });
    expect(
      aggregateApiEquivalents({
        expected: [
          ...expected,
          { ...observation.identity, attemptId: "absent", segmentId: "absent" },
        ],
        segments,
      }),
    ).toEqual({
      kind: "aggregated",
      knownUsd: "0.000624",
      totalUsd: null,
      complete: false,
    });
    expect(aggregateApiEquivalents({ expected, segments: [] })).toEqual({
      kind: "aggregated",
      knownUsd: null,
      totalUsd: null,
      complete: false,
    });
    expect(aggregateApiEquivalents({ expected: [], segments: [] })).toEqual({
      kind: "aggregated",
      knownUsd: null,
      totalUsd: "0",
      complete: true,
    });
  });

  it("includes the known subtotal when an observed segment has no dated rate", () => {
    // given: two reconciled segments with pricing evidence for one model only
    const known = entry();
    const unknown = {
      ...entry({
        ...observation,
        identity: {
          ...observation.identity,
          attemptId: "unpriced",
          segmentId: "unpriced",
        },
      }),
      observedModel: "unpriced-model",
      rateSnapshot: null,
    };
    // when: aggregating both declared segments
    const result = aggregateApiEquivalents({
      expected: [known.segment.identity, unknown.segment.identity],
      segments: [known, unknown],
    });
    // then: only the priced segment contributes and the full total stays unknown
    expect(result).toEqual({
      kind: "aggregated",
      knownUsd: "0.000262",
      totalUsd: null,
      complete: false,
    });
  });

  it("rejects different rate evidence for one model and day across attempts", () => {
    // given: distinct reconciled attempts with conflicting rate evidence for the same key
    const first = entry();
    const second = {
      ...entry({
        ...observation,
        identity: {
          ...observation.identity,
          attemptId: "other-attempt",
          segmentId: "other-segment",
        },
      }),
      rateSnapshot: { ...rate, outputUsdPerMillion: "11" },
    };
    // when: aggregating their estimates
    const result = aggregateApiEquivalents({
      expected: [first.segment.identity, second.segment.identity],
      segments: [first, second],
    });
    // then: no totals are returned
    expect(result).toEqual({ kind: "rejected" });
  });

  it("rejects conflicting repeats, undeclared segments and different day bindings for one attempt", () => {
    // given: one segment, a conflicting replay and another segment in the same attempt
    const first = entry();
    const changed = { ...first, segment: { ...first.segment, output: 11 } };
    const later = {
      ...first,
      segment: {
        ...first.segment,
        identity: { ...first.segment.identity, segmentId: "other-segment" },
      },
      attemptStartedAt: "2026-12-28T00:00:00Z",
      rateSnapshot: laterRate,
    };
    // when: aggregating conflicting evidence
    // then: no totals are returned
    expect(
      aggregateApiEquivalents({
        expected: [first.segment.identity],
        segments: [first, changed],
      }),
    ).toEqual({ kind: "rejected" });
    expect(
      aggregateApiEquivalents({
        expected: [first.segment.identity],
        segments: [first, later],
      }),
    ).toEqual({ kind: "rejected" });
    expect(
      aggregateApiEquivalents({
        expected: [first.segment.identity, later.segment.identity],
        segments: [first, later],
      }),
    ).toEqual({ kind: "rejected" });
  });
});

describe("project turn estimates", () => {
  const call = {
    requestedModel: rate.model,
    observedModel: null,
    attemptStartedAt: "2026-12-28T01:15:00+02:00",
    segment: { input: 100, cachedInput: 20, output: 10 },
  } as const;

  it("uses the UTC start day and prefers an observed model", () => {
    // given: local time has crossed midnight and the observed model differs
    const observed = {
      ...call,
      requestedModel: "other",
      observedModel: rate.model,
    };
    // when: both days have published rates
    const estimate = estimateLocalUsage(observed, [laterRate, rate]);
    // then: the observed model and earlier UTC day determine the amount
    expect(estimate).toMatchObject({
      kind: "estimated",
      modelBasis: "observed",
      amountUsd: "0.000262",
      rateSnapshot: rate,
    });
    expect(utcPriceDate("2026-02-29T00:00:00Z")).toBeNull();
    expect(utcPriceDate("2026-12-27T00:00:00")).toBeNull();
  });

  it("keeps all decimal places for the largest safe input count", () => {
    // given: very small and high-precision decimal rates
    const precise = {
      ...rate,
      inputUsdPerMillion: "0.000000000000000001",
      cachedInputUsdPerMillion: "0.000000000000000003",
      outputUsdPerMillion: "1.1234567890123456789",
    };
    const segment = {
      input: Number.MAX_SAFE_INTEGER,
      cachedInput: 1,
      output: 1,
    };
    // when: applying rates to a single turn
    const estimate = estimateLocalUsage({ ...call, segment }, [precise]);
    // then: the exact per-million result survives addition
    expect(estimate).toMatchObject({
      kind: "estimated",
      amountUsd: "0.0000011324639882670866719",
    });
  });

  it.each([
    { input: -1 },
    { input: Number.MAX_SAFE_INTEGER + 1 },
    { cachedInput: 101 },
    { output: 1.5 },
  ])("rejects invalid counts %j", (change) => {
    // given: a matching rate and inconsistent or unsafe counters
    const segment = { ...call.segment, ...change };
    // when: pricing the turn
    const estimate = estimateLocalUsage({ ...call, segment }, [rate]);
    // then: no estimate is admitted
    expect(estimate).toEqual({ kind: "rejected" });
  });

  it.each([
    { segment: { ...call.segment, input: null } },
    { segment: { ...call.segment, cachedInput: null } },
    { segment: { ...call.segment, output: null } },
    { attemptStartedAt: null },
    { requestedModel: null },
    { observedModel: "unlisted" },
  ])("leaves incomplete evidence unpriced %j", (change) => {
    // given: a missing observation or an unpriced observed model
    // when: the original requested model has a known price
    const estimate = estimateLocalUsage({ ...call, ...change }, [rate]);
    // then: a missing price stays unknown
    expect(estimate).toEqual({ kind: "unavailable" });
  });
});

it("prices local counters without constructing a production usage identity", () => {
  // given: a local CLI call on the catalog date
  const bundledRates = [rate];
  const call = {
    requestedModel: "gpt-6.2-sol",
    attemptStartedAt: "2026-12-27T23:00:00.000Z",
    observedModel: null,
    segment: { input: 100, cachedInput: 20, output: 10 },
  };
  // when: selecting rates by UTC day
  const priced = estimateLocalUsage(call, bundledRates);
  // then: avoid double-counting cache and don't carry rates across dates
  expect(priced).toMatchObject({
    modelBasis: "requested",
    amountUsd: "0.000262",
  });
  expect(
    estimateLocalUsage(
      { ...call, attemptStartedAt: "2026-12-28T00:00:00.000Z" },
      bundledRates,
    ).kind,
  ).toBe("unavailable");
});

it("sums exact estimates and known counters only for started turns", () => {
  // given: one measured failed turn, an observed zero and evidence excluded by admission
  const usage = {
    inputTokens: 9,
    cachedInputTokens: 5,
    cacheWriteInputTokens: null,
    outputTokens: 4,
    reasoningOutputTokens: 2,
  };
  const zeroUsage = {
    ...usage,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
  const estimate = (counts: typeof usage) =>
    estimateLocalUsage(
      {
        segment: {
          input: counts.inputTokens,
          cachedInput: counts.cachedInputTokens,
          output: counts.outputTokens,
        },
        requestedModel: rate.model,
        observedModel: null,
        attemptStartedAt: "2026-12-27T12:00:00.000Z",
      },
      [rate],
    );
  const measured = { usage, apiEquivalent: estimate(usage) };
  const zero = { usage: zeroUsage, apiEquivalent: estimate(zeroUsage) };
  // when: projecting measured and excluded calls
  const settled = [
    { ...measured, status: "failed" },
    measured,
    { ...zero, status: "completed" },
    { ...measured, status: "reserved" },
    { ...measured, status: "not-started" },
  ] as const;
  const totals = turnTotals(settled);
  const partial = turnTotals([
    ...settled,
    { usage: null, apiEquivalent: null },
  ]);
  // then: exclude unstarted evidence and preserve exact prices and known subtotals
  const known = {
    inputTokens: 18,
    cachedInputTokens: 10,
    cacheWriteInputTokens: null,
    outputTokens: 8,
    reasoningOutputTokens: 4,
  };
  expect(totals).toEqual({
    ...known,
    known,
    knownUsd: "0.000097",
    totalUsd: "0.000097",
  });
  expect(Object.isFrozen(totals)).toBe(true);
  expect(Object.isFrozen(totals.known)).toBe(true);
  expect(partial).toEqual({
    inputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    known,
    knownUsd: "0.000097",
    totalUsd: null,
  });
  expect(turnTotals([zero])).toMatchObject({
    inputTokens: 0,
    outputTokens: 0,
    knownUsd: "0",
    totalUsd: "0",
  });
  expect(turnTotals(settled.slice(-2))).toEqual(turnTotals([]));
  expect(turnTotals([])).toMatchObject({
    inputTokens: null,
    outputTokens: null,
    knownUsd: null,
    totalUsd: null,
  });
});
