import { z } from "zod";
import type { DeepReadonly } from "../../contract-values.js";

const text = z.string().refine((value) => value.trim().length > 0);
const settings = z.strictObject({
  model: text.nullable(),
  effort: text.nullable(),
});
const attempt = z.strictObject({
  id: text,
  role: z.enum(["planner", "planReviewer", "corrector", "codeReviewer"]),
  usageKnown: z.boolean(),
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
  risk: text.optional(),
  trigger: text.optional(),
});
const recheck = z.strictObject({
  id: text,
  decision: z.enum(["resolved", "reopened", "decision-requested"]),
  reason: text,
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
  responses: z.array(response),
});

export const parseReview = review.safeParse;
export const parseAuthor = author.safeParse;
export type ReviewObservation = DeepReadonly<z.infer<typeof review>>;
export type AuthorObservation = DeepReadonly<z.infer<typeof author>>;
export type Recheck = DeepReadonly<z.infer<typeof recheck>>;
export type Response = DeepReadonly<z.infer<typeof response>>;
