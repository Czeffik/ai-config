import { z } from "zod";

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

export type TokenUsage = Readonly<{
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
}>;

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
