import { describe, expect, it } from "vitest";
import { classifyReview } from "../../src/domain/review.js";

describe("independent review decision", () => {
  it("blocks must-fix and should-fix findings", () => {
    // given: an independent review
    const command = {
      worker: "worker",
      reviewer: "reviewer",
      findings: [] as ("must-fix" | "should-fix" | "nice-to-have")[],
    };
    // when: different findings are classified
    // then: both required classes block and advisory findings do not
    expect(classifyReview({ ...command, findings: ["must-fix"] }).kind).toBe(
      "blocked",
    );
    expect(classifyReview({ ...command, findings: ["should-fix"] }).kind).toBe(
      "blocked",
    );
    expect(
      classifyReview({ ...command, findings: ["nice-to-have"] }).kind,
    ).toBe("passed");
  });
  it("rejects review by the worker even with no findings", () => {
    // given: the worker also claims to be the reviewer
    // when: the review is classified
    // then: independence is rejected
    expect(
      classifyReview({ worker: "same", reviewer: "same", findings: [] }).kind,
    ).toBe("rejected");
  });
});
