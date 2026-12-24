import { describe, expect, it } from "vitest";
import { evaluateCheck } from "../../src/domain/check.js";

describe("synthetic check decision", () => {
  it("rejects a printed pass when the independent candidate assertion fails", () => {
    // given: a checker observation with a successful process but an incorrect candidate
    const command = {
      expectedDigest: "sha256:" + "a".repeat(64),
      observedDigest: "sha256:" + "b".repeat(64),
      exitCode: 0,
      stdout: "PASS",
    };
    // when: the independent observation is evaluated
    const result = evaluateCheck(command);
    // then: the output cannot replace the asserted candidate bytes
    expect(result).toEqual({ version: 1, kind: "rejected" });
  });
  it("accepts only a successful process and matching independently observed bytes", () => {
    // given: a successful process and matching digest
    const digest = "sha256:" + "a".repeat(64);
    // when: the check observation is evaluated
    const result = evaluateCheck({
      expectedDigest: digest,
      observedDigest: digest,
      exitCode: 0,
    });
    expect(
      evaluateCheck({ expectedDigest: "", observedDigest: "", exitCode: 0 })
        .kind,
    ).toBe("rejected");
    // then: the check passes
    expect(result.kind).toBe("accepted");
    expect(
      evaluateCheck({
        expectedDigest: digest,
        observedDigest: digest,
        exitCode: 1,
      }).kind,
    ).toBe("rejected");
  });
});
