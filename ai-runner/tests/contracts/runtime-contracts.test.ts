import { describe, expect, it } from "vitest";
import {
  relayAuthorization,
  relayCapabilityReference,
  runtimeApproval,
  runtimeConfiguration,
  runtimeDiagnosticResult,
  runtimeInstallManifest,
} from "../../src/domain/runtime-contracts.js";
import {
  runtimeBlockedDiagnostic,
  runtimeDigest,
  validRelayAuthorization,
  validRuntimeApproval,
  validRuntimeConfiguration,
  validRuntimeInstallManifest,
} from "../fixtures/runtime-contracts.js";

describe("runtime installation and approval contracts", () => {
  it("pins and freezes the shipped entrypoint, supervisor and dependency inventory", () => {
    // given: a package inventory with separately pinned native runtime metadata
    const input = validRuntimeInstallManifest();
    // when: the installer or doctor parses the manifest
    const manifest = runtimeInstallManifest.parse(input);
    // then: it can rely on a detached immutable copy of the exact inventory
    expect(manifest).toEqual(input);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.assets)).toBe(true);
    expect(Object.isFrozen(manifest.assets[0])).toBe(true);
    expect(Object.isFrozen(manifest.nativeRuntime)).toBe(true);
    expect(Object.isFrozen(input.assets)).toBe(false);
  });

  it.each([
    { version: 2 },
    { version: 0 },
    { entrypoint: "runtime/unlisted.mjs" },
    { supervisor: "runtime/worker.mjs" },
    { compositionRoot: "role-supplied-transport" },
    { executableConfig: true },
  ])("rejects altered manifest identity or authority %j", (change) => {
    // given: an incomplete or unsupported manifest
    const input = { ...validRuntimeInstallManifest(), ...change };
    // when: it is parsed
    // then: it cannot describe an installable package
    expect(runtimeInstallManifest.safeParse(input).success).toBe(false);
  });

  it.each([
    { path: "runtime/index.mjs" },
    { path: "Runtime/Index.mjs" },
    { path: "runtime/../worker.mjs" },
    { path: "/runtime/worker.mjs" },
    { mode: "0755" },
    { digest: "mutable-tag" },
    { authorization: "SYNTHETIC_SECRET_SENTINEL" },
  ])("rejects ambiguous or unprotected runtime assets %j", (change) => {
    // given: a duplicate path, unbound file or nested unsupported data
    const input = validRuntimeInstallManifest();
    input.assets[1] = { ...input.assets[1]!, ...change };
    // when: it is parsed
    // then: the package's asset inventory is rejected
    expect(runtimeInstallManifest.safeParse(input).success).toBe(false);
  });

  it("keeps the approved spending allocations exact at the total cap", () => {
    // given: two decimal allocations whose sum is exactly the total cap
    const input = validRuntimeApproval();
    // when: approval pins are parsed
    const approval = runtimeApproval.parse(input);
    // then: the exact decimal strings and source pins are immutable
    expect(approval).toEqual(input);
    expect(Object.isFrozen(approval.billingPolicy)).toBe(true);
    expect(Object.isFrozen(approval.billingPolicy.pricingSource)).toBe(true);
  });

  it.each([
    { totalCapUsd: "0.2999999999999999999" },
    { draftCapUsd: 0.1 },
    { draftCapUsd: "-0.1" },
    { executionCapUsd: "2e-1" },
    { executionCapUsd: null },
    { fallback: "estimated" },
  ])("rejects an invalid or overallocated budget %j", (change) => {
    // given: a runtime pin with an invalid spending envelope
    const input = validRuntimeApproval();
    // when: the pins are parsed
    // then: unsupported or imprecise amounts cannot authorize a request
    expect(
      runtimeApproval.safeParse({
        ...input,
        billingPolicy: { ...input.billingPolicy, ...change },
      }).success,
    ).toBe(false);
  });

  it("accepts only scoped credential metadata for the pinned billing account", () => {
    // given: valid configuration with a private host credential reference
    const input = validRuntimeConfiguration();
    // when: the configuration is parsed
    const configuration = runtimeConfiguration.parse(input);
    // then: the scope is immutable and altered references are rejected
    expect(Object.isFrozen(configuration.credential)).toBe(true);
    for (const change of [
      { accountId: "unrelated-account" },
      { path: "relative/provider" },
      { path: "/var/private/../provider" },
      { contents: "SYNTHETIC_SECRET_SENTINEL" },
      { kind: "environment" },
    ]) {
      expect(
        runtimeConfiguration.safeParse({
          ...input,
          credential: { ...input.credential, ...change },
        }).success,
      ).toBe(false);
    }
    expect(
      runtimeConfiguration.safeParse({
        ...input,
        approval: {
          ...input.approval,
          issuerId: "sk-fixture-" + "0".repeat(20),
        },
      }).success,
    ).toBe(false);
  });

  it.each([
    { url: "https://api.openai.com/v1/responses?debug=1" },
    { url: "https://api.openai.com/v1/chat/completions" },
    { url: "https://fixture@api.openai.com/v1/responses" },
    { url: "http://api.openai.com/v1/responses" },
    { method: "GET" },
    { redirects: "follow" },
    { headers: { authorization: "SYNTHETIC_SECRET_SENTINEL" } },
  ])("rejects broadened provider endpoint policy %j", (change) => {
    // given: a configuration requesting additional transport authority
    const input = validRuntimeConfiguration();
    // when: its endpoint policy is parsed
    // then: only the exact configured exchange can be represented
    expect(
      runtimeConfiguration.safeParse({
        ...input,
        endpoint: { ...input.endpoint, ...change },
      }).success,
    ).toBe(false);
  });

  it("recognizes a loopback fixture endpoint separately from production", () => {
    // given: a synthetic protocol endpoint and the same route on a remote host
    const input = validRuntimeConfiguration();
    const endpoint = {
      ...input.endpoint,
      kind: "loopback-fixture",
      url: "http://127.0.0.1:8000/v1/responses",
    };
    // when: endpoint policies are parsed
    // then: the fixture is limited to loopback and an exact port and route
    expect(
      runtimeConfiguration.safeParse({ ...input, endpoint, credential: null })
        .success,
    ).toBe(true);
    expect(runtimeConfiguration.safeParse({ ...input, endpoint }).success).toBe(
      false,
    );
    expect(
      runtimeConfiguration.safeParse({ ...input, credential: null }).success,
    ).toBe(false);
    for (const url of [
      "http://192.0.2.1:8000/v1/responses",
      "http://127.0.0.1:65536/v1/responses",
      "http://127.0.0.1:0/v1/responses",
      "http://127.0.0.1:8000/v1/responses/../responses",
    ]) {
      expect(
        runtimeConfiguration.safeParse({
          ...input,
          credential: null,
          endpoint: { ...endpoint, url },
        }).success,
      ).toBe(false);
    }
  });
});

describe("relay contract", () => {
  it("binds a single reserved read-only draft attempt to its request authorization", () => {
    // given: a synthetic trusted attempt and matching hold for one upstream request
    const input = validRelayAuthorization();
    // when: the relay decodes the combined authorization
    const authorized = relayAuthorization.parse(input);
    // then: the attempt, capability reference and spend hold are immutable
    expect(authorized).toEqual(input);
    expect(Object.isFrozen(authorized.attempt.binding)).toBe(true);
    expect(Object.isFrozen(authorized.attempt.capability)).toBe(true);
    expect(Object.isFrozen(authorized.spending)).toBe(true);
  });

  it.each([
    { runId: "another-run" },
    { planRef: runtimeDigest("0") },
    { reservationId: "another-reservation" },
    { assignmentId: "another-assignment" },
    { attemptId: "another-attempt" },
    { sessionId: "another-session" },
    { purpose: "execution" },
  ])("rejects cross-attempt spending authorization %j", (change) => {
    // given: a well-formed authorization for a different relay identity
    const input = validRelayAuthorization();
    // when: it is paired with this reserved attempt
    expect(
      relayAuthorization.safeParse({
        ...input,
        spending: {
          ...input.spending,
          binding: { ...input.spending.binding, ...change },
        },
      }).success,
    ).toBe(false);
  });

  it.each([
    { projectionDigest: runtimeDigest("0") },
    { capabilityId: "stale-capability-reference" },
    {
      endpoint: {
        kind: "loopback-fixture",
        url: "http://127.0.0.1:8000/v1/responses",
        method: "POST",
        redirects: "deny",
      },
    },
    { requestDigest: "unknown" },
    { ceilingUsd: "0.10000000000000000001" },
    { ceilingUsd: "unknown" },
    { retryOf: "another-request" },
  ])("rejects altered request authority %j", (change) => {
    // given: an altered authorization for this attempt
    const input = validRelayAuthorization();
    // when: it is paired with the reserved attempt
    // then: the change cannot transfer or extend the authorization
    expect(
      relayAuthorization.safeParse({
        ...input,
        spending: { ...input.spending, ...change },
      }).success,
    ).toBe(false);
  });

  it("rejects a draft implementer or writable draft projection", () => {
    // given: an otherwise matching attempt
    const input = validRelayAuthorization();
    const binding = { ...input.attempt.binding, role: "implementer" };
    // when: both the attempt and spending authorization request draft implementation
    expect(
      relayAuthorization.safeParse({
        ...input,
        attempt: { ...input.attempt, binding },
        spending: { ...input.spending, binding },
      }).success,
    ).toBe(false);
    // and: a draft reviewer requests a writable projection
    expect(
      relayAuthorization.safeParse({
        ...input,
        attempt: {
          ...input.attempt,
          projection: { ...input.attempt.projection, access: "read-write" },
        },
      }).success,
    ).toBe(false);
  });

  it("admits a conflict-resolution attempt only with a read-only projection", () => {
    // given: a matched execution attempt and hold for conflict-resolution advice
    const input = validRelayAuthorization();
    const binding = {
      ...input.attempt.binding,
      purpose: "execution",
      role: "conflict-resolution",
    };
    const attempt = { ...input.attempt, binding };
    const spending = { ...input.spending, binding };
    // when: the relay parses read-only and writable projections
    // then: only the read-only projection can be used for conflict resolution
    expect(
      relayAuthorization.safeParse({ ...input, attempt, spending }).success,
    ).toBe(true);
    expect(
      relayAuthorization.safeParse({
        ...input,
        attempt: {
          ...attempt,
          projection: { ...attempt.projection, access: "read-write" },
        },
        spending,
      }).success,
    ).toBe(false);
  });

  it("applies the execution cap to an execution attempt", () => {
    // given: an implementer with a matching read-write projection and hold at the cap
    const input = validRelayAuthorization();
    const binding = {
      ...input.attempt.binding,
      purpose: "execution",
      role: "implementer",
    };
    const attempt = {
      ...input.attempt,
      binding,
      projection: { ...input.attempt.projection, access: "read-write" },
    };
    const spending = { ...input.spending, binding, ceilingUsd: "0.2" };
    // when: the authorization is parsed
    // then: the exact execution cap is accepted and a higher amount is rejected
    expect(
      relayAuthorization.safeParse({ ...input, attempt, spending }).success,
    ).toBe(true);
    expect(
      relayAuthorization.safeParse({
        ...input,
        attempt,
        spending: { ...spending, ceilingUsd: "0.21" },
      }).success,
    ).toBe(false);
  });

  it.each([
    { expiresAt: "2026-12-27T15:02:00.000Z" },
    { expiresAt: "2026-12-27T15:00:00.000Z" },
    { expiresAt: "2026-12-27T14:59:59.999Z" },
    { expiresAt: "15:01" },
    { token: "SYNTHETIC_SECRET_SENTINEL" },
  ])("rejects unbounded or secret-bearing capability records %j", (change) => {
    // given: a reference substituted with invalid expiry or raw authentication material
    const input = validRelayAuthorization().attempt.capability;
    // when: the reference is parsed
    // then: only a metadata reference with an ordered short lifetime is allowed
    expect(
      relayCapabilityReference.safeParse({ ...input, ...change }).success,
    ).toBe(false);
  });
});

describe("runtime diagnosis contracts", () => {
  it("keeps structured observations and outstanding live checks in a blocked diagnostic", () => {
    // given: a runtime diagnostic with safe observed and required values
    const input = runtimeBlockedDiagnostic();
    // when: it is parsed
    const result = runtimeDiagnosticResult.parse(input);
    // then: the readiness result preserves stable IDs and cannot be mutated
    expect(result).toEqual(input);
    expect(Object.isFrozen(result)).toBe(true);
    if (result.status !== "blocked")
      throw new Error("Expected blocked diagnosis");
    expect(Object.isFrozen(result.checks)).toBe(true);
    expect(Object.isFrozen(result.checks[0])).toBe(true);
    expect(Object.isFrozen(result.unprovenLiveChecks)).toBe(true);
  });

  it("represents met local prerequisites and invalid usage with separate exit codes", () => {
    // given: a local readiness result and a usage error
    const { checks, ...input } = runtimeBlockedDiagnostic();
    // when: both records are parsed
    // then: met local checks retain their scope and usage errors carry no observations
    expect(
      runtimeDiagnosticResult.safeParse({
        ...input,
        phase: "draft",
        status: "ready",
        exitCode: 0,
        checks: [
          {
            id: "runtime-assets",
            status: "met",
            observed: checks[0]?.required,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      runtimeDiagnosticResult.safeParse({
        version: 1,
        status: "usage-error",
        exitCode: 2,
        reason: "invalid-arguments",
      }).success,
    ).toBe(true);
  });

  it.each([
    "sk-proj-0123456789abcdefghijklmno",
    "SYNTHETIC_PRIVATE_INPUT_MARKER",
  ])("keeps private keys out of rejected diagnostic issues (%#)", (key) => {
    const parsed = runtimeDiagnosticResult.safeParse({
      ...runtimeBlockedDiagnostic(),
      [key]: true,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success)
      expect(JSON.stringify(parsed.error.issues)).not.toContain(key);
  });

  it("rejects contradictory readiness, duplicate checks and raw diagnostics", () => {
    // given: a blocked diagnostic
    const input = runtimeBlockedDiagnostic();
    // when: its status, duplicate inputs or extra observations are parsed
    // then: misleading or unredacted diagnostics cannot be emitted
    for (const change of [
      { status: "ready", exitCode: 0 },
      { exitCode: 0 },
      { checks: [...input.checks, ...input.checks] },
      { unprovenLiveChecks: ["provider-correlation", "provider-correlation"] },
      { checks: [{ ...input.checks[0], reason: "SYNTHETIC_SECRET_SENTINEL" }] },
      {
        checks: [
          {
            ...input.checks[0],
            observed: { kind: "raw", value: "SYNTHETIC_SECRET_SENTINEL" },
          },
        ],
      },
      { rawError: "SYNTHETIC_SECRET_SENTINEL" },
    ]) {
      expect(
        runtimeDiagnosticResult.safeParse({ ...input, ...change }).success,
      ).toBe(false);
    }
  });
});
