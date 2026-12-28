import { z } from "zod";
import { freeze } from "../../domain/contract-values.js";
import {
  byteLength,
  containsHistoryCredential,
  historyLimits,
  safePath,
  safeText,
  sha256Digest,
} from "../../domain/review/history/bounds.js";
import type {
  HistoryEvent,
  HistoryIdentity,
  HistoryRecord,
} from "../../domain/review/history/checkpoints.js";
import {
  parseAuthor,
  parseReview,
} from "../../domain/review/history/observations.js";
import type { ReviewRound } from "../../domain/review/history/rounds.js";

export const maxRecords = 128;
export const maxSnapshots = 16;
export const maxHistoryBytes = 32 * 1024 * 1024;
const text = z.string().max(historyLimits.output).refine(safeText);
const label = text.refine(
  (value) => value.length <= 4096 && value.trim().length > 0,
);
const ref = z.string().regex(/^sha256:[a-f0-9]{64}(?![\s\S])/u);
const digest = z.string().regex(sha256Digest);
const path = z.string().refine(safePath);
const paths = z
  .array(path)
  .max(historyLimits.files)
  .refine((value) => new Set(value).size === value.length);
const positive = z.number().int().positive();
const settings = z
  .strictObject({ model: label.nullable(), effort: label.nullable() })
  .nullable();
const phase = z.enum(["plan", "code"]);
const common = {
  key: label,
  utc: z.iso.datetime({ precision: 3 }),
  phase,
  round: z.number().int().min(0).max(3),
};
const storedPin = z.strictObject({
  head: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?(?![\s\S])/u),
  branch: label,
  index: digest,
});
const identitySchema = z.strictObject({ runId: label, pin: storedPin });
const cursorSchema = z.strictObject({
  sequence: z.number().int().min(0).max(maxRecords),
  digest,
});

const roundHeader = z.strictObject({
  phase,
  scope: z.strictObject({
    runId: label,
    milestone: label,
    artifact: phase,
    requirement: text,
    criteria: z.array(text).max(historyLimits.output),
  }),
  round: positive,
  candidateRef: ref,
  parentRef: ref.nullable(),
  findings: z.array(
    z.strictObject({
      id: label,
      reportId: label,
      ordinal: positive,
      round: positive,
      finding: z.unknown(),
    }),
  ),
  sourceDigest: digest,
  responses: z.array(z.unknown()),
  rechecks: z.array(z.unknown()),
  risks: z.array(text),
  check: z
    .strictObject({ candidateRef: ref, passed: z.boolean(), output: text })
    .nullable(),
  attempts: z.array(z.unknown()).min(1).max(2),
  authorSummary: text.optional(),
});

function decodeRound(value: unknown): ReviewRound | null {
  const parsed = roundHeader.safeParse(value);
  if (!parsed.success) return null;
  const { authorSummary, ...round } = parsed.data;
  const { candidateRef, findings, attempts, responses, rechecks, risks } =
    round;
  const reviewer = parseReview({
    candidateRef,
    attempt: attempts.at(-1),
    findings: findings.map(({ finding }) => finding),
    rechecks,
    risks,
  });
  if (!reviewer.success) return null;
  const author =
    attempts.length === 2
      ? parseAuthor({
          candidateRef,
          attempt: attempts[0],
          responses,
          summary: authorSummary,
        })
      : null;
  if (
    author
      ? !author.success
      : responses.length > 0 || authorSummary !== undefined
  )
    return null;
  return {
    ...round,
    ...(authorSummary === undefined ? {} : { authorSummary }),
    findings: findings.map((origin, index) => ({
      ...origin,
      finding: reviewer.data.findings[index]!,
    })),
    attempts: [
      ...(author?.success ? [author.data.attempt] : []),
      reviewer.data.attempt,
    ],
    responses: author?.success ? author.data.responses : [],
    rechecks: reviewer.data.rechecks,
  };
}

const events = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("snapshot"), candidateRef: ref }),
  z.strictObject({
    ...common,
    kind: z.literal("attempt-started"),
    attemptId: label,
    role: z.enum([
      "analyst",
      "planner",
      "planReviewer",
      "implementer",
      "codeReviewer",
      "corrector",
    ]),
    taskId: label,
    candidateRef: ref.nullable(),
    requested: settings,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("attempt-completed"),
    attemptId: label,
    status: z.enum(["completed", "failed"]),
    observed: settings,
    usageKnown: z.boolean().nullable(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("check-started"),
    checkId: label,
    candidateRef: ref,
    recipe: label,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("check-completed"),
    checkId: label,
    candidateRef: ref,
    passed: z.boolean(),
    output: text,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("edit-intent"),
    editId: label,
    candidateRef: ref,
    paths,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("edit-observed"),
    editId: label,
    candidateRef: ref,
    paths,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("author-response"),
    author: z.unknown(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("workspace-refused"),
    reason: label,
    status: z
      .array(
        z.strictObject({
          code: z.string().regex(/^(?:[ MADRCUT?!]{2}|unknown)(?![\s\S])/u),
          path: path.nullable(),
          expected: z.boolean(),
        }),
      )
      .max(maxRecords),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("review-recorded"),
    review: z.unknown(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("approval-intent"),
    planRef: ref,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("approval-observed"),
    planRef: ref,
    decision: z.enum(["approved", "declined"]),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("stopped"),
    reason: label,
    possiblePaths: paths,
  }),
]);
const stored = z.strictObject({
  version: z.literal(1),
  identity: identitySchema,
  cursor: cursorSchema,
  records: z
    .array(z.strictObject({ sequence: positive, event: z.unknown() }))
    .max(maxRecords),
  snapshots: z.array(z.unknown()).max(maxSnapshots),
});

function orderedProperties(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return value;
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : Number(left > right),
    ),
  );
}

export function serialize(value: unknown): string {
  // Use one field order for both a normalized input and its decoded checkpoint.
  return JSON.stringify(value, orderedProperties).replace(
    /[\p{Cc}\p{Cf}]/gu,
    (character) => {
      let encoded = "";
      for (let index = 0; index < character.length; index++)
        encoded += `\\u${character.charCodeAt(index).toString(16).padStart(4, "0")}`;
      return encoded;
    },
  );
}

export function sameEvidence(left: unknown, right: unknown): boolean {
  return serialize(left) === serialize(right);
}

export function decodeIdentity(value: unknown): HistoryIdentity | null {
  const parsed = identitySchema.safeParse(value);
  return parsed.success && !containsHistoryCredential(parsed.data)
    ? freeze(parsed.data)
    : null;
}

export function decodeCheckpoint(value: unknown) {
  return stored.safeParse(value);
}

export function decodeEvent(value: unknown): HistoryEvent | null {
  const parsed = events.safeParse(value);
  if (!parsed.success) return null;
  if (parsed.data.kind === "review-recorded") {
    const review = decodeRound(parsed.data.review);
    return review ? freeze({ ...parsed.data, review }) : null;
  }
  if (parsed.data.kind === "author-response") {
    const author = parseAuthor(parsed.data.author);
    return author.success
      ? freeze({ ...parsed.data, author: author.data })
      : null;
  }
  return freeze(parsed.data);
}

export function validateEvent(value: unknown) {
  const event = decodeEvent(value);
  if (!event) return { kind: "refused", reason: "invalid-event" } as const;
  const encoded = serialize(event);
  if (byteLength(encoded) > 2 * historyLimits.output)
    return { kind: "refused", reason: "history-bound-exceeded" } as const;
  if (containsHistoryCredential(event) || containsHistoryCredential(encoded))
    return { kind: "refused", reason: "unsafe-evidence" } as const;
  return { kind: "event", event } as const;
}

export function eventCursor(
  identity: HistoryIdentity,
  records: readonly HistoryRecord[],
) {
  return serialize({ identity, records });
}
