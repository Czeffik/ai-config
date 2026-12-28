import { describe, expect, it } from "vitest";
import {
  prepareReview,
  recordReview,
} from "../../../../src/domain/review/history/rounds.js";
import { sha256 } from "./snapshot-fixture.js";
import {
  balanceAssertion,
  boundary,
  countAssertion,
  initialFindings,
  reviewer,
  scope,
  testPath,
  walletCandidates,
  walletPath,
} from "./wallet-fixture.js";

function prepareWalletCorrection(
  regression = false,
  citeAssertion = true,
  countLocation = initialFindings[1].location,
) {
  const { first, second } = walletCandidates({ regression });
  const initial = prepareReview(
    { scope, rounds: [], candidate: first },
    sha256,
  );
  expect(initial.kind).toBe("prepared");
  if (initial.kind !== "prepared") throw Error(initial.reason);
  expect(initial.packet.files).toEqual(first.files);

  const firstFindings = [
    initialFindings[0],
    { ...initialFindings[1], location: countLocation },
  ];
  const observed = recordReview(
    initial,
    reviewer(first.ref, "review-1", {
      findings: firstFindings,
      rechecks: [],
    }),
  );
  expect(observed.kind).toBe("recorded");
  if (observed.kind !== "recorded") throw Error(observed.reason);
  expect(observed.blocking).toHaveLength(2);
  const [missingBoundary, saveCount] = observed.round.findings;
  if (!missingBoundary || !saveCount)
    throw Error("Expected both Wallet findings");
  const author = {
    candidateRef: second.ref,
    attempt: { id: "author-2", role: "corrector", usageKnown: false } as const,
    responses: [
      {
        id: missingBoundary.id,
        decision: "fixed",
        evidence: "Added the absent-state guard to Wallet.open.",
      },
      {
        id: saveCount.id,
        decision: "declined",
        disputed: true,
        evidence: citeAssertion
          ? `${testPath}#successfulOpenSavesOnce contains ${countAssertion.trim()}`
          : "Already tested.",
      },
    ] as const,
  };
  const followup = prepareReview(
    {
      scope,
      rounds: [observed.round],
      candidate: second,
      author,
    },
    sha256,
  );
  expect(followup.kind).toBe("prepared");
  if (followup.kind !== "prepared") throw Error(followup.reason);
  return {
    followup,
    first,
    second,
    missingBoundary,
    saveCount,
    author,
    firstRound: observed.round,
  };
}

describe("Wallet review history", () => {
  it("verifies the boundary and accepts a reasoned contest on the corrected candidate", () => {
    // given: an initial full review and an actual correction with an explicit contest
    const { followup, first, second, missingBoundary, saveCount, author } =
      prepareWalletCorrection();
    expect(
      followup.packet.threads.map(({ origin, response }) => [
        origin.finding,
        response,
      ]),
    ).toEqual([
      [initialFindings[0], author.responses[0]],
      [initialFindings[1], author.responses[1]],
    ]);
    expect(followup.packet.delta).toEqual(second.delta);
    expect(followup.packet.delta[0]?.before).toBe(first.files[walletPath]);
    expect(followup.packet.delta[0]?.after).toContain(boundary);
    expect(followup.packet.check).toEqual(second.check);

    // when: a fresh reviewer verifies the guard and checks the existing test directly
    const result = recordReview(
      followup,
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [
          {
            id: missingBoundary.id,
            decision: "resolved",
            reason: "The absent-state guard now precedes the return.",
            evidence: { path: walletPath, excerpt: boundary },
          },
          {
            id: saveCount.id,
            decision: "resolved",
            reason:
              "The successfulOpenSavesOnce method checks exactly one call.",
            evidence: { path: testPath, excerpt: countAssertion },
          },
        ],
      }),
    );

    // then: both original objections have reasoned, current dispositions
    expect(result).toMatchObject({
      kind: "recorded",
      blocking: [],
      round: {
        candidateRef: second.ref,
        findings: [],
        rechecks: [
          { id: missingBoundary.id, decision: "resolved" },
          {
            id: saveCount.id,
            decision: "resolved",
            evidence: { path: testPath, excerpt: countAssertion },
          },
        ],
      },
    });
  });

  it("accepts a source finding contested with a specifically cited test assertion", () => {
    // given: the reviewer located the count concern in source and the author cited the test
    const { followup, second, missingBoundary, saveCount } =
      prepareWalletCorrection(false, true, walletPath + "#open");

    // when: the independent reviewer verifies the evidence at the referenced test path
    const result = recordReview(
      followup,
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [
          {
            id: missingBoundary.id,
            decision: "resolved",
            reason: "The guard now rejects absent state.",
            evidence: { path: walletPath, excerpt: boundary },
          },
          {
            id: saveCount.id,
            decision: "resolved",
            reason:
              "The successfulOpenSavesOnce method checks the questioned save count.",
            evidence: { path: testPath, excerpt: countAssertion },
          },
        ],
      }),
    );

    // then: a valid citation can establish the test evidence even for a source location
    expect(result).toMatchObject({ kind: "recorded", blocking: [] });
  });

  it("keeps a contested count open when the reply does not substantiate it", () => {
    // given: a correction and a contest without a concrete test citation
    const { followup, second, missingBoundary, saveCount } =
      prepareWalletCorrection(false, false);

    // when: the independent reviewer cannot substantiate the count claim
    const result = recordReview(
      followup,
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [
          {
            id: missingBoundary.id,
            decision: "resolved",
            reason: "The new guard rejects absent state.",
            evidence: { path: walletPath, excerpt: boundary },
          },
          {
            id: saveCount.id,
            decision: "reopened",
            reason:
              "The reply does not identify a checked method or assertion for this scenario.",
          },
        ],
      }),
    );

    // then: the previously contested finding still blocks at its original priority
    expect(result).toMatchObject({
      kind: "recorded",
      blocking: [{ id: saveCount.id, finding: { priority: "should-fix" } }],
    });
  });

  it.each([
    {
      case: "generic assent with a brace from production code",
      reason: "ok",
      citeAssertion: false,
      evidence: { path: walletPath, excerpt: "{" },
    },
    {
      case: "generic assent with the exact test assertion",
      reason: "ok",
      citeAssertion: false,
      evidence: { path: testPath, excerpt: countAssertion },
    },
    {
      case: "a partial quote from the test",
      reason: "The test checks the save count.",
      citeAssertion: true,
      evidence: { path: testPath, excerpt: countAssertion.slice(0, -1) },
    },
    {
      case: "a complete line from a path outside the dispute",
      reason: "The candidate returns the state.",
      citeAssertion: false,
      evidence: { path: walletPath, excerpt: "    return opened;" },
    },
    {
      case: "a bare repetition of the quoted assertion",
      reason: countAssertion.trim(),
      citeAssertion: true,
      evidence: { path: testPath, excerpt: countAssertion },
    },
  ])(
    "refuses $case as grounds to accept a contest",
    ({ reason, evidence, citeAssertion }) => {
      // given: a save-count dispute and the author reply for this scenario
      const { followup, second, missingBoundary, saveCount } =
        prepareWalletCorrection(false, citeAssertion);

      // when: the independent reviewer tries to accept the contest
      const result = recordReview(
        followup,
        reviewer(second.ref, "review-2", {
          findings: [],
          rechecks: [
            {
              id: missingBoundary.id,
              decision: "resolved",
              reason: "The guard now rejects absent state.",
              evidence: { path: walletPath, excerpt: boundary },
            },
            { id: saveCount.id, decision: "resolved", reason, evidence },
          ],
        }),
      );

      // then: a current candidate reference cannot substitute for specific contest evidence
      expect(result).toEqual({
        kind: "refused",
        reason: "unverified-resolution",
      });
    },
  );

  it.each([false, true])(
    "refuses a balance assertion for the disputed save count (author cites the count: %s)",
    (citeAssertion) => {
      // given: a save-count dispute with either no citation or a specific count citation
      const { followup, second, missingBoundary, saveCount } =
        prepareWalletCorrection(false, citeAssertion);

      // when: the independent reviewer uses a different assertion from the same test
      const result = recordReview(
        followup,
        reviewer(second.ref, "review-2", {
          findings: [],
          rechecks: [
            {
              id: missingBoundary.id,
              decision: "resolved",
              reason: "The guard now rejects absent state.",
              evidence: { path: walletPath, excerpt: boundary },
            },
            {
              id: saveCount.id,
              decision: "resolved",
              reason: `ok ${balanceAssertion.trim()}`,
              evidence: { path: testPath, excerpt: balanceAssertion },
            },
          ],
        }),
      );

      // then: a verified line in the same file cannot substitute for the author's citation
      expect(result).toEqual({
        kind: "refused",
        reason: "unverified-resolution",
      });
    },
  );

  it("keeps a newly broken balance assertion separate from the original findings", () => {
    // given: one extra changed line makes the existing balance assertion fail
    const { followup, second, missingBoundary, saveCount } =
      prepareWalletCorrection(true);
    expect(followup.packet.delta[0]?.after).toContain(
      "opened = opened.withBalance(1);",
    );
    expect(followup.packet.check).toMatchObject({
      passed: false,
      output: expect.stringContaining("expected balance 0"),
    });
    expect(second.files[testPath]).toContain(balanceAssertion);

    // when: the independent reviewer documents the failure and covers both earlier IDs
    const result = recordReview(
      followup,
      reviewer(second.ref, "review-2", {
        findings: [
          {
            priority: "must-fix",
            location: testPath + "#successfulOpenSavesOnce",
            issue: "Successful open now sets the balance to 1.",
            fix: "Keep the original balance on successful open.",
          },
        ],
        rechecks: [
          {
            id: missingBoundary.id,
            decision: "reopened",
            reason: "The guard is present but the candidate check failed.",
          },
          {
            id: saveCount.id,
            decision: "resolved",
            reason:
              "The method still checks precisely one save on successful open.",
            evidence: { path: testPath, excerpt: countAssertion },
          },
        ],
      }),
    );

    // then: the new finding has its own identity and a current failed check
    expect(result).toMatchObject({
      kind: "recorded",
      blocking: [
        { id: missingBoundary.id },
        { finding: { issue: "Successful open now sets the balance to 1." } },
      ],
      round: {
        check: { passed: false },
        findings: [{ id: expect.any(String) }],
      },
    });
    if (result.kind !== "recorded") throw Error(result.reason);
    expect([missingBoundary.id, saveCount.id]).not.toContain(
      result.round.findings[0]?.id,
    );
  });

  it("refuses absent, duplicate, foreign, or stale follow-up coverage", () => {
    // given: a corrected candidate with two prior material obligations
    const { followup, second, missingBoundary, saveCount } =
      prepareWalletCorrection();
    const boundaryRecheck = {
      id: missingBoundary.id,
      decision: "reopened",
      reason: "The missing boundary remains material.",
    } as const;
    const disputedRecheck = {
      id: saveCount.id,
      decision: "reopened",
      reason: "The count needs current evidence.",
    } as const;

    // when: a follow-up report omits an ID, repeats one, substitutes a foreign ID, or targets the original candidate
    const attempts = [
      reviewer(second.ref, "review-2", { findings: [], rechecks: [] }),
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [boundaryRecheck, boundaryRecheck],
      }),
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [boundaryRecheck, { ...disputedRecheck, id: "foreign" }],
      }),
      reviewer("wallet-1", "review-2", {
        findings: [],
        rechecks: [boundaryRecheck, disputedRecheck],
      }),
    ];

    // then: no incomplete or stale report yields a recorded round
    expect(attempts.map((report) => recordReview(followup, report))).toEqual([
      { kind: "refused", reason: "missing-recheck" },
      { kind: "refused", reason: "duplicate-recheck" },
      { kind: "refused", reason: "foreign-recheck" },
      { kind: "refused", reason: "review-candidate-mismatch" },
    ]);
  });

  it("refuses a resolution based on a quotation absent from the current candidate", () => {
    // given: a prior guard finding and a current candidate with a different guard
    const { followup, second, missingBoundary } = prepareWalletCorrection();

    // when: the reviewer claims that an absent guard proves the fix
    const result = recordReview(
      followup,
      reviewer(second.ref, "review-2", {
        findings: [],
        rechecks: [
          {
            id: missingBoundary.id,
            decision: "resolved",
            reason: "The guard now rejects absent state.",
            evidence: {
              path: walletPath,
              excerpt: "throw new IllegalArgumentException();",
            },
          },
        ],
      }),
    );

    // then: a reason cannot substitute for current candidate evidence
    expect(result).toEqual({
      kind: "refused",
      reason: "unverified-resolution",
    });
  });

  it("refuses to resolve a required fix when the author did not edit the candidate", () => {
    // given: a fixed reply alongside an unchanged Wallet candidate
    const { first, firstRound, missingBoundary, saveCount, author } =
      prepareWalletCorrection();
    const followup = prepareReview(
      {
        scope,
        rounds: [firstRound],
        candidate: { ...first, parentRef: first.ref },
        author: { ...author, candidateRef: first.ref },
      },
      sha256,
    );
    if (followup.kind !== "prepared") throw Error(followup.reason);

    // when: a reviewer attempts to discharge the guard finding with unchanged source
    const result = recordReview(
      followup,
      reviewer(first.ref, "review-2", {
        findings: [],
        rechecks: [
          {
            id: missingBoundary.id,
            decision: "resolved",
            reason: "The state is returned by open.",
            evidence: { path: walletPath, excerpt: "return opened;" },
          },
          {
            id: saveCount.id,
            decision: "resolved",
            reason: "Successful open still checks precisely one save.",
            evidence: { path: testPath, excerpt: countAssertion },
          },
        ],
      }),
    );

    // then: exact evidence of unchanged source does not establish a required edit
    expect(result).toEqual({
      kind: "refused",
      reason: "unverified-resolution",
    });
  });
});
