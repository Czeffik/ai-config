import { createHash } from "node:crypto";
import { historyLimits, safePath } from "../../domain/review/history/bounds.js";
import type { DiffPort } from "../../domain/review/history/hunks.js";

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

// A single changed span is sufficient. The consumer verifies reconstruction
// against the target and widens when the span exceeds its hunk budget.
export const reviewDiff: DiffPort = ({ path, before, after }) => {
  if (
    !safePath(path) ||
    Math.max(before.length, after.length) > historyLimits.file
  )
    return null;
  let start = 0;
  const sharedLength = Math.min(before.length, after.length);
  while (start < sharedLength && before[start] === after[start]) start++;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    beforeEnd > start &&
    afterEnd > start &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd--;
    afterEnd--;
  }
  return { beforeStart: start, afterStart: start, beforeEnd, afterEnd };
};
