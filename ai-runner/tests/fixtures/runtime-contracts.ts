export const runtimeDigest = (digit: string) => "sha256:" + digit.repeat(64);

export function validRuntimeApproval() {
  return {
    packageDigest: runtimeDigest("a"),
    issuerId: "local-runtime-issuer",
    billingPolicy: {
      totalCapUsd: "0.3",
      draftCapUsd: "0.1",
      executionCapUsd: "0.2",
      pricingSource: {
        kind: "verified-meter" as const,
        accountId: "fixture-account",
        termsDigest: runtimeDigest("b"),
      },
    },
  };
}

export function validRuntimeInstallManifest() {
  return {
    version: 1 as const,
    packageDigest: runtimeDigest("a"),
    compositionRoot: "ai-runner-role-runtime" as const,
    entrypoint: "runtime/index.mjs",
    supervisor: "bin/supervisor",
    assets: [
      { path: "runtime/index.mjs", digest: runtimeDigest("c"), mode: "0400" },
      { path: "runtime/worker.mjs", digest: runtimeDigest("d"), mode: "0400" },
      { path: "bin/supervisor", digest: runtimeDigest("e"), mode: "0500" },
    ],
    nativeRuntime: {
      sdkVersion: "0.180.0",
      cliVersion: "0.180.0",
      cliDigest: runtimeDigest("1"),
      imageId: runtimeDigest("2"),
    },
  };
}

export function validRuntimeConfiguration() {
  return {
    version: 1 as const,
    approval: validRuntimeApproval(),
    policyDigest: runtimeDigest("3"),
    credential: {
      kind: "owner-file" as const,
      accountId: "fixture-account",
      path: "/var/private/runtime/credentials/provider",
    },
    endpoint: {
      kind: "openai-responses" as const,
      url: "https://api.openai.com/v1/responses",
      method: "POST" as const,
      redirects: "deny" as const,
    },
  };
}

export function validRelayAuthorization() {
  const { approval, endpoint, policyDigest } = validRuntimeConfiguration();
  const binding = {
    purpose: "draft-review" as const,
    role: "reviewer" as const,
    runId: "run-1",
    planRef: runtimeDigest("4"),
    reservationId: "reservation-1",
    assignmentId: "assignment-1",
    attemptId: "attempt-1",
    sessionId: "independent-session-1",
  };
  return {
    version: 1 as const,
    attempt: {
      version: 1 as const,
      compositionRoot: "ai-runner-role-runtime" as const,
      binding,
      projection: {
        digest: runtimeDigest("5"),
        policyDigest,
        runtimeInstanceId: "instance-1",
        access: "read-only" as const,
      },
      capability: {
        id: "capability-reference-1",
        issuedAt: "2026-12-27T15:00:00.000Z",
        expiresAt: "2026-12-27T15:01:00.000Z",
      },
      endpoint,
      approval,
    },
    spending: {
      version: 1 as const,
      binding: { ...binding },
      projectionDigest: runtimeDigest("5"),
      capabilityId: "capability-reference-1",
      endpoint: { ...endpoint },
      authorizationId: "spending-reservation-1",
      requestId: "request-1",
      requestDigest: runtimeDigest("6"),
      ceilingUsd: "0.01",
      boundEvidenceDigest: runtimeDigest("7"),
    },
  };
}

export function runtimeBlockedDiagnostic() {
  return {
    version: 1 as const,
    phase: "execution" as const,
    status: "blocked" as const,
    exitCode: 1 as const,
    checks: [
      {
        id: "runtime-assets",
        status: "blocked",
        reason: "digest-mismatch",
        remediation: "verify-installation",
        observed: { kind: "digest", value: runtimeDigest("8") },
        required: { kind: "digest", value: runtimeDigest("9") },
      },
    ],
    unprovenLiveChecks: ["provider-correlation", "billing-reconciliation"],
  };
}
