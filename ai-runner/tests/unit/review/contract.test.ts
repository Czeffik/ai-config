import { describe, expect, it } from "vitest";
import {
  evaluateReview,
  evaluateCorrection,
  summarizeReview,
} from "../../../src/domain/review/contract.js";
import { correction, dispute, finding, port, review } from "./fixtures.js";

describe("structured review contract", () => {
  it.each([
    ["must fix", [finding({ priority: "must-fix" })], "blocked"],
    ["should fix", [finding({ priority: "should-fix" })], "blocked"],
    [
      "advice",
      [finding({ priority: "nice-to-have", severity: "minor" })],
      "passed",
    ],
    ["zero findings", [], "passed"],
  ])("classifies %s", (_name, findings, expected) => {
    // given: an assigned independent review
    const submission = review(findings);
    // when: evaluating the review
    const result = evaluateReview(submission, port());
    // then: its required findings determine the outcome
    expect(result.kind).toBe(expected);
  });
  it.each([
    [
      "missing evidence",
      () => review([finding({ evidence: "" })]),
      () => port(),
      "paused",
    ],
    [
      "stale tree",
      () => ({ ...review([]), tree: "old" }),
      () => port(),
      "rejected",
    ],
    [
      "self reviewer",
      () => ({ ...review([]), reviewer: "worker" }),
      () => port(),
      "rejected",
    ],
    [
      "missing assignment",
      () => review([]),
      () => port({ assignment: null }),
      "rejected",
    ],
    [
      "unbound submission",
      () => review([]),
      () => port({ boundReview: false }),
      "rejected",
    ],
    [
      "duplicate approval",
      () => review([]),
      () => port({ recorded: true }),
      "rejected",
    ],
    [
      "unsupported scope",
      () => review([finding({ scope: "elsewhere" })]),
      () => port(),
      "paused",
    ],
    [
      "contradictory advice",
      () =>
        review([finding({ severity: "critical", priority: "nice-to-have" })]),
      () => port(),
      "paused",
    ],
  ])("handles %s", (_name, makeSubmission, makePort, expected) => {
    // given: a review with the stated condition
    const submission = makeSubmission();
    const facts = makePort();
    // when: evaluating the review
    const result = evaluateReview(submission, facts);
    // then: the outcome reflects that condition
    expect(result.kind).toBe(expected);
  });
  it("merges duplicates while retaining each complete report", () => {
    // given: reports of the same issue
    const submission = review([
      finding(),
      finding({ id: "f2", origin: "second" }),
    ]);
    // when: evaluating the assigned review
    const result = evaluateReview(submission, port());
    // then: credit once and preserve each report
    expect(result.kind).toBe("blocked");
    if (result.kind === "blocked")
      expect(result.findings[0]?.reports.map((item) => item.origin)).toEqual([
        "first",
        "second",
      ]);
  });
  it.each([
    [
      "missing responses",
      (value: ReturnType<typeof correction>) => ({ ...value, responses: [] }),
      () => port(),
      "paused",
    ],
    [
      "disputed response",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        responses: [{ id: "f1", decision: "disputed", evidence: "reason" }],
      }),
      () => port(),
      "paused",
    ],
    [
      "stale recheck",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        recheck: { ...value.recheck, tree: "old" },
      }),
      () => port(),
      "rejected",
    ],
    [
      "self recheck",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        recheck: { ...value.recheck, reviewer: "worker" },
      }),
      () => port(),
      "rejected",
    ],
    [
      "missing assignment",
      (value: ReturnType<typeof correction>) => value,
      () => port({ correction: null }),
      "rejected",
    ],
    [
      "unbound correction",
      (value: ReturnType<typeof correction>) => value,
      () => port({ boundCorrection: false }),
      "rejected",
    ],
    [
      "recorded correction",
      (value: ReturnType<typeof correction>) => value,
      () => port({ correctionRecorded: true }),
      "rejected",
    ],
    [
      "reopened finding",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        recheck: {
          ...value.recheck,
          findings: [
            { id: "f1", decision: "reopened", evidence: "still broken" },
          ],
        },
      }),
      () => port(),
      "blocked",
    ],
    [
      "resolved finding",
      (value: ReturnType<typeof correction>) => value,
      () => port(),
      "passed",
    ],
    [
      "accepted change",
      (value: ReturnType<typeof correction>) => value,
      () => port({ requirementChanged: true }),
      "replan",
    ],
  ])("handles %s", (_name, change, makePort, expected) => {
    // given: a correction with the stated condition
    const submission = change(correction());
    const facts = makePort();
    // when: evaluating the correction
    const result = evaluateCorrection(submission, facts);
    // then: the outcome reflects that condition
    expect(result.kind).toBe(expected);
  });
  it("records observations without inventing costs or prevented failures", () => {
    // given: trusted measurements and unsubstantiated prevention
    const facts = {
      observations: () => ({
        firstPass: "blocked",
        corrections: 1,
        confirmed: ["f1", "f1"],
        rejected: ["f2"],
        escaped: [{ id: "f3", independentlyObserved: false }],
        roleUsage: [{ role: "reviewer", cost: null, durationMs: 42 }],
        prevention: [
          { scenario: "failure", before: "", after: "fixed", kind: "risk" },
        ],
      }),
    };
    // when: summarizing the trusted observations
    const result = summarizeReview("summary1", facts);
    // then: unknown cost stays unknown and no prevention is credited
    expect(result.kind).toBe("recorded");
    if (result.kind === "recorded") {
      expect(result.roleUsage[0]?.cost).toBeNull();
      expect(result.prevented).toEqual([]);
      expect(result.confirmed).toEqual(["f1"]);
      expect(result.escaped).toEqual([]);
    }
  });
});

describe("review regression cases", () => {
  it("replans an authenticated owner decision without a new tree or recheck", () => {
    // given: an authenticated dispute
    const submission = dispute();
    // when: the owner accepts a requirement change
    const result = evaluateCorrection(
      submission,
      port({ requirementChanged: true }),
    );
    // then: planning reopens
    expect(result.kind).toBe("replan");
  });
  it("credits one canonical group and keeps exact decimal cost", () => {
    // given: observations for a duplicate group
    const facts = {
      observations: () => ({
        firstPass: "blocked",
        corrections: 1,
        groups: [{ canonicalId: "f1", ids: ["f1", "f2"] }],
        confirmed: ["f1", "f2"],
        rejected: [],
        escaped: [{ id: "f2", independentlyObserved: true }],
        roleUsage: [
          { role: "reviewer", cost: "0.00000000000000001", durationMs: 1 },
        ],
        prevention: [
          {
            findingId: "f1",
            scenario: "s",
            before: "b",
            after: "a",
            kind: "defect",
          },
          {
            findingId: "f2",
            scenario: "s",
            before: "b",
            after: "a",
            kind: "defect",
          },
        ],
      }),
    };
    // when: summarizing the trusted observations
    const result = summarizeReview("s", facts);
    // then: the group is credited once
    expect(result.kind).toBe("recorded");
    if (result.kind === "recorded") {
      expect(result.confirmed).toEqual(["f1"]);
      expect(result.escaped).toEqual(["f1"]);
      expect(result.prevented).toHaveLength(1);
      expect(result.roleUsage[0]?.cost).toBe("0.00000000000000001");
    }
  });
});

describe("authenticated correction boundaries", () => {
  it.each(["exact", "altered", "self assignment"])(
    "authenticates %s review",
    (scenario) => {
      // given: a trusted submission and assignment
      const submission = review([]);
      const exact = {
        ...port(),
        reviewSubmissionBound: (id: string, value: unknown) =>
          id === "r1" && JSON.stringify(value) === JSON.stringify(submission),
      };
      const input =
        scenario === "altered"
          ? { ...submission, findings: [finding()] }
          : submission;
      const facts =
        scenario === "self assignment"
          ? port({
              assignment: {
                worker: "reviewer",
                reviewer: "reviewer",
                ref: "ref",
                tree: "tree",
                scope: "card",
              },
            })
          : exact;
      // when: evaluating the submission
      const result = evaluateReview(input, facts);
      // then: only the exact independent submission passes
      expect(result.kind).toBe(scenario === "exact" ? "passed" : "rejected");
    },
  );
  it.each([
    [
      "missing recheck",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        recheck: { ...value.recheck, findings: [] },
      }),
      "paused",
    ],
    [
      "duplicate response",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        responses: [...value.responses, value.responses[0]],
      }),
      "rejected",
    ],
    [
      "foreign dispute",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        responses: [{ id: "foreign", decision: "disputed", evidence: "e" }],
      }),
      "rejected",
    ],
    [
      "foreign response",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        responses: [{ id: "foreign", decision: "fixed", evidence: "e" }],
      }),
      "rejected",
    ],
    [
      "duplicate recheck",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        recheck: {
          ...value.recheck,
          findings: [...value.recheck.findings, value.recheck.findings[0]],
        },
      }),
      "rejected",
    ],
    [
      "foreign recheck",
      (value: ReturnType<typeof correction>) => ({
        ...value,
        recheck: {
          ...value.recheck,
          findings: [{ id: "foreign", decision: "resolved", evidence: "e" }],
        },
      }),
      "rejected",
    ],
  ])("handles %s", (_name, change, expected) => {
    // given: a correction with one invalid or missing item
    const submission = change(correction());
    // when: evaluating the correction
    const result = evaluateCorrection(submission, port());
    // then: it does not pass
    expect(result.kind).toBe(expected);
  });
  it("rejects correction contents that differ from the trusted submission", () => {
    // given: an authenticated correction
    const submission = correction();
    const exact = {
      ...port(),
      correctionSubmissionBound: (id: string, value: unknown) =>
        id === "c1" && JSON.stringify(value) === JSON.stringify(submission),
    };
    // when: a different worker is submitted
    const result = evaluateCorrection(
      { ...submission, worker: "forged" },
      exact,
    );
    // then: it is rejected
    expect(result.kind).toBe("rejected");
  });
  it("rejects conflicting dispositions for duplicate findings", () => {
    // given: observations for a duplicate group
    const facts = {
      observations: () => ({
        firstPass: "blocked",
        corrections: 1,
        groups: [{ canonicalId: "f1", ids: ["f1", "f2"] }],
        confirmed: ["f1"],
        rejected: ["f2"],
        escaped: [],
        roleUsage: [],
        prevention: [],
      }),
    };
    // when: summarizing the trusted observations
    const result = summarizeReview("s", facts);
    // then: conflicting dispositions are rejected
    expect(result.kind).toBe("rejected");
  });
});

it("pauses an authenticated dispute before requiring a new tree or recheck", () => {
  // given: an assigned worker disputes a required finding before editing
  const submission = dispute();
  // when: no requirement change has been accepted
  const result = evaluateCorrection(submission, port());
  // then: the owner must decide rather than receiving a rejection
  expect(result.kind).toBe("paused");
});

describe("review 3 regressions", () => {
  it("pauses missing worker decisions before requiring recheck", () => {
    // given: no worker decision or independent recheck
    const submission = {
      correctionId: "c1",
      worker: "worker",
      tree: "old",
      responses: [],
    };
    // when: the correction is evaluated
    const result = evaluateCorrection(submission, port());
    // then: it pauses for the missing decision
    expect(result.kind).toBe("paused");
  });
  it.each([
    ["risk", "defect"],
    ["defect", "risk"],
  ])(
    "pauses conflicting prevention classifications in either order: %s then %s",
    (first, second) => {
      // given: conflicting observations for a canonical group
      const observations = {
        firstPass: "blocked",
        corrections: 1,
        groups: [{ canonicalId: "f1", ids: ["f1", "f2"] }],
        confirmed: ["f1", "f2"],
        rejected: [],
        escaped: [],
        roleUsage: [],
        prevention: [
          {
            findingId: "f1",
            scenario: "s",
            before: "b",
            after: "a",
            kind: first,
          },
          {
            findingId: "f2",
            scenario: "s",
            before: "b",
            after: "a",
            kind: second,
          },
        ],
      };
      // when: observations are summarized
      const result = summarizeReview("s", { observations: () => observations });
      // then: the conflict cannot be silently resolved by ordering
      expect(result.kind).toBe("rejected");
    },
  );
  it.each(["response", "recheck"])(
    "rejects changed %s evidence against exact trusted content",
    (field) => {
      // given: an authenticated correction
      const submission = correction();
      const exact = {
        ...port(),
        correctionSubmissionBound: (id: string, value: unknown) =>
          id === "c1" && JSON.stringify(value) === JSON.stringify(submission),
      };
      const altered =
        field === "response"
          ? {
              ...submission,
              responses: [{ ...submission.responses[0], evidence: "changed" }],
            }
          : {
              ...submission,
              recheck: {
                ...submission.recheck,
                findings: [
                  { ...submission.recheck.findings[0], evidence: "changed" },
                ],
              },
            };
      // when: changed evidence is submitted
      const result = evaluateCorrection(altered, exact);
      // then: it is not authenticated
      expect(result.kind).toBe("rejected");
    },
  );
});

describe("review 4 regressions", () => {
  it("pauses when fixed responses have no recheck", () => {
    // given: a fixed finding on the new tree without a recheck
    const { recheck: _recheck, ...submission } = correction();
    // when: evaluating the correction
    const result = evaluateCorrection(submission, port());
    // then: it waits for the review
    expect(result.kind).toBe("paused");
  });
  it.each([false, true])(
    "preserves prevention sources with reversed order %s",
    (reverse) => {
      // given: two distinct observations for one finding group
      const sources = [
        {
          findingId: "f1",
          scenario: "s",
          before: "before one",
          after: "after one",
          kind: "defect",
        },
        {
          findingId: "f2",
          scenario: "s",
          before: "before two",
          after: "after two",
          kind: "defect",
        },
      ];
      const observations = {
        firstPass: "blocked",
        corrections: 1,
        groups: [{ canonicalId: "f1", ids: ["f1", "f2"] }],
        confirmed: ["f1", "f2"],
        rejected: [],
        escaped: [],
        roleUsage: [],
        prevention: reverse ? [...sources].reverse() : sources,
      };
      // when: summarizing evidence
      const result = summarizeReview("s", { observations: () => observations });
      // then: one credit retains both sources
      expect(result.kind).toBe("recorded");
      if (result.kind === "recorded") {
        expect(result.prevented).toHaveLength(1);
        expect(result.prevented[0]?.sources).toEqual(
          expect.arrayContaining(sources),
        );
      }
    },
  );
  it.each(["scenario", "before", "after"])(
    "does not credit prevention missing %s",
    (field) => {
      // given: a confirmed finding with incomplete evidence
      const evidence = {
        findingId: "f1",
        scenario: "s",
        before: "b",
        after: "a",
        kind: "risk",
        [field]: "",
      };
      const observations = {
        firstPass: "blocked",
        corrections: 1,
        confirmed: ["f1"],
        rejected: [],
        escaped: [],
        roleUsage: [],
        prevention: [evidence],
      };
      // when: summarizing evidence
      const result = summarizeReview("s", { observations: () => observations });
      // then: no prevention is credited
      expect(result.kind).toBe("recorded");
      if (result.kind === "recorded") expect(result.prevented).toEqual([]);
    },
  );
  it.each(["severity", "priority", "id"])(
    "rejects or pauses duplicate finding %s conflicts",
    (field) => {
      // given: duplicate reports with conflicting identity or classification
      const second =
        field === "severity"
          ? finding({ id: "f2", severity: "minor" })
          : field === "priority"
            ? finding({ id: "f2", priority: "should-fix" })
            : finding();
      const submission = review([finding(), second]);
      // when: evaluating the review
      const result = evaluateReview(submission, port());
      // then: it cannot pass
      expect(result.kind).toBe(field === "id" ? "rejected" : "paused");
    },
  );
  it("rejects a stale reviewed ref", () => {
    // given: review of a different ref
    const submission = { ...review([]), ref: "old" };
    // when: evaluating the review
    const result = evaluateReview(submission, port());
    // then: it is rejected
    expect(result.kind).toBe("rejected");
  });
  it("pauses a correction missing one of multiple required rechecks", () => {
    // given: two required findings and only one recheck
    const submission = {
      ...correction(),
      responses: [
        { id: "f1", decision: "fixed", evidence: "a" },
        { id: "f2", decision: "fixed", evidence: "b" },
      ],
    };
    const facts = port({
      correction: {
        worker: "worker",
        reviewer: "other",
        originalTree: "old",
        newTree: "new",
        requiredIds: ["f1", "f2"],
      },
    });
    // when: evaluating the correction
    const result = evaluateCorrection(submission, facts);
    // then: it waits for the second recheck
    expect(result.kind).toBe("paused");
  });
});
