import { z } from "zod";
import { freeze } from "../contract-values.js";
import type { RuntimeDiagnosticResult } from "../runtime-contracts.js";

const subscriptionPolicyVersion = 1;
const subscriptionMode = "subscription-only";
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const utcInstant = z.iso.datetime({ precision: 3 });
const subject = { accountRef: reference, entitlementRef: reference };
const policy = z.strictObject({
  version: z.number().int().positive(),
  mode: z.literal(subscriptionMode),
  ...subject,
  limitsDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
const eligibilityClaim = z
  .strictObject({ ...subject, validFrom: utcInstant, expiresAt: utcInstant })
  .refine(
    ({ validFrom, expiresAt }) => Date.parse(validFrom) < Date.parse(expiresAt),
  );
const command = z.strictObject({
  approved: policy,
  candidate: policy.extend({ mode: z.enum([subscriptionMode, "metered"]) }),
  now: utcInstant,
  precedingEffect: z.enum(["none", "verified-stopped", "unresolved"]),
  observations: z.strictObject({
    eligibility: eligibilityClaim.nullable(),
    login: z.enum(["supported", "unsupported", "unknown"]),
    isolation: z.enum(["reported-available", "unavailable", "unknown"]),
    paidFallback: z.enum(["reported-disabled", "enabled", "unknown"]),
    quota: z.enum(["available", "exhausted", "unknown"]),
  }),
});

type RuntimeCheck = Extract<
  RuntimeDiagnosticResult,
  { status: "blocked" }
>["checks"][number];
type BlockedCheck = Extract<
  RuntimeCheck,
  { status: "blocked" | "unverifiable" }
>;

function block(
  id: BlockedCheck["id"],
  reason: BlockedCheck["reason"],
  remediation: BlockedCheck["remediation"],
) {
  return freeze({ id, status: "blocked" as const, reason, remediation });
}

function validateSubscriptionInput(input: unknown) {
  return command.safeParse(input);
}

/** Classify supplied facts for a subscription candidate before any hold or dispatch. */
export function decideSubscriptionAdmission(input: unknown) {
  const parsed = validateSubscriptionInput(input);
  if (!parsed.success) return block("policy", "invalid-shape", "verify-plan");

  const { approved, candidate, now, observations, precedingEffect } =
    parsed.data;
  if (precedingEffect === "unresolved")
    return block("holds", "uncertain-effect", "reconcile-run");
  if (
    approved.version !== subscriptionPolicyVersion ||
    candidate.version !== subscriptionPolicyVersion
  )
    return block("policy", "unsupported-version", "verify-plan");
  if (
    candidate.mode !== approved.mode ||
    candidate.accountRef !== approved.accountRef ||
    candidate.entitlementRef !== approved.entitlementRef ||
    candidate.limitsDigest !== approved.limitsDigest
  )
    return block("policy", "stale-reference", "verify-plan");

  const { eligibility, login, isolation, paidFallback, quota } = observations;
  if (login !== "supported")
    return block("credential-reference", "unavailable", "verify-runtime-host");
  if (isolation !== "reported-available")
    return block("policy", "unavailable", "verify-runtime-host");
  if (paidFallback === "enabled")
    return block("policy", "unqualified-billing", "qualify-billing");
  if (paidFallback === "unknown")
    return block("billing", "unavailable", "qualify-billing");
  if (quota === "exhausted")
    return block("limits", "paused", "qualify-billing");
  if (quota === "unknown")
    return block("limits", "unavailable", "qualify-billing");

  if (eligibility === null)
    return block("billing", "missing", "qualify-billing");
  if (
    eligibility.accountRef !== approved.accountRef ||
    eligibility.entitlementRef !== approved.entitlementRef
  )
    return block("billing", "ambiguous-identity", "qualify-billing");
  const checkedAt = Date.parse(now);
  if (
    checkedAt < Date.parse(eligibility.validFrom) ||
    checkedAt >= Date.parse(eligibility.expiresAt)
  )
    return block("billing", "stale-reference", "qualify-billing");

  // Qualification found no verified per-request paid fallback block,
  // entitlement-bound settlement, or credential isolation for this runtime.
  return block("billing", "unqualified-billing", "qualify-billing");
}
