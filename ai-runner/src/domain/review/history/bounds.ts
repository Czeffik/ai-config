import { isCredential } from "../../contract-values.js";

export type Sha256 = (bytes: Uint8Array) => string;
export const sha256Digest = /^[a-f0-9]{64}(?![\s\S])/;

const kib = 1024;
const context = 256 * kib;
const output = 64 * kib;

// Full snapshots, a cumulative comparison, a plan and bounded exchanges can
// coexist. Measure after JSON escaping and include the dispatched schema.
export const historyLimits = Object.freeze({
  files: 64,
  file: 32 * kib,
  context,
  output,
  packet: 6 * (4 * context + 9 * output),
});

const utf8 = new TextEncoder();
const readUtf8 = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
export const encode = (text: string) => utf8.encode(text);
export const byteLength = (text: string) => encode(text).length;

export function safeText(text: string) {
  return !text.includes("\0") && readUtf8.decode(encode(text)) === text;
}

export function safePath(path: string) {
  return (
    path.length <= 1024 &&
    path
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          !/[^A-Za-z0-9._-]/.test(part) &&
          part !== "." &&
          part !== ".." &&
          part.toLowerCase() !== ".git",
      )
  );
}

// Restrict supplementary JSON to plain, bounded data before rendering or hashing.
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

export function canonicalJson(value: Json): string | null {
  let remaining = historyLimits.output;
  function serialize(entry: Json, depth: number): string | null {
    if (depth > 32 || --remaining < 0) return null;
    if (entry === null || typeof entry === "boolean")
      return JSON.stringify(entry);
    if (typeof entry === "number")
      return Number.isFinite(entry) ? JSON.stringify(entry) : null;
    if (typeof entry === "string") {
      remaining -= entry.length;
      return remaining >= 0 && safeText(entry) ? JSON.stringify(entry) : null;
    }
    if (!entry || typeof entry !== "object") return null;
    if (Array.isArray(entry)) {
      if (entry.length > remaining) return null;
      const items: string[] = [];
      for (const child of entry) {
        const encoded = serialize(child, depth + 1);
        if (encoded === null) return null;
        items.push(encoded);
      }
      return "[" + items.join(",") + "]";
    }
    const prototype: unknown = Object.getPrototypeOf(entry);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const record = entry as Readonly<Record<string, Json>>;
    const fields: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const encodedKey = serialize(key, depth + 1);
      const encodedValue = serialize(record[key] as Json, depth + 1);
      if (encodedKey === null || encodedValue === null) return null;
      fields.push(encodedKey + ":" + encodedValue);
    }
    return "{" + fields.join(",") + "}";
  }
  const result = serialize(value, 0);
  return result !== null && byteLength(result) <= historyLimits.output
    ? result
    : null;
}

// The shared recognizer also tests for URL credentials. Skip long strings with
// none of its required markers so a long Java identifier is scanned once.
const credentialMarker =
  /sk-|npm_|github_pat_|gh[pousr]_|xox[baprs]-|:\/\/|authorization|-----BEGIN |AKIA|ASIA|(?:bearer|basic)\s|(?:api[ _-]?key|(?:access|refresh|id)[ _-]?token|token|password|passwd|client[ _-]?secret)["']?\s*[:=]/i;

function credentialText(text: string) {
  return credentialMarker.test(text) && isCredential(text);
}

export function containsHistoryCredential(
  value: unknown,
  seen = new WeakSet<object>(),
): boolean {
  if (typeof value === "string") return credentialText(value);
  if (value === null || typeof value !== "object" || seen.has(value))
    return false;
  seen.add(value);
  return Object.entries(value).some(
    ([key, child]) =>
      credentialText(key) || containsHistoryCredential(child, seen),
  );
}

export function boundedEvidence(value: unknown) {
  const serialized = JSON.stringify(value);
  return (
    byteLength(serialized) <= historyLimits.output &&
    safeText(serialized) &&
    !containsHistoryCredential(value) &&
    !containsHistoryCredential(serialized)
  );
}
