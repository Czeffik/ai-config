import { type DeepReadonly, freeze } from "./contract-values.js";

export type ReviewPhase = "plan" | "code";
export type LocalRole =
  | "analyst"
  | "planner"
  | "planReviewer"
  | "implementer"
  | "codeReviewer"
  | "corrector";
export const localUsageFields = [
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
] as const;
export type LocalUsage = Readonly<
  Partial<Record<(typeof localUsageFields)[number], number | null>>
>;
export type ReviewAttempt = Readonly<{
  attemptId: string;
  role: LocalRole;
  status: "completed" | "failed" | "not-started";
  usageKnown: boolean | null;
  usage?: LocalUsage | null;
}>;

type Check = Readonly<{ passed: boolean; output: string }>;
export type ReviewSubject = DeepReadonly<{
  phase: ReviewPhase;
  round: number;
  baselineRef: string;
  candidateRef: string;
  check: (Check & { evidenceRef: string }) | null;
  attempt: ReviewAttempt;
}>;

export async function evidenceRef(kind: string, value: unknown) {
  const encoded = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${kind}:${hex}`;
}

export function filesRef(files: Readonly<Record<string, string>>) {
  return evidenceRef(
    "files",
    Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export async function reviewSubject(
  phase: ReviewPhase,
  round: number,
  baselineRef: string,
  candidateRef: string,
  check: Check | null,
  attempt: ReviewAttempt,
): Promise<ReviewSubject> {
  return freeze({
    phase,
    round,
    baselineRef,
    candidateRef,
    check: check && {
      ...check,
      evidenceRef: await evidenceRef("check", [candidateRef, check]),
    },
    attempt,
  });
}

export async function contentRefs(
  files: Readonly<Record<string, string>>,
  paths: readonly string[],
) {
  const found = paths.filter((path) => Object.hasOwn(files, path));
  const entries = await Promise.all(
    found.map(
      async (path) =>
        [path, await evidenceRef("content", files[path])] as const,
    ),
  );
  return Object.fromEntries(entries);
}
