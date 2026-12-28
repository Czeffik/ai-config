import {
  containsHistoryCredential,
  historyLimits,
  safePath,
} from "../../domain/review/history/bounds.js";
import type { WorkspaceHistoryStatus } from "../../domain/review/history/checkpoints.js";
import { records, text } from "../git/repository.js";

export function readHistoryStatus(bytes: Buffer) {
  try {
    return records(bytes);
  } catch {
    // Keep an opaque row so an unsupported Git path cannot be construed as clean.
    const rows: string[] = [];
    for (let start = 0; start < bytes.length;) {
      const end = bytes.indexOf(0, start);
      if (end === -1) return [...rows, "\0"];
      try {
        rows.push(text(bytes.subarray(start, end)));
      } catch {
        rows.push("\0");
      }
      start = end + 1;
    }
    return rows;
  }
}

export function observedStatuses(
  current: readonly string[],
  expected: ReadonlySet<string>,
) {
  if (current.length > 2 * historyLimits.files)
    return Object.freeze([
      Object.freeze({ code: "unknown", path: null, expected: false }),
    ]);
  return Object.freeze(
    current
      .map((row): WorkspaceHistoryStatus => {
        const code = row.slice(0, 2);
        const path = row.slice(3).replace(/\/$/u, "");
        return Object.freeze({
          code:
            /^[ MADRCUT?!]{2}$/u.test(code) && row[2] === " "
              ? code
              : "unknown",
          path:
            safePath(path) && !containsHistoryCredential(path) ? path : null,
          expected: expected.has(row),
        });
      })
      .sort((left, right) => {
        if (left.path === right.path)
          return left.code < right.code ? -1 : Number(left.code > right.code);
        if (left.path === null) return 1;
        if (right.path === null) return -1;
        return left.path < right.path ? -1 : 1;
      }),
  );
}
