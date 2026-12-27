export function draftReviewVector() {
  const scope = {
    planRef: `sha256:${"1".repeat(64)}`,
    profileDigest: `sha256:${"2".repeat(64)}`,
    questionsDigest: `sha256:${"c".repeat(64)}`,
    guidanceDigest: `sha256:${"3".repeat(64)}`,
    projectionDigest: `sha256:${"4".repeat(64)}`,
  };
  const request = {
    version: 2,
    kind: "draft-review-request",
    role: "reviewer",
    accountId: "account-1",
    runId: "run-1",
    repository: "/work/target",
    baseline: "5".repeat(40),
    revision: 1,
    expectedVersion: 3,
    ownerId: "owner-1",
    authorId: "planner-1",
    authorThreadId: "planning-thread-1",
    reviewerId: "reviewer-1",
    assignmentId: "assignment-1",
    attemptId: "attempt-1",
    reservationId: "reservation-1",
    policyVersion: "review-policy-2",
    issuerId: "local-review-issuer-1",
    packageDigest: `sha256:${"6".repeat(64)}`,
    budgetPolicyDigest: `sha256:${"7".repeat(64)}`,
    reservedAt: "2026-12-27T12:00:00Z",
    scope,
  } as const;
  const finding = {
    id: "finding-1",
    severity: "minor",
    priority: "nice-to-have",
    location: "Verification section",
    rule: "Keep the source of each decision visible.",
    trigger: "A future revision copies the example.",
    impact: "The source of the example may be harder to identify.",
    evidence: "The sample in the verification section omits its source.",
    resolution: "Link the sample to the governing test case.",
  } as const;
  const result = {
    version: 2,
    kind: "draft-review-result",
    scope,
    findings: [finding],
    verdict: "pass",
  } as const;
  const observation = {
    attemptId: request.attemptId,
    invocationId: "invocation-1",
    threadId: "review-thread-1",
  };
  const provenance = {
    version: 2,
    kind: "draft-review-provenance",
    request,
    threadId: observation.threadId,
    invocationId: observation.invocationId,
    ledgerEntryId: "review-ledger-1",
    launchedAt: "2026-12-27T12:00:01Z",
    recordedAt: "2026-12-27T12:00:04Z",
    outputDigest: `sha256:${"8".repeat(64)}`,
    stop: {
      ...observation,
      status: "stopped",
      exitCode: 0,
      observedAt: "2026-12-27T12:00:02Z",
      evidenceDigest: `sha256:${"9".repeat(64)}`,
    },
    charge: {
      ...observation,
      accountId: request.accountId,
      reservationId: request.reservationId,
      status: "settled",
      category: "plan-review",
      amountUsd: "0.000123456",
      sourceId: "pricing-source-1",
      pricingDigest: `sha256:${"a".repeat(64)}`,
      evidenceDigest: `sha256:${"b".repeat(64)}`,
      observedAt: "2026-12-27T12:00:03Z",
    },
  } as const;
  const receipt = {
    version: 2,
    kind: "draft-review-receipt",
    id: "receipt-1",
    result,
    provenance,
  } as const;
  const facts = {
    receiptId: receipt.id,
    currentRequest: request,
    verifiedProvenance: provenance,
    verifiedResult: result,
  };
  return { request, finding, result, provenance, receipt, facts };
}
