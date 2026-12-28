import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { text } from "../git/repository.js";

const sameFile = (a: Stats, b: Stats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.ctimeMs === b.ctimeMs &&
  a.mtimeMs === b.mtimeMs &&
  a.nlink === b.nlink;

export class LocalContextFileLimit extends Error {}

// The caller chooses a physical boundary. Verify both the opened file and its
// name so the result cannot silently follow a substituted file or symlink.
export function localContextFile(
  path: string,
  limit: number,
  privateFile = false,
) {
  const target = resolve(path);
  const current = () => {
    const entry = lstatSync(target);
    if (
      !entry.isFile() ||
      entry.nlink !== 1 ||
      realpathSync(target) !== target ||
      (privateFile &&
        (entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0))
    )
      throw Error();
    if (entry.size > limit) throw new LocalContextFileLimit();
    return entry;
  };
  const entry = current();
  const parent = lstatSync(dirname(target));
  const fd = openSync(
    target,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const verify = () => {
    const observedParent = lstatSync(dirname(target));
    if (
      !sameFile(entry, current()) ||
      observedParent.ino !== parent.ino ||
      observedParent.dev !== parent.dev
    )
      throw Error();
  };
  try {
    if (!sameFile(entry, fstatSync(fd))) throw Error();
    const buffer = Buffer.alloc(entry.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const read = readSync(fd, buffer, count, buffer.length - count, count);
      if (read === 0) break;
      count += read;
    }
    if (count !== entry.size || !sameFile(entry, fstatSync(fd))) throw Error();
    const content = text(buffer.subarray(0, count));
    if (content.includes("\0")) throw Error();
    verify();
    return { content, verify };
  } finally {
    closeSync(fd);
  }
}

// JSON.parse validates grammar. Walk its lexical tokens to reject repeated
// object keys, including equivalent escaped spellings, before any use of data.
export function localContextJson(
  content: string,
  reviver?: (
    key: string,
    value: unknown,
    context?: { source?: string },
  ) => unknown,
): unknown {
  const parsed: unknown = JSON.parse(content, reviver);
  const containers: (Set<string> | null)[] = [];
  for (const token of content.matchAll(
    /"(?:[^"\\]|\\[\s\S])*"\s*:?|[{}[\]]/gu,
  )) {
    const value = token[0];
    if (value === "{") containers.push(new Set());
    else if (value === "[") containers.push(null);
    else if (value === "}" || value === "]") containers.pop();
    else if (value.endsWith(":")) {
      const key = JSON.parse(value.slice(0, -1)) as string;
      const keys = containers.at(-1);
      if (!keys || keys.has(key)) throw Error();
      keys.add(key);
    }
  }
  return parsed;
}
