import { describe, expect, it } from "vitest";
import { checksEvidenceComplete } from "../../../src/domain/evidence.js";
import {
  verifiedCardContextFixture,
  jvmDigest,
  jvmPackagingCheckFixture,
  jvmReceiptFixture,
} from "../../fixtures/jvm-contracts.js";
import { jvmProfile } from "../../fixtures/jvm-profile.js";

function coverageFixture() {
  const base = jvmProfile();
  const packaging = jvmPackagingCheckFixture();
  const profile = { ...base, checks: [...base.checks, packaging] };
  const buildReceipt = jvmReceiptFixture();
  const packagingReceipt = {
    ...jvmReceiptFixture(packaging),
    id: "receipt-package",
    attemptId: "check-attempt-package",
  };
  const { attemptId, ...context } = verifiedCardContextFixture();
  return {
    profile,
    scope: { scope: "card", cardId: buildReceipt.cardId },
    receipts: [buildReceipt, packagingReceipt],
    bindings: [buildReceipt, packagingReceipt].map(({ recipeId, id }) => ({
      recipeId,
      receiptId: id,
    })),
    expected: {
      ...context,
      attempts: {
        [buildReceipt.recipeId]: attemptId,
        [packaging.recipeId]: packagingReceipt.attemptId,
      },
    },
  };
}

describe("JVM delivery check receipt coverage", () => {
  it("requires separate current passing receipts for every approved recipe in scope", () => {
    // given: distinct build and packaging receipts for the current card tree
    const { profile, scope, receipts, bindings, expected } = coverageFixture();
    const [build, packaged] = receipts;
    // when/then: complete evidence passes and omitted, duplicate, swapped, or stale evidence fails
    expect(
      checksEvidenceComplete(profile, scope, bindings, receipts, expected),
    ).toBe(true);
    for (const [b, r] of [
      [bindings.slice(0, 1), [build]],
      [bindings, [build, build]],
      [[bindings[0], bindings[0]], receipts],
      [
        bindings.map((binding, i) => ({
          ...binding,
          receiptId: receipts[1 - i]!.id,
        })),
        receipts,
      ],
      [bindings, [build, { ...packaged, attemptId: "prior-attempt" }]],
      [bindings, [build, { ...packaged, candidate: "d".repeat(40) }]],
    ])
      expect(checksEvidenceComplete(profile, scope, b, r, expected)).toBe(
        false,
      );
  });

  it("blocks a matching failure and an unsettled attempt even when the other recipe passes", () => {
    // given: valid build and packaging observations with failures in one mandatory recipe
    const { profile, scope, receipts, bindings, expected } = coverageFixture();
    const [build, packaged] = receipts;
    const [unit, ...otherSuites] = packaged!.suites;
    // when/then: the gate rejects failure or contradictory pass claims in either recipe
    for (const change of [
      { completion: { kind: "exited", exitCode: 1 } },
      { artifact: { ...packaged!.artifact, digest: "unverified" } },
      { suites: [...otherSuites] },
      { suites: [{ ...unit, protected: [] }, ...otherSuites] },
      {
        suites: [
          {
            ...unit,
            protected: [{ ...unit!.protected[0], id: "example.otherCase" }],
          },
          ...otherSuites,
        ],
      },
      {
        suites: [
          {
            ...unit,
            protected: [{ ...unit!.protected[0], outcome: "skipped" }],
          },
          ...otherSuites,
        ],
      },
      { probes: [] },
      { packaged: { ...packaged!.packaged, imageId: jvmDigest("f") } },
      { cleanup: { kind: "unconfirmed" } },
      { completion: { kind: "unknown" } },
    ]) {
      for (const passed of [true, false]) {
        expect(
          checksEvidenceComplete(
            profile,
            scope,
            bindings,
            [build, { ...packaged, ...change, passed }],
            expected,
          ),
        ).toBe(false);
      }
    }
  });
});
