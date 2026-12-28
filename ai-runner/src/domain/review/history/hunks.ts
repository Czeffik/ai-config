import { byteLength, historyLimits } from "./bounds.js";
import type { FileChange } from "./snapshots.js";

export type DiffWindow = Readonly<{
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
}>;
export type DiffPort = (
  input: Readonly<{
    path: string;
    before: readonly string[];
    after: readonly string[];
  }>,
) => DiffWindow | null;

type Hunk = Readonly<{
  path: string;
  beforeLine: number;
  before: string;
  afterLine: number;
  after: string;
}>;

function lines(text: string | null) {
  return text?.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function readWindow(
  port: DiffPort,
  path: string,
  before: readonly string[],
  after: readonly string[],
) {
  try {
    return port({
      path,
      before: Object.freeze(before),
      after: Object.freeze(after),
    });
  } catch {
    return null;
  }
}

function validRange(start: number, end: number, length: number) {
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end >= start &&
    end <= length
  );
}

function readHunk(change: FileChange, port: DiffPort): Hunk | null {
  const before = lines(change.before?.content ?? null);
  const after = lines(change.after?.content ?? null);
  const window = readWindow(port, change.path, before, after);
  if (!window) return null;
  const { beforeStart, afterStart, beforeEnd, afterEnd } = window;
  if (
    !validRange(beforeStart, beforeEnd, before.length) ||
    !validRange(afterStart, afterEnd, after.length) ||
    before.slice(0, beforeStart).join("") !==
      after.slice(0, afterStart).join("") ||
    before.slice(beforeEnd).join("") !== after.slice(afterEnd).join("")
  )
    return null;

  // A verified span reconstructs the complete target. Preserve up to two
  // unchanged lines on each side so the hunk retains its source context.
  const beforeLine = Math.max(0, beforeStart - 2);
  const afterLine = Math.max(0, afterStart - 2);
  return {
    path: change.path,
    beforeLine: beforeLine + 1,
    before: before.slice(beforeLine, beforeEnd + 2).join(""),
    afterLine: afterLine + 1,
    after: after.slice(afterLine, afterEnd + 2).join(""),
  };
}

export function verifiedHunks(changes: readonly FileChange[], port: DiffPort) {
  const hunks: Hunk[] = [];
  let bytes = 0;
  for (const change of changes) {
    if (change.before?.content === change.after?.content) continue;
    const hunk = readHunk(change, port);
    if (!hunk) return null;
    bytes += byteLength(JSON.stringify(hunk));
    if (bytes > historyLimits.output) return null;
    hunks.push(hunk);
  }
  return hunks;
}
