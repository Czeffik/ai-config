import { z } from "zod";

export const boundaries = [
  "command",
  "process",
  "queue",
  "model",
  "transition",
  "delivery",
  "check",
  "tool",
  "git",
  "effect",
  "usage-import",
  "report",
] as const;
export const categories = [
  "candidate",
  "usage",
  "review",
  "worktree",
  "read",
  "write",
  "execute",
  "other",
  "card",
  "stage",
  "sync",
] as const;
export const results = [
  "recorded",
  "rejected",
  "conflict",
  "duplicate",
  "reserved",
  "paused",
  "blocked",
  "completed",
  "failed",
  "uncertain",
  "started",
  "waiting",
  "acknowledged",
  "reconciled",
  "imported",
  "reported",
] as const;
// SDK observations add fixed diagnostics without accepting provider result text.
export const modelResults = [
  "blocker",
  "cancelled",
  "disconnected",
  "unknown",
  "timeout",
  "output-limit",
  "not-started",
] as const;
const attributes = z.strictObject({
  boundary: z.enum(boundaries),
  result: z.enum([...results, ...modelResults, "ok", "error"]),
  category: z.enum(categories).optional(),
});
const hex32 = z.string().regex(/^[a-f0-9]{32}$/);
const hex16 = z.string().regex(/^[a-f0-9]{16}$/);
const duration = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const metric = z.discriminatedUnion("instrument", [
  z.strictObject({
    instrument: z.literal("runner.boundary.calls"),
    value: z.literal(1),
    unit: z.literal("1"),
    attributes,
  }),
  z.strictObject({
    instrument: z.literal("runner.boundary.duration"),
    value: duration,
    unit: z.literal("ms"),
    attributes,
  }),
]);
const span = z
  .strictObject({
    name: z.string().max(48),
    context: z.strictObject({
      traceId: hex32.refine((value) => value !== "0".repeat(32)),
      spanId: hex16.refine((value) => value !== "0".repeat(16)),
      traceFlags: z.literal([0, 1]),
      isRemote: z.literal(false).optional(),
    }),
    parentSpanId: hex16.optional(),
    attributes: attributes.extend({
      run: hex32.optional(),
      card: hex32.optional(),
      event: hex32.optional(),
      assignment: hex32.optional(),
      attempt: hex32.optional(),
    }),
    startedAt: z.iso.datetime({ precision: 3 }),
    durationMs: duration.nullable(),
    status: z.literal([0, 1, 2]),
  })
  .refine((value) => value.name === `runner.${value.attributes.boundary}`);

/** Parse the wire format into fresh records. Provider-supplied objects never reach JSON serialization. */
function decodeProviderRecord(signal: "metric" | "span", value: unknown) {
  const decoded = (signal === "metric" ? metric : span).safeParse(value);
  return decoded.success ? decoded.data : null;
}

export { decodeProviderRecord as providerRecord };
