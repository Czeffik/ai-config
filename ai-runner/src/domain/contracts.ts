import { z } from "zod";
import { jvmCheck } from "./jvm-contracts.js";
import { runtimeApproval } from "./runtime-contracts.js";

import {
  freeze,
  containsCredential,
  type DeepReadonly,
} from "./contract-values.js";
export { freeze, type DeepReadonly } from "./contract-values.js";

const id = z.string().min(1);
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/);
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
const npmCheck = z.discriminatedUnion("scope", [
  z.strictObject({ ...recipe, scope: z.literal("card"), cardId: id }),
  z.strictObject({ ...recipe, scope: z.literal("stage") }),
]);

export const check = z.union([npmCheck, jvmCheck]);

// Data in an approval is immutable and fully bound to the policy which interprets it.
const npmProfile = z.strictObject({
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
                part !== "" && !part.startsWith(".") && !part.endsWith(".lock"),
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
  checks: z.array(npmCheck).min(1),
  sync: z.strictObject({
    policy: z.enum(["none", "merge-pinned-main"]),
    conflictRole: z.literal("implementer"),
  }),
});
const jvmProfile = npmProfile.extend({
  version: z.literal(2),
  policyVersion: z.literal("2"),
  runtimeVersion: z.literal("2"),
  runtime: runtimeApproval,
  checks: z.array(jvmCheck).min(1),
});
function validJvmBindings(profile: z.infer<typeof jvmProfile>) {
  const { runtime, limits, roles, checks, checker } = profile;
  return (
    limits.budgetUsd === runtime.billingPolicy.executionCapUsd &&
    Object.values(roles).every(
      (role) => role.provider === "openai" && role.client === "codex",
    ) &&
    checks.every(
      ({ pins }) =>
        pins.harnessDigest === checker.digest &&
        pins.imageId === checker.imageId &&
        pins.limits.timeoutSeconds <= limits.timeoutSeconds &&
        pins.limits.outputBytes <= limits.outputBytes,
    )
  );
}
const profileSchema = z
  .discriminatedUnion("version", [npmProfile, jvmProfile])
  .superRefine((profile, context) => {
    if (profile.version === 2 && !validJvmBindings(profile))
      context.addIssue({
        code: "custom",
        message: "Inconsistent runtime, budget or checker binding",
      });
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
