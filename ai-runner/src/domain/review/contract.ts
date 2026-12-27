import { z } from "zod";

const text = z.string().trim().min(1);
const findingSchema = z.strictObject({
  id: text,
  duplicateKey: text,
  origin: text,
  scope: text,
  location: text,
  severity: z.enum(["critical", "major", "minor"]),
  priority: z.enum(["must-fix", "should-fix", "nice-to-have"]),
  rule: text,
  trigger: text,
  impact: text,
  evidence: text,
  reproduction: text,
  resolution: text,
});
type Finding = z.infer<typeof findingSchema>;
/** Facts are loaded by a trusted adapter, never accepted from role output. */
export interface ReviewFacts {
  /** Verify exact content and role identity against a trusted recorded submission. */
  reviewSubmissionBound(id: string, submission: unknown): boolean;
  /** Verify both exact responses and recheck against their trusted role submissions. */
  correctionSubmissionBound(id: string, submission: unknown): boolean;
  reviewAssignment(id: string): Readonly<{
    worker: string;
    reviewer: string;
    ref: string;
    tree: string;
    scope: string;
  }> | null;
  reviewRecorded(id: string): boolean;
  correctionAssignment(id: string): Readonly<{
    worker: string;
    reviewer: string;
    originalTree: string;
    newTree: string;
    requiredIds: readonly string[];
  }> | null;
  correctionRecorded(id: string): boolean;
  requirementChanged(id: string): boolean;
}
const envelope = z.strictObject({
  reviewId: text,
  reviewer: text,
  ref: text,
  tree: text,
  findings: z.unknown(),
});
type MergedFinding = Readonly<{
  duplicateKey: string;
  priority: Finding["priority"];
  reports: readonly Readonly<Finding>[];
}>;
type ReviewOutcome =
  | Readonly<{ version: 1; kind: "rejected" | "paused" }>
  | Readonly<{
      version: 1;
      kind: "passed" | "blocked";
      findings: readonly MergedFinding[];
    }>;

type InvalidFindings =
  | "malformed-findings"
  | "finding-scope-mismatch"
  | "advisory-finding-severity"
  | "duplicate-finding-id"
  | "conflicting-finding-classification";

function invalidFindings(
  failure: InvalidFindings,
  outcome: "rejected" | "paused" = "paused",
) {
  return Object.freeze({ kind: "invalid" as const, failure, outcome });
}

function validateReviewInput(command: unknown, facts: ReviewFacts) {
  const parsed = envelope.safeParse(command);
  if (!parsed.success) return Object.freeze({ kind: "unverified" as const });
  const input = parsed.data;
  const assignment = facts.reviewAssignment(input.reviewId);
  if (
    !assignment ||
    !facts.reviewSubmissionBound(input.reviewId, command) ||
    facts.reviewRecorded(input.reviewId) ||
    assignment.worker === assignment.reviewer ||
    input.reviewer !== assignment.reviewer ||
    input.ref !== assignment.ref ||
    input.tree !== assignment.tree
  )
    return Object.freeze({ kind: "unverified" as const });
  return { kind: "validated" as const, input, assignment };
}

function validateFindings(
  findings: unknown,
  assignment: NonNullable<ReturnType<ReviewFacts["reviewAssignment"]>>,
) {
  if (!Array.isArray(findings))
    return invalidFindings("malformed-findings", "rejected");
  const entries = z.array(findingSchema).safeParse(findings);
  if (!entries.success) return invalidFindings("malformed-findings");
  const ids = new Set<string>();
  const merged = new Map<string, MergedFinding>();
  for (const finding of entries.data) {
    if (finding.scope !== assignment.scope)
      return invalidFindings("finding-scope-mismatch");
    if (finding.priority === "nice-to-have" && finding.severity !== "minor")
      return invalidFindings("advisory-finding-severity");
    if (ids.has(finding.id))
      return invalidFindings("duplicate-finding-id", "rejected");
    ids.add(finding.id);
    const prior = merged.get(finding.duplicateKey);
    if (
      prior &&
      (prior.priority !== finding.priority ||
        prior.reports[0]?.severity !== finding.severity)
    )
      return invalidFindings("conflicting-finding-classification");
    merged.set(
      finding.duplicateKey,
      Object.freeze({
        duplicateKey: finding.duplicateKey,
        priority: finding.priority,
        reports: Object.freeze([
          ...(prior?.reports ?? []),
          Object.freeze({ ...finding }),
        ]),
      }),
    );
  }
  return {
    kind: "validated" as const,
    findings: Object.freeze([...merged.values()]),
  };
}

/** Authenticate the submission before classifying its findings for the stopped role ledger. */
export function assessReview(command: unknown, facts: ReviewFacts) {
  const verified = validateReviewInput(command, facts);
  if (verified.kind !== "validated") return verified;
  const grouped = validateFindings(
    verified.input.findings,
    verified.assignment,
  );
  if (grouped.kind !== "validated") return grouped;
  const { findings } = grouped;
  return Object.freeze({
    version: 1 as const,
    kind: findings.some((finding) => finding.priority !== "nice-to-have")
      ? ("blocked" as const)
      : ("passed" as const),
    findings,
  });
}

/** An evaluation is not a receipt. Persistence must atomically revalidate the assignment and absence of a receipt. */
export function evaluateReview(
  command: unknown,
  facts: ReviewFacts,
): ReviewOutcome {
  const assessment = assessReview(command, facts);
  if (assessment.kind === "unverified")
    return Object.freeze({ version: 1, kind: "rejected" });
  if (assessment.kind === "invalid")
    return Object.freeze({ version: 1, kind: assessment.outcome });
  return assessment;
}

const correctionSchema = z.strictObject({
  correctionId: text,
  worker: text,
  tree: text,
  responses: z.array(
    z.strictObject({
      id: text,
      decision: z.enum(["fixed", "disputed"]),
      evidence: text,
    }),
  ),
  recheck: z
    .strictObject({
      reviewer: text,
      tree: text,
      findings: z.array(
        z.strictObject({
          id: text,
          decision: z.enum(["resolved", "reopened"]),
          evidence: text,
        }),
      ),
    })
    .optional(),
});
type CorrectionOutcome = Readonly<{
  version: 1;
  kind: "rejected" | "paused" | "blocked" | "passed" | "replan";
}>;

function validateCorrectionInput(command: unknown, facts: ReviewFacts) {
  const parsed = correctionSchema.safeParse(command);
  if (!parsed.success)
    return Object.freeze({ version: 1 as const, kind: "paused" as const });
  const input = parsed.data;
  const assignment = facts.correctionAssignment(input.correctionId);
  if (
    !assignment ||
    !facts.correctionSubmissionBound(input.correctionId, command) ||
    facts.correctionRecorded(input.correctionId) ||
    input.worker !== assignment.worker ||
    assignment.worker === assignment.reviewer
  )
    return Object.freeze({ version: 1 as const, kind: "rejected" as const });
  const required = new Set(assignment.requiredIds);
  const responses = new Map(
    input.responses.map((response) => [response.id, response]),
  );
  if (
    required.size !== assignment.requiredIds.length ||
    responses.size !== input.responses.length ||
    [...responses.keys()].some((id) => !required.has(id))
  )
    return Object.freeze({ version: 1 as const, kind: "rejected" as const });
  return { kind: "validated" as const, input, assignment, required, responses };
}

function evaluateRecheck(
  correction: Extract<
    ReturnType<typeof validateCorrectionInput>,
    { kind: "validated" }
  >,
): CorrectionOutcome {
  const { input, assignment, required, responses } = correction;
  if (
    assignment.originalTree === assignment.newTree ||
    input.tree !== assignment.newTree
  )
    return Object.freeze({ version: 1, kind: "rejected" });
  if (!input.recheck) return Object.freeze({ version: 1, kind: "paused" });
  if (
    input.recheck.reviewer !== assignment.reviewer ||
    input.recheck.tree !== assignment.newTree
  )
    return Object.freeze({ version: 1, kind: "rejected" });
  const findings = new Map(
    input.recheck.findings.map((finding) => [finding.id, finding]),
  );
  if (
    findings.size !== input.recheck.findings.length ||
    [...findings.keys()].some((id) => !required.has(id))
  )
    return Object.freeze({ version: 1, kind: "rejected" });
  if ([...required].some((id) => !responses.has(id) || !findings.has(id)))
    return Object.freeze({ version: 1, kind: "paused" });
  return Object.freeze({
    version: 1,
    kind: [...findings.values()].some(
      (finding) => finding.decision === "reopened",
    )
      ? "blocked"
      : "passed",
  });
}

/** The trusted assignment supplies the complete required set and recheck identity. */
export function evaluateCorrection(
  command: unknown,
  facts: ReviewFacts,
): CorrectionOutcome {
  const correction = validateCorrectionInput(command, facts);
  if (correction.kind !== "validated") return correction;
  const { input, required, responses } = correction;
  if (facts.requirementChanged(input.correctionId))
    return Object.freeze({ version: 1, kind: "replan" });
  if (
    [...responses.values()].some((response) => response.decision === "disputed")
  )
    return Object.freeze({ version: 1, kind: "paused" });
  if ([...required].some((id) => !responses.has(id)))
    return Object.freeze({ version: 1, kind: "paused" });
  return evaluateRecheck(correction);
}

const summarySchema = z.strictObject({
  firstPass: z.enum(["passed", "blocked"]),
  reviewOutcome: z.enum(["passed", "blocked", "paused"]).nullable().optional(),
  corrections: z.number().int().nonnegative(),
  groups: z
    .array(z.strictObject({ canonicalId: text, ids: z.array(text).min(1) }))
    .optional(),
  dispositions: z
    .array(
      z.strictObject({
        id: text,
        decision: z.enum([
          "reported",
          "disputed",
          "resolved",
          "reopened",
          "rejected",
        ]),
        evidenceId: text.nullable(),
      }),
    )
    .optional(),
  confirmed: z.array(text),
  rejected: z.array(text),
  escaped: z.array(
    z.strictObject({ id: text, independentlyObserved: z.boolean() }),
  ),
  roleUsage: z.array(
    z.strictObject({
      role: text,
      cost: z
        .string()
        .regex(/^(0|[1-9]\d*)(\.\d+)?$/)
        .nullable(),
      durationMs: z.number().nonnegative().nullable(),
    }),
  ),
  prevention: z.array(
    z.strictObject({
      findingId: text.optional(),
      scenario: z.string(),
      before: z.string(),
      after: z.string(),
      kind: z.enum(["risk", "defect"]),
    }),
  ),
});
export interface ReviewObservations {
  observations(id: string): unknown;
}

function validateReviewSummaryInput(id: string, observations: unknown) {
  const parsed = summarySchema.safeParse(observations);
  if (!id.trim() || !parsed.success)
    return Object.freeze({ version: 1 as const, kind: "rejected" as const });
  const input = parsed.data;
  const canonical = new Map<string, string>();
  for (const group of input.groups ?? []) {
    if (
      !group.ids.includes(group.canonicalId) ||
      group.ids.some((id) => canonical.has(id))
    )
      return Object.freeze({ version: 1 as const, kind: "rejected" as const });
    for (const id of group.ids) canonical.set(id, group.canonicalId);
  }
  const key = (id: string) => canonical.get(id) ?? id;
  const confirmed = [...new Set(input.confirmed.map(key))];
  const rejected = [...new Set(input.rejected.map(key))];
  if (confirmed.some((id) => rejected.includes(id)))
    return Object.freeze({ version: 1 as const, kind: "rejected" as const });
  const dispositions = new Map<
    string,
    NonNullable<typeof input.dispositions>[number]
  >();
  for (const disposition of input.dispositions ?? []) {
    const id = key(disposition.id);
    const previous = dispositions.get(id);
    if (
      previous &&
      (previous.decision !== disposition.decision ||
        previous.evidenceId !== disposition.evidenceId)
    )
      return Object.freeze({ version: 1 as const, kind: "rejected" as const });
    dispositions.set(id, { ...disposition, id });
  }
  const preventionGroups = new Map<
    string,
    {
      findingId: string;
      kind: "risk" | "defect";
      sources: (typeof input.prevention)[number][];
    }
  >();
  for (const item of input.prevention) {
    if (
      !item.findingId ||
      !confirmed.includes(key(item.findingId)) ||
      !item.scenario.trim() ||
      !item.before.trim() ||
      !item.after.trim()
    )
      continue;
    const findingId = key(item.findingId);
    const previous = preventionGroups.get(findingId);
    if (previous && previous.kind !== item.kind)
      return Object.freeze({ version: 1 as const, kind: "rejected" as const });
    const group = previous ?? {
      findingId,
      kind: item.kind,
      sources: [],
    };
    group.sources.push(Object.freeze({ ...item }));
    preventionGroups.set(findingId, group);
  }
  return {
    kind: "validated" as const,
    input,
    confirmed,
    rejected,
    dispositions,
    key,
    preventionGroups,
  };
}

/** Reporting facts come from trusted observations; this function cannot mint evidence. */
export function summarizeReview(id: string, facts: ReviewObservations) {
  const validated = validateReviewSummaryInput(id, facts.observations(id));
  if (validated.kind !== "validated") return validated;
  const { input, confirmed, rejected, dispositions, key, preventionGroups } =
    validated;
  return Object.freeze({
    version: 1 as const,
    kind: "recorded" as const,
    firstPass: input.firstPass,
    ...(input.reviewOutcome !== undefined && {
      reviewOutcome: input.reviewOutcome,
    }),
    corrections: input.corrections,
    ...(input.dispositions && {
      dispositions: Object.freeze(
        [...dispositions.values()].map((value) => Object.freeze(value)),
      ),
    }),
    confirmed: Object.freeze(confirmed),
    rejected: Object.freeze(rejected),
    escaped: Object.freeze([
      ...new Set(
        input.escaped
          .filter((item) => item.independentlyObserved)
          .map((item) => key(item.id)),
      ),
    ]),
    roleUsage: Object.freeze(
      input.roleUsage.map((usage) => Object.freeze({ ...usage })),
    ),
    prevented: Object.freeze(
      [...preventionGroups.values()].map((group) =>
        Object.freeze({ ...group, sources: Object.freeze(group.sources) }),
      ),
    ),
  });
}
