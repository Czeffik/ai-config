import { describe, expect, it } from "vitest";
import {
  prepareReview,
  projectPolicyRound,
  recordReview,
  type CandidateEvidence,
  type ReviewRound,
} from "../../../../src/domain/review/history/rounds.js";
import { sha256 } from "./snapshot-fixture.js";
import {
  boundary,
  initialFindings,
  reviewer,
  scope,
  walletCandidates,
  walletPath,
} from "./wallet-fixture.js";

function prepare(
  candidate: CandidateEvidence,
  rounds: readonly ReviewRound[],
  author?: unknown,
) {
  const result = prepareReview(
    {
      scope,
      rounds,
      candidate,
      ...(author ? { author } : {}),
    },
    sha256,
  );
  if (result.kind !== "prepared") throw Error(result.reason);
  return result;
}

const firstObjection = {
  ...initialFindings[0],
  id: "policy-A",
  duplicateKey: "boundary",
};
const secondObjection = {
  priority: "should-fix",
  location: walletPath,
  issue: "No audit event.",
  fix: "Emit the audit event.",
  id: "policy-B",
  duplicateKey: "audit",
} as const;
const reopened = (id: string) => ({
  id,
  decision: "reopened" as const,
  reason: "The behavior still has the defect.",
});
const resolved = (id: string, excerpt: string) => ({
  id,
  decision: "resolved" as const,
  reason: "The source now has the required behavior.",
  evidence: { path: walletPath, excerpt },
});

function twoRounds() {
  const { first, second } = walletCandidates();
  const firstResult = recordReview(
    prepare(first, []),
    reviewer(first.ref, "review-1", {
      findings: [firstObjection],
      rechecks: [],
    }),
  );
  if (firstResult.kind !== "recorded") throw Error(firstResult.reason);
  const a = firstResult.round.findings[0]!;
  const secondResult = recordReview(
    prepare(second, [firstResult.round]),
    reviewer(second.ref, "review-2", {
      findings: [secondObjection],
      rechecks: [resolved(a.id, boundary)],
    }),
  );
  if (secondResult.kind !== "recorded") throw Error(secondResult.reason);
  return {
    first,
    second,
    rounds: [firstResult.round, secondResult.round],
    a,
    b: secondResult.round.findings[0]!,
  };
}

describe("review history continuity", () => {
  it.each([true, false])(
    "reviews both earlier obligations on candidate three, regression=%s",
    (regression) => {
      // given: A was resolved on the second candidate, where the reviewer first raised B
      const { first, second, rounds, a, b } = twoRounds();
      const base = (
        regression ? first.files[walletPath] : second.files[walletPath]
      )!;
      const content = base.replace(
        "    return opened;",
        "    audit.opened();\n    return opened;",
      );
      const third = {
        ...second,
        ref: "wallet-3",
        parentRef: second.ref,
        files: { ...second.files, [walletPath]: content },
        delta: [
          {
            path: walletPath,
            before: second.files[walletPath]!,
            after: content,
          },
        ],
        check: {
          candidateRef: "wallet-3",
          passed: true,
          output: "Both assertions passed.",
        },
      };
      const prepared = prepare(third, rounds);
      const checkedA = regression ? reopened(a.id) : resolved(a.id, boundary);
      const checkedB = resolved(b.id, "    audit.opened();");

      // when: A is omitted, its former review is replayed, or both are checked on the current candidate
      const missing = recordReview(
        prepared,
        reviewer(third.ref, "review-3", { findings: [], rechecks: [checkedB] }),
      );
      const stale = recordReview(
        prepared,
        reviewer(second.ref, "review-3", {
          findings: [],
          rechecks: [checkedA, checkedB],
        }),
      );
      const current = recordReview(
        prepared,
        reviewer(third.ref, "review-3", {
          findings: [],
          rechecks: [checkedA, checkedB],
        }),
      );

      // then: only current evidence can close a thread and reopening follows the original priority
      expect(missing).toEqual({ kind: "refused", reason: "missing-recheck" });
      expect(stale).toEqual({
        kind: "refused",
        reason: "review-candidate-mismatch",
      });
      expect(current).toMatchObject({
        kind: "recorded",
        blocking: regression
          ? [{ id: a.id, finding: { priority: "must-fix" } }]
          : [],
      });
    },
  );

  it("retains duplicate source reports independently of their order and never merges by location", () => {
    // given: a duplicate at the same location and another defect at that location
    const { first, second } = walletCandidates();
    const duplicate = { ...firstObjection, id: "alternate-A" };
    const outcomes = [
      [firstObjection, duplicate, secondObjection],
      [secondObjection, duplicate, firstObjection],
    ].map((findings) =>
      recordReview(
        prepare(first, []),
        reviewer(first.ref, "review-1", { findings, rechecks: [] }),
      ),
    );

    // when/then: each recorded round keeps every source report, each obligation appears once
    for (const result of outcomes) {
      if (result.kind !== "recorded") throw Error(result.reason);
      expect(result.round.findings).toHaveLength(3);
      expect(
        new Set(result.round.findings.map(({ reportId }) => reportId)).size,
      ).toBe(3);
      expect(new Set(result.round.findings.map(({ id }) => id)).size).toBe(2);
      expect(result.blocking).toHaveLength(2);
      const next = prepare(second, [result.round]);
      expect(
        next.packet.threads.map(({ origin }) => origin.finding.issue).sort(),
      ).toEqual([firstObjection.issue, secondObjection.issue].sort());
      expect(
        next.packet.threads.every(({ response }) => response === null),
      ).toBe(true);
    }
  });

  it("rejects contradictory aliases and preserves explicitly supplied policy fields and legacy disputes", () => {
    // given: rich, independent reports and an advisory-only finding
    const { first, second } = walletCandidates();
    const detail = {
      severity: "major",
      kind: "risk" as const,
      milestone: scope.milestone,
      rule: "Guard storage state.",
      trigger: "State is absent.",
      impact: "The operation escapes invalid.",
      evidence: "Return follows lookup without a guard.",
      verification: "Inspect Wallet.open.",
    };
    const advisory = {
      priority: "nice-to-have" as const,
      location: walletPath,
      issue: "The variable name is terse.",
      fix: "Use a longer name.",
      id: "cosmetic",
    };
    const initial = prepare(first, []);
    const conflicting = recordReview(
      initial,
      reviewer(first.ref, "review-1", {
        findings: [
          firstObjection,
          { ...secondObjection, id: firstObjection.id },
        ],
        rechecks: [],
      }),
    );

    // when: the correction has a legacy dispute and an explicit cosmetic rejection
    const result = recordReview(
      initial,
      reviewer(first.ref, "review-1", {
        findings: [{ ...firstObjection, ...detail }, advisory],
        rechecks: [],
      }),
    );
    if (result.kind !== "recorded") throw Error(result.reason);
    const followup = prepare(second, [result.round], {
      candidateRef: second.ref,
      summary: "Documented the evidence and declined the rename.",
      attempt: {
        id: "author-2",
        role: "corrector",
        usageKnown: false,
        status: "completed",
      },
      responses: [
        {
          id: "policy-A",
          decision: "disputed",
          evidence: "The observation needs a decision.",
          risk: "Absent state.",
          trigger: "Uninitialized wallet.",
        },
        {
          id: "cosmetic",
          decision: "declined",
          evidence: "Naming is unchanged for readability.",
        },
      ],
    });
    const recorded = recordReview(
      followup,
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [reopened("policy-A")],
      }),
    );

    // then: only the material objection blocks and the mapping retains reasons and aliases
    expect(conflicting).toEqual({
      kind: "refused",
      reason: "conflicting-finding-alias",
    });
    expect(projectPolicyRound(result.round)).toMatchObject({
      version: 1,
      phase: "code",
      round: 1,
      candidateRef: first.ref,
      findings: [
        { id: "policy-A", duplicateKey: "boundary", ...detail },
        { id: "cosmetic" },
      ],
    });
    if (recorded.kind !== "recorded") throw Error(recorded.reason);
    expect(recorded.blocking).toHaveLength(1);
    expect(projectPolicyRound(recorded.round)).toMatchObject({
      responses: [
        {
          id: expect.any(String),
          decision: "declined",
          disputed: true,
          legacyDecision: "disputed",
          risk: "Absent state.",
          trigger: "Uninitialized wallet.",
        },
        {
          id: expect.any(String),
          decision: "declined",
          evidence: "Naming is unchanged for readability.",
        },
      ],
      rechecks: [{ id: expect.any(String), decision: "reopened" }],
      attempts: {
        "author-2": {
          role: "corrector",
          status: "completed",
          usageKnown: false,
          requested: null,
          observed: null,
        },
        "review-2": { role: "codeReviewer", status: null, usageKnown: false },
      },
    });
  });

  it("refuses a replayed attempt or a review observation from the author role", () => {
    // given: two rounds and a candidate bound to the second review
    const { second, rounds, a, b } = twoRounds();
    const third = {
      ...second,
      ref: "wallet-3",
      parentRef: second.ref,
      delta: [],
      check: { candidateRef: "wallet-3", passed: true, output: "Passed." },
    };
    const prepared = prepare(third, rounds);
    const report = reviewer(third.ref, "review-3", {
      findings: [],
      rechecks: [reopened(a.id), reopened(b.id)],
    });

    // when/then: the subject can match even though the wrong actor supplied it
    for (const attempt of [
      { id: "review-2", role: "codeReviewer" },
      { id: "author-3", role: "corrector" },
    ]) {
      expect(
        recordReview(prepared, {
          ...report,
          attempt: { ...attempt, usageKnown: false },
        }),
      ).toEqual({ kind: "refused", reason: "review-attempt-not-independent" });
    }
  });
  it("checks a new alias report against every earlier origin and preserves its first classification", () => {
    // given: A is initially unclassified and given a severity in a later report
    const { first, second } = walletCandidates();
    const firstReport = recordReview(
      prepare(first, []),
      reviewer(first.ref, "review-1", {
        findings: [firstObjection],
        rechecks: [],
      }),
    );
    if (firstReport.kind !== "recorded") throw Error(firstReport.reason);
    const origin = firstReport.round.findings[0]!;
    const secondReport = recordReview(
      prepare(second, [firstReport.round]),
      reviewer(second.ref, "review-2", {
        findings: [{ ...firstObjection, severity: "major" }],
        rechecks: [reopened(origin.id)],
      }),
    );
    if (secondReport.kind !== "recorded") throw Error(secondReport.reason);
    const third = {
      ...second,
      ref: "wallet-3",
      parentRef: second.ref,
      delta: [],
      check: { candidateRef: "wallet-3", passed: true, output: "Passed." },
    };

    // when: A's declared alias is reused with conflicting severity
    const conflicting = recordReview(
      prepare(third, [firstReport.round, secondReport.round]),
      reviewer(third.ref, "review-3", {
        findings: [{ ...firstObjection, severity: "minor" }],
        rechecks: [reopened(origin.id)],
      }),
    );

    // then: an unknown first severity cannot hide the contradictory later origin
    expect(conflicting).toEqual({
      kind: "refused",
      reason: "conflicting-finding-alias",
    });
  });

  it("records the follow-up wire format with null evidence and preserves an unanswered finding", () => {
    // given: a prior unresolved finding and independent evidence about the exact next candidate
    const { first, second } = walletCandidates();
    const firstRound = recordReview(
      prepare(first, []),
      reviewer(first.ref, "review-1", {
        findings: [firstObjection],
        rechecks: [],
      }),
    );
    if (firstRound.kind !== "recorded") throw Error(firstRound.reason);
    const prepared = prepare(second, [firstRound.round]);

    // when: the independent reviewer reports an unresolved decision without a quotation
    const recorded = recordReview(prepared, {
      candidateRef: second.ref,
      attempt: { id: "review-2", role: "codeReviewer", usageKnown: null },
      findings: [],
      rechecks: [
        {
          id: "policy-A",
          decision: "decision-requested",
          reason: "The behavior still needs a decision.",
          evidence: null,
        },
      ],
    });

    // then: the response remains absent and an operator decision still blocks
    expect(recorded).toMatchObject({
      kind: "recorded",
      blocking: [{ finding: { id: "policy-A" } }],
      round: {
        responses: [],
        rechecks: [{ sourceId: "policy-A", decision: "decision-requested" }],
      },
    });
  });
  it("verifies a retained fix after an unrelated failure prevented its earlier resolution", () => {
    // given: A is fixed in candidate two, but B fails that candidate's check
    const { first } = walletCandidates();
    const { second } = walletCandidates({ regression: true });
    const firstReport = recordReview(
      prepare(first, []),
      reviewer(first.ref, "review-1", {
        findings: [firstObjection],
        rechecks: [],
      }),
    );
    if (firstReport.kind !== "recorded") throw Error(firstReport.reason);
    const a = firstReport.round.findings[0]!;
    const balanceIssue = {
      ...secondObjection,
      issue: "Successful open resets the balance.",
      fix: "Keep the original balance.",
    };
    const secondReport = recordReview(
      prepare(second, [firstReport.round]),
      reviewer(second.ref, "review-2", {
        findings: [balanceIssue],
        rechecks: [reopened(a.id)],
      }),
    );
    if (secondReport.kind !== "recorded") throw Error(secondReport.reason);
    const b = secondReport.round.findings[0]!;
    const { second: corrected } = walletCandidates();
    const third = {
      ...corrected,
      ref: "wallet-3",
      parentRef: second.ref,
      delta: [
        {
          path: walletPath,
          before: second.files[walletPath]!,
          after: corrected.files[walletPath]!,
        },
      ],
      check: {
        candidateRef: "wallet-3",
        passed: true,
        output: "Both assertions passed.",
      },
    };

    // when: A's guard remains, B's invalid balance assignment is removed and both receive current rechecks
    const current = recordReview(
      prepare(third, [firstReport.round, secondReport.round]),
      reviewer(third.ref, "review-3", {
        findings: [],
        rechecks: [
          resolved(a.id, boundary),
          {
            ...resolved(b.id, "    return opened;"),
            reason:
              "Open returns the stored state without modifying its balance.",
          },
        ],
      }),
    );

    // then: fresh checks and independent evidence close both obligations
    expect(current).toMatchObject({ kind: "recorded", blocking: [] });
  });

  it.each([
    { duplicate: false, quoted: false },
    { duplicate: true, quoted: false },
    { duplicate: true, quoted: true },
  ])(
    "rejects a saved resolution that cannot be replayed (duplicate=$duplicate, evidence=$quoted)",
    ({ duplicate, quoted }) => {
      // given: a prior unresolved finding and an actual next review
      const { first, second } = walletCandidates();
      const initial = recordReview(
        prepare(first, []),
        reviewer(first.ref, "review-1", {
          findings: [firstObjection],
          rechecks: [],
        }),
      );
      if (initial.kind !== "recorded") throw Error(initial.reason);
      const origin = initial.round.findings[0]!;
      const next = recordReview(
        prepare(second, [initial.round]),
        reviewer(second.ref, "review-2", {
          findings: duplicate ? [firstObjection] : [],
          rechecks: [reopened(origin.id)],
        }),
      );
      if (next.kind !== "recorded") throw Error(next.reason);
      const changed = quoted
        ? resolved(origin.id, boundary)
        : { ...reopened(origin.id), decision: "resolved" as const };
      const third = {
        ...second,
        ref: "wallet-3",
        parentRef: second.ref,
        delta: [],
        check: { candidateRef: "wallet-3", passed: true, output: "Passed." },
      };

      // when: a stored disposition is replaced by a contradictory or unsupported resolution
      const result = prepareReview(
        {
          scope,
          candidate: third,
          rounds: [initial.round, { ...next.round, rechecks: [changed] }],
        },
        sha256,
      );

      // then: the modified history cannot supply a follow-up
      expect(result).toEqual({ kind: "refused", reason: "invalid-history" });
    },
  );

  it("refuses to resolve a required change after the candidate returns to its original source", () => {
    // given: A is still open after an intermediate edit
    const { first, second } = walletCandidates();
    const initial = recordReview(
      prepare(first, []),
      reviewer(first.ref, "review-1", {
        findings: [firstObjection],
        rechecks: [],
      }),
    );
    if (initial.kind !== "recorded") throw Error(initial.reason);
    const origin = initial.round.findings[0]!;
    const next = recordReview(
      prepare(second, [initial.round]),
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [reopened(origin.id)],
      }),
    );
    if (next.kind !== "recorded") throw Error(next.reason);
    const reverted = {
      ...first,
      ref: "wallet-3",
      parentRef: second.ref,
      delta: [
        {
          path: walletPath,
          before: second.files[walletPath]!,
          after: first.files[walletPath]!,
        },
      ],
      check: { candidateRef: "wallet-3", passed: true, output: "Passed." },
    };

    // when: a reviewer cites a line from the restored original candidate
    const result = recordReview(
      prepare(reverted, [initial.round, next.round]),
      reviewer(reverted.ref, "review-3", {
        findings: [],
        rechecks: [resolved(origin.id, "    return opened;")],
      }),
    );

    // then: a passing check and a revert do not establish the required change
    expect(result).toEqual({
      kind: "refused",
      reason: "unverified-resolution",
    });
  });
});
