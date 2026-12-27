import { z } from "zod";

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

const id = z.string().min(1);
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/);
const recognizableCredential =
  /(?:^|[^A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9_-]{16,}|(?:npm_|github_pat_|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{16,}|[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@]+@|authorization\s*:\s*bearer\s+\S+|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i;
const awsAccessKey = /(?:^|[^A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?:$|[^A-Z0-9])/;
const authorizationScheme =
  /(?:^|[^A-Za-z0-9])(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i;
const namedSecret =
  /(?:^|[^A-Za-z0-9])["']?(?:api[ _-]?key|(?:access|refresh|id)[ _-]?token|token|password|passwd|client[ _-]?secret|authorization)["']?\s*[:=]\s*["']?[^\s"'&,;]+/i;
function isCredential(value: string): boolean {
  return (
    recognizableCredential.test(value) ||
    awsAccessKey.test(value) ||
    authorizationScheme.test(value) ||
    namedSecret.test(value)
  );
}
function containsCredential(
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
const role = z.strictObject({
  provider: identifier,
  client: identifier,
  model: identifier,
  effort: identifier,
});
export const relativePath = z
  .string()
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path
        .split("/")
        .some((part) => part === ".." || part === "." || part === ""),
  );
export const relativePattern = z
  .string()
  .regex(/^[A-Za-z0-9._/*-]+$/)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path
        .split("/")
        .some((part) => part === ".." || part === "." || part === ""),
  );
export const checkAssertions = z.tuple([
  z.literal("exit-zero"),
  z.strictObject({
    kind: z.literal("file-sha256"),
    path: relativePath,
    digest: hash,
  }),
]);
export const checkRecipeId = z.string().refine((id) => id.trim().length > 0);
const recipe = {
  recipeId: checkRecipeId,
  name: z.literal("npm-test"),
  argv: z.tuple([z.literal("npm"), z.literal("test")]),
  assertions: checkAssertions,
};
export const check = z.discriminatedUnion("scope", [
  z.strictObject({ ...recipe, scope: z.literal("card"), cardId: id }),
  z.strictObject({ ...recipe, scope: z.literal("stage") }),
]);

// Data in an approval is immutable and fully bound to the policy which interprets it.
const profileSchema = z
  .strictObject({
    version: z.literal(1),
    policyVersion: z.literal("1"),
    runtimeVersion: z.literal("1"),
    id: identifier,
    target: z.strictObject({
      repository: z.string().startsWith("/"),
      branch: z
        .string()
        .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/)
        .refine(
          (branch) =>
            branch !== "HEAD" &&
            branch !== "main" &&
            !branch.startsWith("refs/") &&
            !branch.includes("..") &&
            !branch.includes("//") &&
            !branch.endsWith(".") &&
            branch
              .split("/")
              .every(
                (part) =>
                  part !== "" &&
                  !part.startsWith(".") &&
                  !part.endsWith(".lock"),
              ),
          { message: "Invalid task branch" },
        ),
      mainTip: z.string().regex(/^[a-f0-9]{40}$/),
    }),
    identity: z.strictObject({
      operator: id,
      gitName: id,
      gitEmail: z.email(),
    }),
    roles: z.strictObject({ implementer: role, reviewer: role }),
    limits: z.strictObject({
      sessions: z.number().int().positive(),
      corrections: z.number().int().nonnegative(),
      notificationAttempts: z.number().int().positive(),
      conflictAttempts: z.number().int().nonnegative(),
      timeoutSeconds: z.number().positive(),
      outputBytes: z.number().int().positive(),
      processes: z.number().int().positive(),
      budgetUsd: z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/),
    }),
    consumers: z.strictObject({
      candidate: z.number().int().nonnegative(),
      usage: z.number().int().nonnegative(),
      review: z.number().int().nonnegative(),
      worktree: z.number().int().nonnegative(),
    }),
    allowedFiles: z.array(relativePattern).min(1),
    checker: z.strictObject({ digest: hash, imageId: hash }),
    cards: z
      .array(
        z.strictObject({ id, allowedFiles: z.array(relativePattern).min(1) }),
      )
      .min(1),
    checks: z.array(check).min(1),
    sync: z.strictObject({
      policy: z.enum(["none", "merge-pinned-main"]),
      conflictRole: z.literal("implementer"),
    }),
  })
  .superRefine((profile, context) => {
    const totalConsumers = Object.values(profile.consumers).reduce(
      (sum, count) => sum + count,
      0,
    );
    if (
      !Number.isSafeInteger(totalConsumers) ||
      totalConsumers > profile.limits.processes
    )
      context.addIssue({
        code: "custom",
        message: "Consumer process limit exceeded",
      });
    const recipes = new Set(profile.checks.map((check) => check.recipeId));
    if (recipes.size !== profile.checks.length)
      context.addIssue({ code: "custom", message: "Duplicate recipe ID" });
    const cards = new Set(profile.cards.map((card) => card.id));
    if (cards.size !== profile.cards.length)
      context.addIssue({ code: "custom", message: "Duplicate card" });
    if (!profile.checks.some((check) => check.scope === "stage"))
      context.addIssue({ code: "custom", message: "Stage check required" });
    for (const card of profile.cards)
      if (
        card.allowedFiles.some(
          (pattern) => !profile.allowedFiles.includes(pattern),
        )
      )
        context.addIssue({
          code: "custom",
          message: "Unapproved card file pattern",
        });
    for (const card of cards)
      if (
        !profile.checks.some(
          (check) => check.scope === "card" && check.cardId === card,
        )
      )
        context.addIssue({
          code: "custom",
          message: "Card check required",
        });
    for (const check of profile.checks)
      if (check.scope === "card" && !cards.has(check.cardId))
        context.addIssue({
          code: "custom",
          message: "Unknown check card",
        });
  })
  .transform(freeze);
// Inspect strict-parser diagnostics privately; never return unknown key names to callers.
function hasUnknownKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUnknownKeys);
  if (value === null || typeof value !== "object") return false;
  if ("code" in value && value.code === "unrecognized_keys") return true;
  return Object.values(value).some(hasUnknownKeys);
}
export const approvedProfile = z.preprocess((value) => {
  if (containsCredential(value)) return undefined;
  const parsed = profileSchema.safeParse(value);
  return !parsed.success && hasUnknownKeys(parsed.error.issues)
    ? undefined
    : value;
}, profileSchema);
export type ApprovedProfile = DeepReadonly<z.infer<typeof approvedProfile>>;

export const outcome = z
  .discriminatedUnion("kind", [
    z.strictObject({
      version: z.literal(1),
      kind: z.literal("accepted"),
      eventId: id,
      transitionId: id,
      evidence: z.array(id).min(1),
    }),
    z.strictObject({
      version: z.literal(1),
      kind: z.literal("rejected"),
      eventId: id,
      reason: id,
      evidence: z.array(id),
    }),
  ])
  .transform(freeze);
export type Outcome = DeepReadonly<z.infer<typeof outcome>>;
