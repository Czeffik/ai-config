export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

export function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

// Attempt each possible scheme once, even in long, unbroken check output.
const userInfoUrl =
  /(?:^|[^A-Za-z0-9+.-])[0-9+.-]*[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@]+@/i;
const recognizableCredential =
  /(?:^|[^A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9_-]{16,}|(?:npm_|github_pat_|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{16,}|authorization\s*:\s*bearer\s+\S+|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i;
const awsAccessKey = /(?:^|[^A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?:$|[^A-Z0-9])/;
const authorizationScheme =
  /(?:^|[^A-Za-z0-9])(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i;
const namedSecret =
  /(?:^|[^A-Za-z0-9])["']?(?:api[ _-]?key|(?:access|refresh|id)[ _-]?token|token|password|passwd|client[ _-]?secret|authorization)["']?\s*[:=]\s*["']?[^\s"'&,;]+/i;
export function isCredential(value: string): boolean {
  return (
    userInfoUrl.test(value) ||
    recognizableCredential.test(value) ||
    awsAccessKey.test(value) ||
    authorizationScheme.test(value) ||
    namedSecret.test(value)
  );
}
export function containsCredential(
  value: unknown,
  seen = new WeakSet<object>(),
): boolean {
  if (typeof value === "string") return isCredential(value);
  if (value === null || typeof value !== "object" || seen.has(value))
    return false;
  seen.add(value);
  return Object.entries(value).some(
    ([key, child]) => isCredential(key) || containsCredential(child, seen),
  );
}
