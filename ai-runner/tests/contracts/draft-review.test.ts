import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  draftReviewProvenance,
  draftReviewReceipt,
  draftReviewReceiptMatches,
  draftReviewRequest,
  draftReviewResult,
} from "../../src/domain/plans/draft-review.js";
import { draftReviewVector } from "../fixtures/draft-review.js";

describe("preapproval plan review evidence", () => {
  it("round-trips the independently stopped, charged, and recorded review", () => {
    const { request, result, provenance, receipt, facts } = draftReviewVector();
    expect(draftReviewRequest.parse(request)).toEqual(request);
    expect(draftReviewResult.parse(result)).toEqual(result);
    expect(draftReviewProvenance.parse(provenance)).toEqual(provenance);
    expect(
      draftReviewReceipt.parse(JSON.parse(JSON.stringify(receipt))),
    ).toEqual(receipt);
    expect(draftReviewReceiptMatches(receipt, facts)).toBe(true);
  });

  it("publishes a closed structured schema for model output", () => {
    expect(z.toJSONSchema(draftReviewResult, { io: "input" })).toMatchObject({
      type: "object",
      required: ["version", "kind", "scope", "verdict", "findings"],
      additionalProperties: false,
      properties: {
        scope: { additionalProperties: false },
        findings: { type: "array", items: { additionalProperties: false } },
      },
    });
  });

  it("matches the same meaning after reordering JSON object keys", () => {
    const { receipt, facts } = draftReviewVector();
    const { result, provenance, ...receiptFields } = receipt;
    const { scope, ...requestFields } = provenance.request;
    const { findings, ...resultFields } = result;
    expect(
      draftReviewReceiptMatches(
        {
          result: { findings, ...resultFields },
          provenance: { ...provenance, request: { scope, ...requestFields } },
          ...receiptFields,
        },
        facts,
      ),
    ).toBe(true);
  });

  it("deeply freezes the parsed snapshot, including advisory findings", () => {
    const { receipt } = draftReviewVector();
    const parsed = draftReviewReceipt.parse(receipt);
    expect(parsed.result.findings).toEqual(receipt.result.findings);
    for (const value of [
      parsed,
      parsed.result,
      parsed.result.findings,
      parsed.result.findings[0],
      parsed.provenance,
      parsed.provenance.request,
      parsed.provenance.request.scope,
      parsed.provenance.stop,
      parsed.provenance.charge,
    ])
      expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(receipt.provenance.charge)).toBe(false);
  });

  it("rejects an absent attestation and a bare pass claim", () => {
    const { receipt, facts } = draftReviewVector();
    expect(draftReviewReceipt.safeParse(receipt).success).toBe(true);
    expect(draftReviewReceiptMatches(receipt, null)).toBe(false);
    expect(draftReviewReceiptMatches({ passed: true }, facts)).toBe(false);
    expect(
      draftReviewReceiptMatches({ ...receipt, id: "forgery" }, facts),
    ).toBe(false);
  });

  it.each([
    ["accountId", "different-account"],
    ["runId", "different-run"],
    ["repository", "/work/other"],
    ["baseline", "a".repeat(40)],
    ["revision", 2],
    ["expectedVersion", 4],
    ["ownerId", "other-owner"],
    ["authorId", "other-author"],
    ["authorThreadId", "other-author-thread"],
    ["reviewerId", "other-reviewer"],
    ["assignmentId", "other-assignment"],
    ["attemptId", "other-attempt"],
    ["reservationId", "other-reservation"],
    ["policyVersion", "other-policy"],
    ["packageDigest", `sha256:${"c".repeat(64)}`],
    ["issuerId", "other-issuer"],
    ["budgetPolicyDigest", `sha256:${"d".repeat(64)}`],
    ["reservedAt", "2026-12-27T11:59:59Z"],
  ])("rejects stale or substituted %s", (field, changed) => {
    const { request, receipt, facts } = draftReviewVector();
    const currentRequest = { ...request, [field]: changed };
    expect(draftReviewRequest.safeParse(currentRequest).success).toBe(true);
    expect(
      draftReviewReceiptMatches(receipt, { ...facts, currentRequest }),
    ).toBe(false);
  });

  it.each([
    "planRef",
    "profileDigest",
    "questionsDigest",
    "guidanceDigest",
    "projectionDigest",
  ])("rejects a changed %s in the review scope", (field) => {
    const { request, result, receipt, facts } = draftReviewVector();
    const scope = { ...request.scope, [field]: `sha256:${"e".repeat(64)}` };
    expect(
      draftReviewReceipt.safeParse({
        ...receipt,
        result: { ...result, scope },
      }).success,
    ).toBe(false);
    expect(
      draftReviewReceiptMatches(receipt, {
        ...facts,
        currentRequest: { ...request, scope },
      }),
    ).toBe(false);
  });

  it("rejects a request or result without the planning question digest", () => {
    const { request, result } = draftReviewVector();
    const { questionsDigest: _digest, ...scope } = request.scope;
    expect(draftReviewRequest.safeParse({ ...request, scope }).success).toBe(
      false,
    );
    expect(draftReviewResult.safeParse({ ...result, scope }).success).toBe(
      false,
    );
  });

  it.each([
    ["version", 1],
    ["version", 3],
    ["role", "implementer"],
    ["role", "planner"],
    ["kind", "execution"],
    ["reviewerId", "planner-1"],
    ["reviewerId", " reviewer-1"],
    ["authorId", " "],
    ["expectedVersion", -1],
    ["packageDigest", "6".repeat(64)],
    ["credential", "placeholder"],
    ["accountId", `sk-proj-${"x".repeat(24)}`],
  ])("rejects an invalid draft request field %s = %s", (field, changed) => {
    const { request } = draftReviewVector();
    expect(
      draftReviewRequest.safeParse({ ...request, [field]: changed }).success,
    ).toBe(false);
  });

  it("rejects unknown fields in the structured output and evidence", () => {
    const { result, finding, provenance, receipt } = draftReviewVector();
    expect(
      draftReviewResult.safeParse({ ...result, reviewerId: "reviewer-1" })
        .success,
    ).toBe(false);
    expect(
      draftReviewResult.safeParse({
        ...result,
        findings: [{ ...finding, token: "placeholder" }],
      }).success,
    ).toBe(false);
    expect(
      draftReviewResult.safeParse({
        ...result,
        findings: [{ ...finding, evidence: "password=not-for-evidence" }],
      }).success,
    ).toBe(false);
    expect(
      draftReviewProvenance.safeParse({
        ...provenance,
        stop: { ...provenance.stop, extra: true },
      }).success,
    ).toBe(false);
    expect(
      draftReviewReceipt.safeParse({ ...receipt, approved: true }).success,
    ).toBe(false);
  });

  it("keeps credential-like field names out of rejected receipt diagnostics", () => {
    const { receipt } = draftReviewVector();
    const key = `github_pat_${"x".repeat(24)}`;
    const parsed = draftReviewReceipt.safeParse({
      ...receipt,
      provenance: {
        ...receipt.provenance,
        stop: { ...receipt.provenance.stop, [key]: true },
      },
    });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).not.toContain(key);
  });

  it("accepts an explicit empty finding list and rejects missing or duplicate findings", () => {
    const { result, finding } = draftReviewVector();
    const { findings: _findings, ...withoutFindings } = result;
    expect(
      draftReviewResult.safeParse({ ...result, findings: [] }).success,
    ).toBe(true);
    expect(draftReviewResult.safeParse(withoutFindings).success).toBe(false);
    expect(
      draftReviewResult.safeParse({ ...result, findings: [finding, finding] })
        .success,
    ).toBe(false);
  });

  it.each(["must-fix", "should-fix"])(
    "does not convert a %s finding into a pass",
    (priority) => {
      const { result, finding, receipt } = draftReviewVector();
      const findings = [{ ...finding, priority }];
      expect(draftReviewResult.safeParse({ ...result, findings }).success).toBe(
        false,
      );
      const blocked = { ...result, findings, verdict: "changes-required" };
      expect(draftReviewResult.safeParse(blocked).success).toBe(true);
      expect(
        draftReviewReceipt.safeParse({ ...receipt, result: blocked }).success,
      ).toBe(false);
    },
  );

  it.each(["disputed", "inconclusive"])(
    "records a %s result without issuing a pass",
    (verdict) => {
      const { result, receipt } = draftReviewVector();
      const blocked = { ...result, verdict };
      expect(draftReviewResult.safeParse(blocked).success).toBe(true);
      expect(
        draftReviewReceipt.safeParse({ ...receipt, result: blocked }).success,
      ).toBe(false);
    },
  );

  it.each([
    ["stop", "attemptId", "other-attempt"],
    ["stop", "invocationId", "other-invocation"],
    ["stop", "threadId", "other-thread"],
    ["charge", "attemptId", "other-attempt"],
    ["charge", "invocationId", "other-invocation"],
    ["charge", "threadId", "other-thread"],
    ["charge", "accountId", "other-account"],
    ["charge", "reservationId", "other-reservation"],
    ["charge", "category", "execution"],
    ["charge", "amountUsd", 0.000123456],
    ["charge", "amountUsd", "1e-6"],
  ] as const)(
    "rejects mismatched %s evidence for %s",
    (observation, field, changed) => {
      const { provenance } = draftReviewVector();
      expect(
        draftReviewProvenance.safeParse({
          ...provenance,
          [observation]: { ...provenance[observation], [field]: changed },
        }).success,
      ).toBe(false);
    },
  );

  it("rejects use of the author's thread even when all observations agree", () => {
    const { provenance, request } = draftReviewVector();
    const threadId = request.authorThreadId;
    expect(
      draftReviewProvenance.safeParse({
        ...provenance,
        threadId,
        stop: { ...provenance.stop, threadId },
        charge: { ...provenance.charge, threadId },
      }).success,
    ).toBe(false);
  });

  it("retains uncertain evidence without accepting a receipt", () => {
    const { provenance, receipt } = draftReviewVector();
    const { exitCode: _exitCode, ...stop } = provenance.stop;
    const {
      amountUsd: _amountUsd,
      sourceId: _sourceId,
      pricingDigest: _pricingDigest,
      ...charge
    } = provenance.charge;
    const uncertainStop = {
      ...provenance,
      stop: { ...stop, status: "uncertain" },
    };
    const uncertainCharge = {
      ...provenance,
      charge: { ...charge, status: "unknown" },
    };
    for (const candidate of [
      uncertainStop,
      uncertainCharge,
      { ...provenance, stop: { ...provenance.stop, exitCode: 1 } },
    ]) {
      expect(draftReviewProvenance.safeParse(candidate).success).toBe(true);
      expect(
        draftReviewReceipt.safeParse({ ...receipt, provenance: candidate })
          .success,
      ).toBe(false);
    }
  });

  it("rejects a receipt recorded before charge or settled before verified stop", () => {
    const { provenance, receipt } = draftReviewVector();
    expect(
      draftReviewProvenance.safeParse({
        ...provenance,
        recordedAt: provenance.stop.observedAt,
      }).success,
    ).toBe(false);
    expect(
      draftReviewReceipt.safeParse({
        ...receipt,
        provenance: {
          ...provenance,
          charge: { ...provenance.charge, observedAt: provenance.launchedAt },
        },
      }).success,
    ).toBe(false);
  });

  it("rejects internally consistent but altered output, charge, and settlement evidence", () => {
    const { result, provenance, receipt, facts } = draftReviewVector();
    const candidates = [
      { ...receipt, result: { ...result, findings: [] } },
      {
        ...receipt,
        result: {
          ...result,
          findings: [
            { ...result.findings[0], evidence: "Different evidence." },
          ],
        },
      },
      {
        ...receipt,
        provenance: { ...provenance, outputDigest: `sha256:${"c".repeat(64)}` },
      },
      {
        ...receipt,
        provenance: { ...provenance, ledgerEntryId: "different-entry" },
      },
      {
        ...receipt,
        provenance: {
          ...provenance,
          charge: { ...provenance.charge, amountUsd: "0" },
        },
      },
      {
        ...receipt,
        provenance: {
          ...provenance,
          stop: {
            ...provenance.stop,
            evidenceDigest: `sha256:${"d".repeat(64)}`,
          },
        },
      },
    ];
    for (const candidate of candidates) {
      expect(draftReviewReceipt.safeParse(candidate).success).toBe(true);
      expect(draftReviewReceiptMatches(candidate, facts)).toBe(false);
    }
  });
});
