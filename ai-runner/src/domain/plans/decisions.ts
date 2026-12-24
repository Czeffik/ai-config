import { z } from "zod";

const card = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  dependsOn: z.array(z.string().min(1)),
});
const graph = z.strictObject({ cards: z.array(card).min(1) });

export function validateGraph(
  raw: unknown,
): Readonly<{ kind: "valid" } | { kind: "rejected"; reason: "invalid-graph" }> {
  const parsed = graph.safeParse(raw);
  if (!parsed.success)
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-graph" as const,
    });
  const cards = new Map(
    parsed.data.cards.map((entry) => [entry.id, entry.dependsOn]),
  );
  if (
    parsed.data.cards.some(
      (c) => new Set(c.dependsOn).size !== c.dependsOn.length,
    )
  )
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-graph" as const,
    });
  if (cards.size !== parsed.data.cards.length)
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-graph" as const,
    });
  const visiting = new Set<string>();
  const visited = new Set<string>();
  for (const id of cards.keys()) {
    const stack: Array<{ id: string; leaving: boolean }> = [
      { id, leaving: false },
    ];
    while (stack.length) {
      const item = stack.pop()!;
      if (item.leaving) {
        visiting.delete(item.id);
        visited.add(item.id);
        continue;
      }
      if (visited.has(item.id)) continue;
      if (visiting.has(item.id) || !cards.has(item.id))
        return Object.freeze({
          kind: "rejected",
          reason: "invalid-graph" as const,
        });
      visiting.add(item.id);
      stack.push({ id: item.id, leaving: true });
      for (const dep of cards.get(item.id)!)
        stack.push({ id: dep, leaving: false });
    }
  }
  return Object.freeze({ kind: "valid" });
}

// v1 JSON was produced by Python. Parsed JavaScript numbers do not retain the
// original integer/float spelling, so only safe integers are representable.
function canonical(
  value: unknown,
  seen: Set<object>,
  depth = 0,
): string | undefined {
  if (depth > 100) return undefined;
  if (value === null || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "string")
    return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
      value,
    )
      ? JSON.stringify(value)
      : undefined;
  if (typeof value === "number")
    return Number.isSafeInteger(value) && !Object.is(value, -0)
      ? String(value)
      : undefined;
  if (typeof value !== "object" || seen.has(value)) return undefined;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return undefined;
  seen.add(value);
  let result: string | undefined;
  if (Array.isArray(value)) {
    const parts = Array.from(value, (item) => canonical(item, seen, depth + 1));
    if (parts.every((part) => part !== undefined))
      result = `[${parts.join(",")}]`;
  } else {
    const keys = Object.keys(value).sort((a, b) => {
      const x = Array.from(a, (c) => c.codePointAt(0)!);
      const y = Array.from(b, (c) => c.codePointAt(0)!);
      for (let i = 0; i < Math.min(x.length, y.length); i++)
        if (x[i] !== y[i]) return x[i]! - y[i]!;
      return x.length - y.length;
    });
    const parts = keys.map((key) => {
      const name = canonical(key, seen, depth + 1);
      const item = canonical(
        (value as Record<string, unknown>)[key],
        seen,
        depth + 1,
      );
      return name === undefined || item === undefined
        ? undefined
        : `${name}:${item}`;
    });
    if (parts.every((part) => part !== undefined))
      result = `{${parts.join(",")}}`;
  }
  seen.delete(value);
  return result;
}

export function snapshot(
  raw: unknown,
): Readonly<
  | { kind: "rejected"; reason: "invalid-snapshot" }
  | { kind: "snapshotted"; canonical: string; reference: string }
> {
  if (
    raw === null ||
    typeof raw !== "object" ||
    !Object.hasOwn(raw, "json") ||
    Object.keys(raw).sort().join(",") !== "digest,json,version" ||
    (raw as { version?: unknown }).version !== 1
  )
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-snapshot" as const,
    });
  const digest = (raw as { digest?: unknown }).digest;
  if (typeof digest !== "function")
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-snapshot" as const,
    });
  const json = (raw as { json: unknown }).json;
  if (typeof json !== "string")
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-snapshot" as const,
    });
  // Preserve numeric token spelling before parsing. A parsed 1.0 is indistinguishable
  // from 1, but Python's encoder gives those distinct v1 bytes.
  for (const match of json.matchAll(
    /"(?:\\.|[^"\\])*"|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
  )) {
    const number = match[1];
    if (
      number !== undefined &&
      (/[.eE]/.test(number) ||
        number === "-0" ||
        !Number.isSafeInteger(Number(number)))
    )
      return Object.freeze({
        kind: "rejected",
        reason: "invalid-snapshot" as const,
      });
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-snapshot" as const,
    });
  }
  const serialized = canonical(value, new Set());
  if (serialized === undefined)
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-snapshot" as const,
    });
  const reference: unknown = digest(serialized);
  if (typeof reference !== "string" || !/^[a-f0-9]{64}$/.test(reference))
    return Object.freeze({
      kind: "rejected",
      reason: "invalid-snapshot" as const,
    });
  return Object.freeze({
    kind: "snapshotted",
    canonical: serialized,
    reference,
  });
}
