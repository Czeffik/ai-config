import { z } from "zod";
import { isCredential, containsCredential } from "./contract-values.js";
import { usdAmount } from "./usage.js";

const version = z.literal(1);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const metadataId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
  .refine((value) => !isCredential(value));
const releaseVersion = z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/);
const compositionRoot = z.literal("ai-runner-role-runtime");

function pathSegments(path: string) {
  return path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

const assetPath = z
  .string()
  .regex(/^[A-Za-z0-9._/@+-]+$/)
  .refine(pathSegments)
  .refine((path) => !isCredential(path));

const ownerPath = z
  .string()
  .startsWith("/")
  .refine(
    (path) =>
      pathSegments(path.slice(1)) &&
      [...path].every(
        (character) => character >= " " && character !== "\x7f",
      ) &&
      !isCredential(path),
  );

export const scopedCredentialReference = z
  .strictObject({
    kind: z.literal("owner-file"),
    accountId: metadataId,
    path: ownerPath,
  })
  .readonly();

/** The referenced terms and account eligibility require independent verification. */
export const runtimePricingSource = z
  .strictObject({
    kind: z.enum(["provider-receipt", "verified-meter"]),
    accountId: metadataId,
    termsDigest: digest,
  })
  .readonly();

function withinUsd(amounts: readonly string[], ceiling: string): boolean {
  const scale = Math.max(
    ...[...amounts, ceiling].map((amount) => amount.split(".")[1]?.length ?? 0),
  );
  const units = (amount: string) => {
    const [whole, fraction = ""] = amount.split(".");
    return BigInt(whole + fraction.padEnd(scale, "0"));
  };
  return (
    amounts.reduce((sum, amount) => sum + units(amount), 0n) <= units(ceiling)
  );
}

export const runtimeBillingPolicy = z
  .strictObject({
    totalCapUsd: usdAmount,
    draftCapUsd: usdAmount,
    executionCapUsd: usdAmount,
    pricingSource: runtimePricingSource,
  })
  .refine(
    ({ draftCapUsd, executionCapUsd, totalCapUsd }) =>
      withinUsd([draftCapUsd, executionCapUsd], totalCapUsd),
    {
      message: "Draft and execution allocations exceed the total cap",
      when: ({ issues }) => issues.length === 0,
    },
  )
  .readonly();

/** Pins for an approved profile. Admission must verify these against the installed runtime. */
export const runtimeApproval = z
  .strictObject({
    packageDigest: digest,
    issuerId: metadataId,
    billingPolicy: runtimeBillingPolicy,
  })
  .readonly();
export type RuntimeApproval = z.infer<typeof runtimeApproval>;

const runtimeAsset = z
  .strictObject({
    path: assetPath,
    digest,
    mode: z.enum(["0400", "0500"]),
  })
  .readonly();

const installedNativeRuntime = z
  .strictObject({
    sdkVersion: releaseVersion,
    cliVersion: releaseVersion,
    cliDigest: digest,
    imageId: digest,
  })
  .readonly();

/** Package identity covers shipped payload. Verify actual files and their custody before loading. */
export const runtimeInstallManifest = z
  .strictObject({
    version,
    packageDigest: digest,
    compositionRoot,
    entrypoint: assetPath,
    supervisor: assetPath,
    assets: z.array(runtimeAsset).min(1).readonly(),
    nativeRuntime: installedNativeRuntime,
  })
  .refine(
    ({ assets }) =>
      new Set(assets.map(({ path }) => path.toLowerCase())).size ===
      assets.length,
    { message: "Duplicate asset path" },
  )
  .refine(
    ({ entrypoint, supervisor, assets }) =>
      entrypoint !== supervisor &&
      assets.some(({ path }) => path === entrypoint) &&
      assets.some(({ path, mode }) => path === supervisor && mode === "0500"),
    {
      message:
        "Entrypoint and executable supervisor must be distinct pinned assets",
    },
  )
  .readonly();
export type RuntimeInstallManifest = z.infer<typeof runtimeInstallManifest>;

const endpointFields = {
  method: z.literal("POST"),
  redirects: z.literal("deny"),
};
const loopbackResponses = z.string().refine((url) => {
  const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/v1\/responses$/.exec(
    url,
  )?.[1];
  return port !== undefined && Number(port) <= 65535;
}, "Expected exact loopback fixture Responses endpoint");

export const relayEndpointPolicy = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("openai-responses"),
      url: z.literal("https://api.openai.com/v1/responses"),
      ...endpointFields,
    }),
    z.strictObject({
      kind: z.literal("loopback-fixture"),
      url: loopbackResponses,
      ...endpointFields,
    }),
  ])
  .readonly();

/** The trusted dispatcher owns transport selection and reads credentials only for admitted attempts. */
export const runtimeConfiguration = z
  .strictObject({
    version,
    approval: runtimeApproval,
    policyDigest: digest,
    credential: scopedCredentialReference.nullable(),
    endpoint: relayEndpointPolicy,
  })
  .refine(
    ({ approval, credential, endpoint }) =>
      endpoint.kind === "loopback-fixture"
        ? credential === null
        : credential?.accountId ===
          approval.billingPolicy.pricingSource.accountId,
    {
      path: ["credential"],
      message:
        "Production requires a credential reference for the billing account. Fixture transport requires a null credential",
    },
  )
  .readonly();
export type RuntimeConfiguration = z.infer<typeof runtimeConfiguration>;

const utcInstant = z.iso.datetime({ precision: 3 });
export const maxRelayCapabilityLifetimeMs = 60_000;

/** The reference resolves in a trusted relay. Authentication material stays outside this record. */
export const relayCapabilityReference = z
  .strictObject({
    id: metadataId,
    issuedAt: utcInstant,
    expiresAt: utcInstant,
  })
  .refine(
    ({ issuedAt, expiresAt }) => {
      const lifetime = Date.parse(expiresAt) - Date.parse(issuedAt);
      return lifetime > 0 && lifetime <= maxRelayCapabilityLifetimeMs;
    },
    { message: "Capability must expire within its bounded lifetime" },
  )
  .readonly();

const relayBinding = z
  .strictObject({
    purpose: z.enum(["draft-review", "execution"]),
    role: z.enum([
      "implementer",
      "reviewer",
      "correction",
      "conflict-resolution",
    ]),
    runId: metadataId,
    planRef: digest,
    reservationId: metadataId,
    assignmentId: metadataId,
    attemptId: metadataId,
    sessionId: metadataId,
  })
  .refine(
    ({ purpose, role }) => purpose === "execution" || role === "reviewer",
    { message: "Draft review admits only a reviewer" },
  )
  .readonly();

const verifiedProjection = z
  .strictObject({
    digest,
    policyDigest: digest,
    runtimeInstanceId: metadataId,
    access: z.enum(["read-only", "read-write"]),
  })
  .readonly();

export const relayAttempt = z
  .strictObject({
    version,
    compositionRoot,
    binding: relayBinding,
    projection: verifiedProjection,
    capability: relayCapabilityReference,
    endpoint: relayEndpointPolicy,
    approval: runtimeApproval,
  })
  .refine(
    ({ binding, projection }) =>
      projection.access === "read-only" ||
      (binding.role !== "reviewer" && binding.role !== "conflict-resolution"),
    {
      message:
        "Review and conflict-resolution projections require read-only access",
    },
  )
  .readonly();
export type RelayAttempt = z.infer<typeof relayAttempt>;

/** The authorization ID names the durable hold for exactly one upstream send. Each retry needs a new hold. */
export const relaySpendingAuthorization = z
  .strictObject({
    version,
    binding: relayBinding,
    projectionDigest: digest,
    capabilityId: metadataId,
    endpoint: relayEndpointPolicy,
    authorizationId: metadataId,
    requestId: metadataId,
    requestDigest: digest,
    ceilingUsd: usdAmount,
    boundEvidenceDigest: digest,
  })
  .readonly();
export type RelaySpendingAuthorization = z.infer<
  typeof relaySpendingAuthorization
>;

/** Parse consistency before independently authenticating the capability and consuming the current hold. */
export const relayAuthorization = z
  .strictObject({
    version,
    attempt: relayAttempt,
    spending: relaySpendingAuthorization,
  })
  .refine(
    ({ attempt, spending }) =>
      attempt.binding.purpose === spending.binding.purpose &&
      attempt.binding.role === spending.binding.role &&
      attempt.binding.runId === spending.binding.runId &&
      attempt.binding.planRef === spending.binding.planRef &&
      attempt.binding.reservationId === spending.binding.reservationId &&
      attempt.binding.assignmentId === spending.binding.assignmentId &&
      attempt.binding.attemptId === spending.binding.attemptId &&
      attempt.binding.sessionId === spending.binding.sessionId &&
      attempt.projection.digest === spending.projectionDigest &&
      attempt.capability.id === spending.capabilityId &&
      attempt.endpoint.kind === spending.endpoint.kind &&
      attempt.endpoint.url === spending.endpoint.url,
    {
      message:
        "Spending authorization does not match the reserved relay attempt",
    },
  )
  .refine(
    ({ attempt, spending }) => {
      const { draftCapUsd, executionCapUsd } = attempt.approval.billingPolicy;
      const cap =
        attempt.binding.purpose === "draft-review"
          ? draftCapUsd
          : executionCapUsd;
      return withinUsd([spending.ceilingUsd], cap);
    },
    {
      message: "Request ceiling exceeds the approved allocation",
      when: ({ issues }) => issues.length === 0,
    },
  )
  .readonly();
export type RelayAuthorization = z.infer<typeof relayAuthorization>;

const diagnosticPhase = z.enum(["draft", "review", "execution", "recovery"]);
const diagnosticCheckId = z.enum([
  "launcher",
  "pinned-build",
  "git-baseline",
  "task-custody",
  "configuration",
  "runtime-assets",
  "credential-reference",
  "model",
  "billing",
  "policy",
  "docker-binary",
  "docker-socket",
  "images",
  "jdk",
  "jvm-tool",
  "wrapper",
  "cache",
  "probes",
  "guidance",
  "limits",
  "schema",
  "writer",
  "holds",
]);
const blockedReason = z.enum([
  "missing",
  "unsupported-version",
  "invalid-shape",
  "symlink",
  "wrong-owner",
  "invalid-permissions",
  "digest-mismatch",
  "ambiguous-identity",
  "unavailable",
  "stale-reference",
  "paused",
  "uncertain-effect",
  "unqualified-billing",
]);
const invalidUsage = z.literal("invalid-arguments");
export const runtimeDiagnosticReason = z.union([blockedReason, invalidUsage]);

const diagnosticRemediation = z.enum([
  "verify-installation",
  "verify-configuration",
  "verify-repository",
  "verify-credential-reference",
  "qualify-billing",
  "verify-runtime-host",
  "verify-jvm-inputs",
  "verify-plan",
  "reconcile-run",
]);
const diagnosticValue = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("digest"), value: digest }),
    z.strictObject({ kind: z.literal("version"), value: releaseVersion }),
    z.strictObject({ kind: z.literal("amount-usd"), value: usdAmount }),
    z.strictObject({
      kind: z.literal("count"),
      value: z.number().int().nonnegative(),
    }),
    z.strictObject({ kind: z.literal("present"), value: z.boolean() }),
  ])
  .readonly();
const diagnosticObservation = {
  id: diagnosticCheckId,
  observed: diagnosticValue.optional(),
  required: diagnosticValue.optional(),
};
const diagnosticCheck = z
  .discriminatedUnion("status", [
    z.strictObject({
      ...diagnosticObservation,
      status: z.literal("met"),
    }),
    z.strictObject({
      ...diagnosticObservation,
      status: z.enum(["blocked", "unverifiable"]),
      reason: blockedReason,
      remediation: diagnosticRemediation,
    }),
  ])
  .readonly();
const unprovenLiveCheck = z.enum([
  "runtime-containment",
  "provider-correlation",
  "billing-reconciliation",
]);
const diagnosticFields = {
  version,
  phase: diagnosticPhase,
  checks: z
    .array(diagnosticCheck)
    .min(1)
    .refine(
      (checks) => new Set(checks.map(({ id }) => id)).size === checks.length,
      { message: "Duplicate diagnostic check" },
    )
    .readonly(),
  unprovenLiveChecks: z
    .array(unprovenLiveCheck)
    .refine((checks) => new Set(checks).size === checks.length, {
      message: "Duplicate unproven live check",
    })
    .readonly(),
};

/** Readiness is scoped to the requested phase. Results carry only allowed diagnostic metadata. */
const diagnosticResult = z
  .discriminatedUnion("status", [
    z.strictObject({
      ...diagnosticFields,
      status: z.literal("ready"),
      exitCode: z.literal(0),
    }),
    z.strictObject({
      ...diagnosticFields,
      status: z.literal("blocked"),
      exitCode: z.literal(1),
    }),
    z.strictObject({
      version,
      status: z.literal("usage-error"),
      exitCode: z.literal(2),
      reason: invalidUsage,
    }),
  ])
  .refine(
    (result) =>
      result.status === "usage-error" ||
      (result.status === "ready") ===
        result.checks.every(({ status }) => status === "met"),
    { message: "Readiness disagrees with local check outcomes" },
  )
  .readonly();
function validateDiagnosticResult(value: unknown, ctx: z.RefinementCtx) {
  const parsed = diagnosticResult.safeParse(value);
  if (parsed.success && !containsCredential(parsed.data)) return parsed.data;
  ctx.addIssue({ code: "custom", message: "Invalid diagnostic result" });
  return z.NEVER;
}
export const runtimeDiagnosticResult = z
  .unknown()
  .transform(validateDiagnosticResult);
export type RuntimeDiagnosticResult = z.infer<typeof runtimeDiagnosticResult>;
