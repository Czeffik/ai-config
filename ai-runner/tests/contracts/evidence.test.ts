import { validProfile } from "../fixtures.js";
import { describe, expect, it } from "vitest";
import {
  machineReceipt,
  humanAttestation,
  roleResult,
  receiptMatchesCheck,
  receiptAuthorizesPass,
  checksEvidenceComplete,
} from "../../src/domain/evidence.js";

describe("evidence contracts", () => {
  it("binds machine receipts to the exact attempt and candidate", () => {
    // given: a synthetic trusted check receipt
    const receipt = {
      version: 1,
      kind: "check",
      id: "receipt-1",
      planRef: "plan-1",
      attemptId: "attempt-1",
      runId: "run-1",
      scope: "card",
      cardId: "card-1",
      recipeId: "card-check",
      candidate: "a".repeat(40),
      checkerDigest: "sha256:" + "a".repeat(64),
      imageId: "sha256:" + "b".repeat(64),
      checkId: "npm-test",
      argv: ["npm", "test"],
      assertions: [
        "exit-zero",
        {
          kind: "file-sha256",
          path: "result.txt",
          digest: "sha256:" + "c".repeat(64),
        },
      ],
      observedExitCode: 0,
      observedDigest: "sha256:" + "c".repeat(64),
      passed: true,
    };
    expect(
      machineReceipt.safeParse({ ...receipt, observedExitCode: 1 }).success,
    ).toBe(false);
    expect(
      machineReceipt.safeParse({
        ...receipt,
        observedDigest: "sha256:" + "f".repeat(64),
      }).success,
    ).toBe(false);
    // when: complete and incomplete forms are parsed
    // then: only the bound receipt is accepted
    const parsed = machineReceipt.parse(receipt);
    expect(Object.isFrozen(parsed)).toBe(true);
    const profile = validProfile();
    const check = profile.checks[0];
    const expected = {
      runId: "run-1",
      planRef: "plan-1",
      attemptId: "attempt-1",
      candidate: "a".repeat(40),
      checkerDigest: "sha256:" + "a".repeat(64),
      imageId: "sha256:" + "b".repeat(64),
    };
    expect(receiptMatchesCheck(receipt, check, expected)).toBe(true);
    expect(receiptMatchesCheck(receipt, profile.checks[1], expected)).toBe(
      false,
    );
    expect(
      receiptMatchesCheck(receipt, check, { ...expected, runId: "other" }),
    ).toBe(false);
    expect(
      receiptMatchesCheck(receipt, check, { ...expected, planRef: "other" }),
    ).toBe(false);
    expect(
      receiptMatchesCheck({ ...receipt, recipeId: "other" }, check, expected),
    ).toBe(false);
    expect(
      receiptMatchesCheck({ ...receipt, cardId: "other" }, check, expected),
    ).toBe(false);
    expect(
      receiptMatchesCheck(
        {
          ...receipt,
          assertions: [
            "exit-zero",
            {
              kind: "file-sha256",
              path: "other.txt",
              digest: "sha256:" + "c".repeat(64),
            },
          ],
        },
        check,
        expected,
      ),
    ).toBe(false);
    expect(
      receiptMatchesCheck(
        { ...receipt, argv: ["npm", "wrong"] },
        check,
        expected,
      ),
    ).toBe(false);
    for (const [field, value] of Object.entries({
      attemptId: "other",
      candidate: "f".repeat(40),
      checkerDigest: "sha256:" + "f".repeat(64),
      imageId: "sha256:" + "f".repeat(64),
    })) {
      expect(
        receiptMatchesCheck(receipt, check, { ...expected, [field]: value }),
      ).toBe(false);
      expect(
        receiptAuthorizesPass(receipt, check, { ...expected, [field]: value }),
      ).toBe(false);
    }
    const failed = { ...receipt, observedExitCode: 1, passed: false };
    expect(receiptMatchesCheck(failed, check, expected)).toBe(true);
    expect(receiptAuthorizesPass(failed, check, expected)).toBe(false);
    expect(receiptAuthorizesPass(receipt, check, expected)).toBe(true);
    expect(
      machineReceipt.safeParse({ ...receipt, cardId: undefined }).success,
    ).toBe(false);
    expect(
      machineReceipt.safeParse({ ...receipt, scope: "stage" }).success,
    ).toBe(false);
    if (parsed.version !== 1) throw new Error("Expected npm fixture");
    expect(Object.isFrozen(parsed.assertions[1])).toBe(true);
    expect(
      machineReceipt.safeParse({ ...receipt, candidate: "" }).success,
    ).toBe(false);
    expect(
      machineReceipt.safeParse({ ...receipt, attemptId: "" }).success,
    ).toBe(false);
    expect(
      machineReceipt.safeParse({ ...receipt, message: "passed" }).success,
    ).toBe(false);
  });
  it("keeps human approvals separate from machine receipts", () => {
    // given: a plan approval and a fabricated machine result
    const approval = {
      version: 1,
      kind: "plan-approval",
      id: "attestation-1",
      planRef: "plan-1",
      operator: "operator-1",
    };
    // when: the approval and an invented approval kind are parsed
    // then: the approval is accepted and a machine receipt cannot stand in for it
    expect(Object.isFrozen(humanAttestation.parse(approval))).toBe(true);
    expect(
      humanAttestation.safeParse({ ...approval, kind: "check" }).success,
    ).toBe(false);
  });
  it("requires a role result to name its reserved attempt and evidence", () => {
    // given: an independently observed completed role attempt
    const result = {
      version: 1,
      planRef: "plan-1",
      attemptId: "attempt-1",
      outcome: "completed",
      evidence: ["receipt-1"],
    };
    // when: complete and unlinked results are parsed
    // then: the result must carry evidence
    expect(Object.isFrozen(roleResult.parse(result).evidence)).toBe(true);
    expect(roleResult.safeParse({ ...result, evidence: [] }).success).toBe(
      false,
    );
  });
  it("requires one matching passing observation for each approved recipe", () => {
    const profile = validProfile();
    const first = profile.checks[0]!;
    profile.checks.push({ ...first, recipeId: "card-check-2" });
    const base = {
      version: 1,
      kind: "check",
      planRef: "plan-1",
      runId: "run-1",
      attemptId: "attempt-1",
      scope: "card",
      cardId: "card-1",
      candidate: "a".repeat(40),
      checkerDigest: profile.checker.digest,
      imageId: profile.checker.imageId,
      checkId: "npm-test",
      argv: first.argv,
      assertions: first.assertions,
      observedExitCode: 0,
      observedDigest: "sha256:" + "c".repeat(64),
      passed: true,
    };
    const receipts = [
      { ...base, id: "receipt-1", recipeId: "card-check" },
      { ...base, id: "receipt-2", recipeId: "card-check-2" },
    ];
    const bindings = [
      { recipeId: "card-check", receiptId: "receipt-1" },
      { recipeId: "card-check-2", receiptId: "receipt-2" },
    ];
    const expected = {
      runId: "run-1",
      planRef: "plan-1",
      candidate: base.candidate,
      attempts: { "card-check": "attempt-1", "card-check-2": "attempt-1" },
    };
    const scope = { scope: "card", cardId: "card-1" };
    expect(
      checksEvidenceComplete(profile, scope, bindings, receipts, expected),
    ).toBe(true);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings.slice(0, 1),
        receipts,
        expected,
      ),
    ).toBe(false);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        [bindings[0], bindings[0]],
        receipts,
        expected,
      ),
    ).toBe(false);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        [bindings[0], { recipeId: "foreign", receiptId: "receipt-2" }],
        receipts,
        expected,
      ),
    ).toBe(false);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings,
        [receipts[0], { ...receipts[1], passed: false, observedExitCode: 1 }],
        expected,
      ),
    ).toBe(false);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings,
        [receipts[0], { ...receipts[1], candidate: "f".repeat(40) }],
        expected,
      ),
    ).toBe(false);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings,
        [receipts[0], receipts[0]],
        expected,
      ),
    ).toBe(false);
  });
});
