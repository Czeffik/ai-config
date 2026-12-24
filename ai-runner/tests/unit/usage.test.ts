import { describe, expect, it } from "vitest";
import { summarizeUsage } from "../../src/domain/usage.js";

describe("team usage reporting", () => {
  it("includes a separately observed planning session once", () => {
    // given: one planning session and one execution session
    const planning = {
      sessionId: "planning",
      role: "planning" as const,
      amountUsd: "2",
    };
    const execution = {
      sessionId: "execution",
      role: "execution" as const,
      amountUsd: "3",
    };
    // when: an identical planning observation is imported twice
    const report = summarizeUsage({
      expectedPlanningSessions: ["planning"],
      expectedExecutionSessions: ["execution"],
      observations: [planning, planning, execution],
    });
    // then: all-in, planning and execution totals count each session once
    expect(report).toEqual({
      version: 1,
      kind: "reported",
      totalUsd: "5",
      planningUsd: "2",
      executionUsd: "3",
    });
  });
  it("keeps the all-in total unknown when a planning session is missing", () => {
    // given: a known execution without its expected planning observation
    // when: usage is summarized
    const report = summarizeUsage({
      expectedPlanningSessions: ["planning"],
      expectedExecutionSessions: ["execution"],
      observations: [
        { sessionId: "execution", role: "execution", amountUsd: "3" },
      ],
    });
    // then: missing coverage is not treated as zero
    expect(report).toEqual({
      version: 1,
      kind: "reported",
      totalUsd: null,
      planningUsd: null,
      executionUsd: "3",
    });
  });
  it("preserves fractional dollars without rounding", () => {
    // given: small externally observed costs
    // when: both observations are summarized
    const result = summarizeUsage({
      expectedPlanningSessions: ["p"],
      expectedExecutionSessions: ["e"],
      observations: [
        { sessionId: "p", role: "planning", amountUsd: "0.000000001" },
        { sessionId: "e", role: "execution", amountUsd: "0.000000002" },
      ],
    });
    // then: their exact sum is retained
    expect(result).toEqual({
      version: 1,
      kind: "reported",
      totalUsd: "0.000000003",
      planningUsd: "0.000000001",
      executionUsd: "0.000000002",
    });
  });
  it("rejects observations outside the declared inventory", () => {
    // given: an observed session omitted from the expected inventory
    // when: usage is summarized
    // then: it cannot be silently excluded from the total
    expect(
      summarizeUsage({
        expectedPlanningSessions: [],
        expectedExecutionSessions: [],
        observations: [
          { sessionId: "extra", role: "execution", amountUsd: "1" },
        ],
      }).kind,
    ).toBe("rejected");
  });
  it("rejects an observed role that conflicts with the inventory", () => {
    // given: an execution session mislabeled as planning
    // when: the inventory is summarized
    // then: conflicting identity is rejected instead of treated as missing
    expect(
      summarizeUsage({
        expectedPlanningSessions: [],
        expectedExecutionSessions: ["x"],
        observations: [{ sessionId: "x", role: "planning", amountUsd: "1" }],
      }).kind,
    ).toBe("rejected");
  });
  it("rejects conflicting observations for the same session", () => {
    // given: incompatible amounts for one identity
    // when: the observations are summarized
    // then: neither amount is silently selected
    expect(
      summarizeUsage({
        expectedPlanningSessions: [],
        expectedExecutionSessions: ["x"],
        observations: [
          { sessionId: "x", role: "execution", amountUsd: "1" },
          { sessionId: "x", role: "execution", amountUsd: "2" },
        ],
      }).kind,
    ).toBe("rejected");
  });
});
