import { z } from "zod";
import type { DeepReadonly } from "../../contract-values.js";
import { safeText } from "./bounds.js";

const text = z
  .string()
  .refine((value) => value.trim().length > 0 && safeText(value));
const settings = z.strictObject({
  model: text.nullable(),
  effort: text.nullable(),
});
const attempt = z.strictObject({
  id: text,
  role: z.enum(["planner", "planReviewer", "corrector", "codeReviewer"]),
  usageKnown: z.boolean().nullable(),
  status: text.nullable().optional(),
  requested: settings.nullable().optional(),
  observed: settings.nullable().optional(),
  utc: text.optional(),
});
const finding = z.strictObject({
  priority: z.enum(["must-fix", "should-fix", "nice-to-have"]),
  location: text,
  issue: text,
  fix: text,
  id: text.optional(),
  duplicateKey: text.optional(),
  severity: text.optional(),
  kind: z.enum(["observed", "risk", "question"]).optional(),
  milestone: text.optional(),
  rule: text.optional(),
  trigger: text.optional(),
  impact: text.optional(),
  evidence: text.optional(),
  verification: text.optional(),
});
const response = z.strictObject({
  id: text,
  decision: z.enum(["fixed", "declined", "deferred", "decision-requested"]),
  evidence: text,
  disputed: z.boolean().optional(),
  legacyDecision: z.literal("disputed").optional(),
  sourceId: text.optional(),
  risk: text.optional(),
  trigger: text.optional(),
});
const responseInput = z.union([
  response,
  response.extend({ decision: z.literal("disputed") }).transform((reply) => ({
    ...reply,
    decision: "declined" as const,
    disputed: true,
    legacyDecision: "disputed" as const,
  })),
]);
const recheck = z.strictObject({
  id: text,
  decision: z.enum(["resolved", "reopened", "decision-requested"]),
  reason: text,
  sourceId: text.optional(),
  evidence: z.strictObject({ path: text, excerpt: text }).optional(),
});
const review = z.strictObject({
  candidateRef: text,
  attempt,
  findings: z.array(finding),
  rechecks: z.array(recheck),
  risks: z.array(text).optional(),
});
const author = z.strictObject({
  candidateRef: text,
  attempt,
  summary: text.optional(),
  responses: z.array(responseInput),
});

const reviewInput = review
  .extend({
    rechecks: z.array(
      recheck.extend({
        evidence: recheck.shape.evidence.unwrap().nullable().optional(),
      }),
    ),
  })
  .transform(({ rechecks, ...value }) => ({
    ...value,
    rechecks: rechecks.map(({ evidence, ...entry }) =>
      evidence ? { ...entry, evidence } : entry,
    ),
  }));

export const parseReview = reviewInput.safeParse;
export const parseAuthor = author.safeParse;
export type ReviewObservation = DeepReadonly<z.infer<typeof review>>;
export type AuthorObservation = DeepReadonly<z.infer<typeof author>>;
export type Recheck = DeepReadonly<z.infer<typeof recheck>>;
export type Response = DeepReadonly<z.infer<typeof response>>;
