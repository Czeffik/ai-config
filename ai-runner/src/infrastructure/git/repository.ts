import { requireGit } from "./files.js";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export function text(buffer: Buffer) {
  return decoder.decode(buffer);
}

export function records(buffer: Buffer) {
  if (buffer.length === 0) return [];
  const output = text(buffer);
  requireGit(output.endsWith("\0"), "Unterminated Git inventory");
  return output.slice(0, -1).split("\0");
}

export function oid(value: string) {
  requireGit(/^[0-9a-f]{40}$/u.test(value), "Unsupported Git object identity");
  return value;
}
