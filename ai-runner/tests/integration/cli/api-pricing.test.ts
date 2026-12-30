import { expect, test } from "vitest";
import { bundledRates } from "../../../src/infrastructure/config/api-pricing.js";

const acquiredAt = "2026-12-27T15:41:04.000Z";
const priceDate = "2026-12-27";

test("bundles immutable dated evidence for the observed GPT-6 family", () => {
  // given: the bundled rows from the observed OpenAI Standard short-context table
  // when: the package exposes the baseline
  // then: every rate carries the same observed day and source evidence fingerprint
  expect(bundledRates).toHaveLength(8);
  expect(Object.isFrozen(bundledRates)).toBe(true);
  for (const rate of bundledRates) {
    expect(Object.isFrozen(rate)).toBe(true);
    expect(rate).toMatchObject({
      priceDate,
      acquiredAt,
      source: "https://developers.openai.com/api/docs/pricing/",
      tier: "standard-short-context",
      evidenceDigest:
        "6afeb283f6b6c552a91a5157be8b1c81dc9090d0f189e1f7ad8988fbf4917030",
    });
    expect(rate.model).toMatch(/^gpt-6[.-]/);
  }
  expect(bundledRates).toContainEqual(
    expect.objectContaining({
      model: "gpt-6-luna",
      inputUsdPerMillion: "0.10",
      cachedInputUsdPerMillion: "0.01",
      outputUsdPerMillion: "0.50",
    }),
  );
});
