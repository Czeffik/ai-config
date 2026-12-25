import { z } from "zod";
import type { ModelAssignment } from "../../domain/coordination/identity.js";

const text = z.string().trim().min(1);
const count = z.number().safe().int().nonnegative();
const usageFields = z.object({
  input_tokens: count.optional(),
  cached_input_tokens: count.optional(),
  cache_write_input_tokens: count.optional(),
  output_tokens: count.optional(),
  reasoning_output_tokens: count.optional(),
});
export const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thread.started"), thread_id: text }),
  z.object({ type: z.literal("turn.started") }),
  z.object({ type: z.literal("turn.completed"), usage: z.unknown() }),
  z.object({
    type: z.literal("turn.failed"),
    error: z.object({ message: z.string() }),
  }),
  z.object({
    type: z.literal("item.started"),
    item: z.object({ type: text, id: text }),
  }),
  z.object({
    type: z.literal("item.updated"),
    item: z.object({ type: text, id: text }),
  }),
  z.object({
    type: z.literal("item.completed"),
    item: z.object({
      type: text,
      id: text,
      text: z.unknown().optional(),
      message: z.unknown().optional(),
      phase: z
        .enum(["commentary", "partial_answer", "final_answer"])
        .optional(),
    }),
  }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

const finding = z.strictObject({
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
const blocker = z.strictObject({
  kind: z.literal("blocker"),
  question: z.strictObject({
    id: text,
    generation: count.positive(),
    text,
    consequence: text,
    recommendation: text,
    affectedIds: z.array(text).min(1),
  }),
});
const completed = z.strictObject({ kind: z.literal("completed") });
const review = z.strictObject({
  kind: z.literal("review"),
  findings: z.array(finding),
});
const response = z.strictObject({
  id: text,
  decision: z.enum(["fixed", "disputed"]),
  evidence: text,
});
const recheckedFinding = z.strictObject({
  id: text,
  decision: z.enum(["resolved", "reopened"]),
  evidence: text,
});
const correction = z.strictObject({
  kind: z.literal("correction"),
  responses: z.array(response),
});
const recheck = z.strictObject({
  kind: z.literal("recheck"),
  findings: z.array(recheckedFinding),
});
const reviewAndRecheck = recheck.extend({ reviewFindings: z.array(finding) });
const ordinaryOutput = {
  implementer: z.union([completed, blocker]),
  reviewer: z.union([review, blocker]),
};
const modeSchema = z.union([
  z.strictObject({
    kind: z.enum(["correction", "recheck", "review-and-recheck"]),
    correctionId: z
      .string()
      .min(1)
      .refine((value) => value === value.trim()),
  }),
  z.strictObject({
    kind: z.literal("conflict"),
    version: z.literal(1),
    previewId: text,
  }),
]);
const conflictEnvelope = z.strictObject({
  result: z.object({
    version: z.literal(1),
    source: z.literal("resolve-conflict"),
    kind: z.enum(["proposal", "question"]),
  }),
});
export type CodexOutputMode = Readonly<z.infer<typeof modeSchema>>;
export type CodexCorrectionOutput = Readonly<
  z.infer<typeof correction> & {
    correctionId: string;
    worker: string;
  }
>;
export type CodexRecheckOutput = Readonly<
  z.infer<typeof recheck> & {
    correctionId: string;
    reviewer: string;
    tree: string;
    reviewFindings?: z.infer<typeof finding>[];
  }
>;
/** Bounded wire evidence. The application must decode it against the current conflict. */
export type CodexConflictOutput = Readonly<{
  kind: "proposal" | "question";
  wire: string;
}>;

export type Output =
  | z.infer<(typeof ordinaryOutput)[keyof typeof ordinaryOutput]>
  | CodexCorrectionOutput
  | CodexRecheckOutput
  | CodexConflictOutput;

export function outputModeMatches(
  assignment: ModelAssignment,
  mode: CodexOutputMode | undefined,
) {
  if (mode === undefined) return Object.hasOwn(ordinaryOutput, assignment.role);
  if (!modeSchema.safeParse(mode).success) return false;
  if (mode.kind === "conflict") {
    return (
      assignment.role === "conflict-resolution" &&
      assignment.scope.kind === "sync" &&
      assignment.scope.previewId === mode.previewId
    );
  }
  return (
    assignment.scope.kind === "card" &&
    assignment.role === (mode.kind === "correction" ? "correction" : "reviewer")
  );
}

export type TokenUsage = Readonly<{
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
}>;

function outputSchema(
  role: ModelAssignment["role"],
  mode: CodexOutputMode | undefined,
) {
  const result =
    mode?.kind === "correction"
      ? z.union([correction, blocker])
      : mode?.kind === "recheck"
        ? z.union([recheck, blocker])
        : mode?.kind === "review-and-recheck"
          ? z.union([reviewAndRecheck, blocker])
          : role === "correction" || role === "conflict-resolution"
            ? z.never()
            : ordinaryOutput[role];
  return z.strictObject({ result });
}

export const schemaFor = (
  role: ModelAssignment["role"],
  mode: CodexOutputMode | undefined,
) => z.toJSONSchema(outputSchema(role, mode));

export function parseOutput(
  assignment: ModelAssignment,
  mode: CodexOutputMode | undefined,
  raw: string | null,
): Output | null {
  if (!raw) return null;
  try {
    if (mode?.kind === "conflict") {
      const { result } = conflictEnvelope.parse(JSON.parse(raw));
      return { kind: result.kind, wire: raw };
    }
    const { result } = outputSchema(assignment.role, mode).parse(
      JSON.parse(raw),
    );
    switch (result.kind) {
      case "blocker":
        return assignment.scope.kind === "card" ? result : null;
      case "correction":
        return mode?.kind === "correction"
          ? {
              ...result,
              correctionId: mode.correctionId,
              worker: assignment.actor,
            }
          : null;
      case "recheck":
        return mode?.kind === "recheck" || mode?.kind === "review-and-recheck"
          ? {
              ...result,
              correctionId: mode.correctionId,
              reviewer: assignment.actor,
              tree: assignment.input,
            }
          : null;
      default:
        return result;
    }
  } catch {
    return null;
  }
}

export function parseUsage(raw: unknown) {
  if (raw === undefined || raw === null) {
    return { valid: true as const, usage: null };
  }
  const parsed = usageFields.safeParse(raw);
  if (!parsed.success) return { valid: false as const };
  const usage: TokenUsage = {
    inputTokens: parsed.data.input_tokens ?? null,
    cachedInputTokens: parsed.data.cached_input_tokens ?? null,
    cacheWriteInputTokens: parsed.data.cache_write_input_tokens ?? null,
    outputTokens: parsed.data.output_tokens ?? null,
    reasoningOutputTokens: parsed.data.reasoning_output_tokens ?? null,
  };
  if (
    (usage.cachedInputTokens !== null &&
      usage.inputTokens !== null &&
      usage.cachedInputTokens > usage.inputTokens) ||
    (usage.reasoningOutputTokens !== null &&
      usage.outputTokens !== null &&
      usage.reasoningOutputTokens > usage.outputTokens)
  ) {
    return { valid: false as const };
  }
  return {
    valid: true as const,
    usage: Object.values(usage).some((value) => value !== null)
      ? Object.freeze(usage)
      : null,
  };
}
