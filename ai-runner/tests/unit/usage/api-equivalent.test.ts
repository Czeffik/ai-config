import { describe, expect, it } from "vitest";
import {
  estimateLocalUsage,
  RATE_SOURCE,
  RATE_TIER,
  utcPriceDate,
  validateRateSnapshots,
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

it("uses the requested model only when the observed model is unknown", () => {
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
