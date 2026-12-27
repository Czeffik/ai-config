import { z } from "zod";
import { freeze, isCredential } from "../contract-values.js";

const text = z
  .string()
  .refine((value) => value.trim().length > 0)
  .refine((value) => !isCredential(value));
const id = z
  .string()
  .regex(/^[^\s\p{Cc}]+$/u)
  .refine((value) => !isCredential(value));
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const instant = z.iso.datetime().refine((value) => !/\.\d{4,}Z$/.test(value));

const scope = z.strictObject({
  planRef: digest,
  profileDigest: digest,
  questionsDigest: digest,
  guidanceDigest: digest,
  projectionDigest: digest,
});

// Strict-parser diagnostics can echo arbitrary input keys. Keep them private.
function privateReviewSchema<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => {
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  }, schema);
}

const requestSchema = z
  .strictObject({
    version: z.literal(2),
    kind: z.literal("draft-review-request"),
    role: z.literal("reviewer"),
    accountId: id,
    runId: id,
    repository: text.refine(
      (path) => path.startsWith("/") && !path.includes("\0"),
    ),
    baseline: z.string().regex(/^[a-f0-9]{40}$/),
    revision: z.number().int().positive(),
    expectedVersion: z.number().int().nonnegative(),
    ownerId: id,
    authorId: id,
    authorThreadId: id.nullable(),
    reviewerId: id,
    assignmentId: id,
    attemptId: id,
    reservationId: id,
    policyVersion: id,
    issuerId: id,
    packageDigest: digest,
    budgetPolicyDigest: digest,
    reservedAt: instant,
    scope,
  })
  .refine((request) => request.reviewerId !== request.authorId, {
    message: "Draft reviewer must be independent of the author",
  })
  .transform(freeze);

/** The reserved review operation has its own role and contract version. */
export const draftReviewRequest = privateReviewSchema(requestSchema);
export type DraftReviewRequest = z.infer<typeof draftReviewRequest>;

const finding = z
  .strictObject({
    id,
    severity: z.enum(["critical", "major", "minor"]),
    priority: z.enum(["must-fix", "should-fix", "nice-to-have"]),
    location: text,
    rule: text,
    trigger: text,
    impact: text,
    evidence: text,
    resolution: text,
  })
  .refine(
    (value) => value.priority !== "nice-to-have" || value.severity === "minor",
    { message: "Advisory findings must have minor severity" },
  );

const resultSchema = z
  .strictObject({
    version: z.literal(2),
    kind: z.literal("draft-review-result"),
    scope,
    verdict: z.enum(["pass", "changes-required", "disputed", "inconclusive"]),
    findings: z
      .array(finding)
      .refine(
        (findings) =>
          new Set(findings.map(({ id }) => id)).size === findings.length,
        { message: "Duplicate finding ID" },
      ),
  })
  .refine(
    (result) => {
      const blocking = result.findings.some(
        ({ priority }) => priority !== "nice-to-have",
      );
      return result.verdict === "pass"
        ? !blocking
        : result.verdict !== "changes-required" || blocking;
    },
    { message: "Verdict disagrees with findings" },
  )
  .transform(freeze);

/** Structured review output cannot supply identities or observation evidence. */
export const draftReviewResult = privateReviewSchema(resultSchema);
export type DraftReviewResult = z.infer<typeof draftReviewResult>;

const attemptObservation = {
  attemptId: id,
  threadId: id,
  invocationId: id,
  observedAt: instant,
  evidenceDigest: digest,
};
const stop = z.discriminatedUnion("status", [
  z.strictObject({ ...attemptObservation, status: z.literal("uncertain") }),
  z.strictObject({
    ...attemptObservation,
    status: z.literal("stopped"),
    exitCode: z.number().int().nonnegative().nullable(),
  }),
]);
const chargeObservation = {
  ...attemptObservation,
  accountId: id,
  reservationId: id,
  category: z.literal("plan-review"),
};
const charge = z.discriminatedUnion("status", [
  z.strictObject({ ...chargeObservation, status: z.literal("unknown") }),
  z.strictObject({
    ...chargeObservation,
    status: z.literal("settled"),
    amountUsd: z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/),
    sourceId: id,
    pricingDigest: digest,
  }),
]);

const provenance = z.strictObject({
  version: z.literal(2),
  kind: z.literal("draft-review-provenance"),
  request: requestSchema,
  threadId: id,
  invocationId: id,
  outputDigest: digest,
  ledgerEntryId: id,
  launchedAt: instant,
  recordedAt: instant,
  stop,
  charge,
});

function observationsMatchAttempt(record: z.infer<typeof provenance>): boolean {
  const {
    request,
    threadId,
    invocationId,
    launchedAt,
    recordedAt,
    stop,
    charge,
  } = record;
  const launched = Date.parse(launchedAt);
  const recorded = Date.parse(recordedAt);
  return (
    threadId !== request.authorThreadId &&
    charge.accountId === request.accountId &&
    charge.reservationId === request.reservationId &&
    Date.parse(request.reservedAt) <= launched &&
    [stop, charge].every((observation) => {
      const observed = Date.parse(observation.observedAt);
      return (
        observation.attemptId === request.attemptId &&
        observation.threadId === threadId &&
        observation.invocationId === invocationId &&
        launched <= observed &&
        observed <= recorded
      );
    })
  );
}

const provenanceSchema = provenance
  .refine(observationsMatchAttempt, {
    message: "Review observations disagree with the reserved attempt",
  })
  .transform(freeze);

/** A provenance record is evidence format. Attestation belongs to trusted settlement. */
export const draftReviewProvenance = privateReviewSchema(provenanceSchema);
export type DraftReviewProvenance = z.infer<typeof draftReviewProvenance>;

// Strict parsers supply fixed key order. Preserve finding order and exact text.
function sameReviewSnapshot(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const receiptSchema = z
  .strictObject({
    version: z.literal(2),
    kind: z.literal("draft-review-receipt"),
    id,
    provenance: provenanceSchema,
    result: resultSchema,
  })
  .refine(
    ({ provenance, result }) =>
      result.verdict === "pass" &&
      provenance.stop.status === "stopped" &&
      provenance.stop.exitCode === 0 &&
      provenance.charge.status === "settled" &&
      Date.parse(provenance.stop.observedAt) <=
        Date.parse(provenance.charge.observedAt) &&
      sameReviewSnapshot(provenance.request.scope, result.scope),
    {
      message:
        "Receipt requires a matching, stopped and settled passing review",
    },
  )
  .transform(freeze);

/** The pass receipt format requires a successful stop, settled charge and matching scope. */
export const draftReviewReceipt = privateReviewSchema(receiptSchema);
export type DraftReviewReceipt = z.infer<typeof draftReviewReceipt>;

/** Facts must come from the current reserved request and independently verified settlement. */
export type DraftReviewMatchFacts = Readonly<{
  currentRequest: DraftReviewRequest;
  receiptId: string;
  verifiedProvenance: DraftReviewProvenance;
  verifiedResult: DraftReviewResult;
}>;

/** Compares exact records. The caller must establish provenance and fresh-thread custody. */
export function draftReviewReceiptMatches(
  rawReceipt: unknown,
  facts: DraftReviewMatchFacts | null,
): boolean {
  if (!facts) return false;
  const receipt = receiptSchema.safeParse(rawReceipt);
  const current = requestSchema.safeParse(facts.currentRequest);
  const recorded = receiptSchema.safeParse({
    version: 2,
    kind: "draft-review-receipt",
    id: facts.receiptId,
    provenance: facts.verifiedProvenance,
    result: facts.verifiedResult,
  });
  return (
    receipt.success &&
    current.success &&
    recorded.success &&
    sameReviewSnapshot(recorded.data.provenance.request, current.data) &&
    sameReviewSnapshot(receipt.data, recorded.data)
  );
}
