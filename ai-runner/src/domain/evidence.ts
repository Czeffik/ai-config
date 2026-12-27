import { z } from "zod";
import {
  jvmMachineReceipt,
  jvmReceiptMatchesCheck,
  type JvmExpectedCheckContext,
} from "./jvm-contracts.js";
import {
  approvedProfile,
  check,
  checkAssertions,
  checkRecipeId,
  freeze,
  type DeepReadonly,
} from "./contracts.js";

const id = z.string().min(1);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);

/** These are shapes, not authority to manufacture a trusted receipt. */
const receiptFields = {
  version: z.literal(1),
  kind: z.literal("check"),
  id,
  planRef: id,
  runId: id,
  recipeId: checkRecipeId,
  attemptId: id,
  candidate: gitObject,
  checkerDigest: digest,
  imageId: digest,
  checkId: z.literal("npm-test"),
  argv: z.tuple([z.literal("npm"), z.literal("test")]),
  assertions: checkAssertions,
  observedExitCode: z.number().int(),
  observedDigest: digest.nullable(),
  passed: z.boolean(),
};
const npmReceipt = z
  .discriminatedUnion("scope", [
    z.strictObject({ ...receiptFields, scope: z.literal("card"), cardId: id }),
    z.strictObject({ ...receiptFields, scope: z.literal("stage") }),
  ])
  .refine(
    (receipt) =>
      receipt.passed ===
      (receipt.observedExitCode === 0 &&
        receipt.observedDigest === receipt.assertions[1].digest),
    { message: "Result disagrees with observed assertions" },
  )
  .transform(freeze);
export const machineReceipt = z.union([npmReceipt, jvmMachineReceipt]);
type BuildMetadata = Partial<
  Pick<
    JvmExpectedCheckContext,
    "source" | "applicationVersion" | "candidateKind"
  >
>;
export type ExpectedCheckContext = BuildMetadata &
  Readonly<{
    runId: string;
    planRef: string;
    attemptId: string;
    candidate: string;
    checkerDigest: string;
    imageId: string;
  }>;
/** Match an observation, including failures; this does not authorize a pass. */
export function receiptMatchesCheck(
  rawReceipt: unknown,
  rawCheck: unknown,
  expected: ExpectedCheckContext,
): boolean {
  const receipt = machineReceipt.safeParse(rawReceipt);
  const approved = check.safeParse(rawCheck);
  if (!receipt.success || !approved.success) return false;
  const r = receipt.data;
  const c = approved.data;
  if (r.version === 2) {
    const { source, applicationVersion, candidateKind } = expected;
    return (
      !!source &&
      !!candidateKind &&
      !!applicationVersion &&
      jvmReceiptMatchesCheck(r, c, {
        ...expected,
        source,
        candidateKind,
        applicationVersion,
      })
    );
  }
  return (
    c.name === "npm-test" &&
    r.runId === expected.runId &&
    r.planRef === expected.planRef &&
    r.attemptId === expected.attemptId &&
    r.candidate === expected.candidate &&
    r.checkerDigest === expected.checkerDigest &&
    r.imageId === expected.imageId &&
    r.scope === c.scope &&
    (r.scope !== "card" || (c.scope === "card" && r.cardId === c.cardId)) &&
    r.recipeId === c.recipeId &&
    r.checkId === c.name &&
    JSON.stringify(r.argv) === JSON.stringify(c.argv) &&
    JSON.stringify(r.assertions) === JSON.stringify(c.assertions)
  );
}
/** A matching failure is evidence, never authority to pass a gate. */
export function receiptAuthorizesPass(
  rawReceipt: unknown,
  rawCheck: unknown,
  expected: ExpectedCheckContext,
): boolean {
  const parsed = machineReceipt.safeParse(rawReceipt);
  return (
    parsed.success &&
    parsed.data.passed &&
    receiptMatchesCheck(rawReceipt, rawCheck, expected)
  );
}
export const checkReceiptBindings = z
  .array(z.strictObject({ recipeId: checkRecipeId, receiptId: id }))
  .min(1)
  .refine(
    (bindings) =>
      new Set(bindings.map((b) => b.recipeId)).size === bindings.length &&
      new Set(bindings.map((b) => b.receiptId)).size === bindings.length,
    { message: "Duplicate recipe or receipt" },
  );

// Parse entries before rebuilding the record so every own recipe key survives, including __proto__.
export const checkAttemptsByRecipe = z.preprocess(
  (value) =>
    z.util.isPlainObject(value)
      ? Reflect.ownKeys(value)
          .filter((key) =>
            Object.prototype.propertyIsEnumerable.call(value, key),
          )
          .map((key) => [key, value[key]])
      : undefined,
  z
    .array(
      z.tuple([checkRecipeId, z.string().refine((id) => id.trim().length > 0)]),
    )
    .transform((entries) => Object.fromEntries(entries)),
);

/** Validates evidence coverage only; trusted receipt provenance and other gates remain mandatory. */
export function checksEvidenceComplete(
  rawProfile: unknown,
  rawScope: unknown,
  rawBindings: unknown,
  rawReceipts: unknown,
  expected: BuildMetadata &
    Readonly<{
      runId: string;
      planRef: string;
      candidate: string;
      attempts: Readonly<Record<string, string>>;
    }>,
): boolean {
  const profile = approvedProfile.safeParse(rawProfile);
  const scope = z
    .discriminatedUnion("scope", [
      z.strictObject({ scope: z.literal("card"), cardId: id }),
      z.strictObject({ scope: z.literal("stage") }),
    ])
    .safeParse(rawScope);
  const bindings = checkReceiptBindings.safeParse(rawBindings);
  const receipts = z.array(machineReceipt).safeParse(rawReceipts);
  if (
    !profile.success ||
    !scope.success ||
    !bindings.success ||
    !receipts.success
  )
    return false;
  const approved = profile.data.checks.filter(
    (c) =>
      c.scope === scope.data.scope &&
      (c.scope !== "card" ||
        (scope.data.scope === "card" && c.cardId === scope.data.cardId)),
  );
  if (
    !approved.length ||
    approved.length !== bindings.data.length ||
    receipts.data.length !== bindings.data.length ||
    new Set(receipts.data.map((r) => r.id)).size !== receipts.data.length ||
    Object.keys(expected.attempts).length !== approved.length
  )
    return false;
  return approved.every((recipe) => {
    const binding = bindings.data.find((b) => b.recipeId === recipe.recipeId);
    const receipt = receipts.data.find((r) => r.id === binding?.receiptId);
    const attemptId = expected.attempts[recipe.recipeId];
    return (
      !!binding &&
      !!receipt &&
      Object.hasOwn(expected.attempts, recipe.recipeId) &&
      !!attemptId &&
      receiptAuthorizesPass(receipt, recipe, {
        runId: expected.runId,
        planRef: expected.planRef,
        candidate: expected.candidate,
        attemptId,
        ...(expected.candidateKind && {
          candidateKind: expected.candidateKind,
        }),
        ...(expected.source && { source: expected.source }),
        ...(expected.applicationVersion && {
          applicationVersion: expected.applicationVersion,
        }),
        checkerDigest: profile.data.checker.digest,
        imageId: profile.data.checker.imageId,
      })
    );
  });
}
export const humanAttestation = z
  .discriminatedUnion("kind", [
    z.strictObject({
      version: z.literal(1),
      kind: z.literal("plan-approval"),
      id,
      planRef: id,
      operator: id,
    }),
    z.strictObject({
      version: z.literal(1),
      kind: z.literal("acceptance"),
      id,
      planRef: id,
      operator: id,
      head: gitObject,
      verificationReceiptId: id,
    }),
  ])
  .transform(freeze);
export const roleResult = z
  .strictObject({
    version: z.literal(1),
    planRef: id,
    attemptId: id,
    outcome: z.enum(["completed", "failed", "uncertain"]),
    evidence: z.array(id).min(1),
  })
  .transform(freeze);
export type MachineReceipt = DeepReadonly<z.infer<typeof machineReceipt>>;
export type HumanAttestation = DeepReadonly<z.infer<typeof humanAttestation>>;
export type RoleResult = DeepReadonly<z.infer<typeof roleResult>>;
