import { expect, it } from "vitest";
import { decideSubscriptionAdmission } from "../../../src/domain/delivery/subscription.js";
import { runtimeDiagnosticResult } from "../../../src/domain/runtime-contracts.js";

const approved = {
  version: 1,
  mode: "subscription-only",
  accountRef: "private-account-a",
  entitlementRef: "private-entitlement-a",
  limitsDigest: `sha256:${"a".repeat(64)}`,
};
const eligibility = {
  accountRef: approved.accountRef,
  entitlementRef: approved.entitlementRef,
  validFrom: "2026-12-27T15:00:00.000Z",
  expiresAt: "2026-12-27T16:00:00.000Z",
};
const observations = {
  login: "supported",
  isolation: "reported-available",
  paidFallback: "reported-disabled",
  quota: "available",
  eligibility,
};
const request = {
  approved,
  candidate: { ...approved },
  now: "2026-12-27T15:30:00.000Z",
  precedingEffect: "none",
  observations,
};
const qualificationGap = {
  id: "billing",
  status: "blocked",
  reason: "unqualified-billing",
  remediation: "qualify-billing",
};

it("keeps subscription admission blocked when all reported conditions look favorable", () => {
  // given: current, matching claims of eligibility, isolation and no paid fallback
  // when: evaluating offline admission
  const outcome = decideSubscriptionAdmission(request);
  // then: the installed runtime's unqualified billing check still blocks
  expect(outcome).toEqual(qualificationGap);
  expect(Object.isFrozen(outcome)).toBe(true);
  expect(
    runtimeDiagnosticResult.safeParse({
      version: 1,
      phase: "execution",
      status: "blocked",
      exitCode: 1,
      checks: [outcome],
      unprovenLiveChecks: [],
    }).success,
  ).toBe(true);
});

it("rejects unexpected self-attested authority without echoing any submitted fields", () => {
  // given: an owner asserts that the provider guarantee was verified
  const candidate = {
    ...request,
    ownerProof: {
      "private-evidence-name": "private-evidence-value",
      providerEnforcementVerified: true,
    },
  };
  // when: evaluating the claim
  const outcome = decideSubscriptionAdmission(candidate);
  // then: the strict command rejects with allowlisted diagnostic fields only
  expect(outcome).toEqual({
    status: "blocked",
    id: "policy",
    reason: "invalid-shape",
    remediation: "verify-plan",
  });
});

it.each([
  ["mode", { mode: "metered" }],
  ["account", { accountRef: "private-account-b" }],
  ["entitlement", { entitlementRef: "private-entitlement-b" }],
  ["limits", { limitsDigest: `sha256:${"b".repeat(64)}` }],
])(
  "requires fresh plan review and approval after switching %s",
  (_, change) => {
    // given: the candidate differs from the approved subscription policy
    const candidate = { ...approved, ...change };
    // when: evaluating that candidate
    const outcome = decideSubscriptionAdmission({ ...request, candidate });
    // then: the diagnostic calls for plan verification without exposing either pin
    expect(outcome).toEqual({
      status: "blocked",
      id: "policy",
      reason: "stale-reference",
      remediation: "verify-plan",
    });
  },
);

it.each([
  ["approved", { ...approved, version: 2 }],
  ["candidate", { ...approved, version: 2 }],
])("denies an unsupported %s policy version", (key, policy) => {
  // given: an otherwise matching policy marked with an unknown version
  // when: evaluating offline admission
  const outcome = decideSubscriptionAdmission({ ...request, [key]: policy });
  // then: the known version cannot adopt those pins
  expect(outcome).toEqual({
    status: "blocked",
    id: "policy",
    reason: "unsupported-version",
    remediation: "verify-plan",
  });
});

it.each([
  ["account", { accountRef: "contradictory-account" }],
  ["entitlement", { entitlementRef: "contradictory-entitlement" }],
])("denies inconsistent reported eligibility for the %s", (_, change) => {
  // given: a current eligibility claim that disagrees with the matched policies
  const supplied = {
    ...observations,
    eligibility: { ...eligibility, ...change },
  };
  // when: evaluating the claim
  const outcome = decideSubscriptionAdmission({
    ...request,
    observations: supplied,
  });
  // then: the diagnostic describes the conflict without echoing identities
  expect(outcome).toEqual({
    status: "blocked",
    id: "billing",
    reason: "ambiguous-identity",
    remediation: "qualify-billing",
  });
});

it("rejects an eligibility claim with an empty validity window", () => {
  // given: the claim expires as soon as it takes effect
  const supplied = {
    ...observations,
    eligibility: { ...eligibility, expiresAt: eligibility.validFrom },
  };
  // when: evaluating offline admission
  const outcome = decideSubscriptionAdmission({
    ...request,
    observations: supplied,
  });
  // then: a malformed validity window cannot be considered
  expect(outcome).toEqual({
    status: "blocked",
    id: "policy",
    reason: "invalid-shape",
    remediation: "verify-plan",
  });
});

it.each([
  ["has expired", eligibility.expiresAt],
  ["has yet to start", "2026-12-27T14:59:59.999Z"],
])("denies eligibility that %s", (_, now) => {
  // given: the supplied time lies outside the claimed eligibility window
  // when: evaluating offline admission
  const outcome = decideSubscriptionAdmission({ ...request, now });
  // then: starting a request requires fresh evidence
  expect(outcome).toEqual({
    status: "blocked",
    id: "billing",
    reason: "stale-reference",
    remediation: "qualify-billing",
  });
});

it.each([
  [
    "missing eligibility",
    { eligibility: null },
    "billing",
    "missing",
    "qualify-billing",
  ],
  [
    "unsupported login",
    { login: "unsupported" },
    "credential-reference",
    "unavailable",
    "verify-runtime-host",
  ],
  [
    "unavailable isolation",
    { isolation: "unavailable" },
    "policy",
    "unavailable",
    "verify-runtime-host",
  ],
  [
    "unverified credit guarantee",
    { paidFallback: "unknown" },
    "billing",
    "unavailable",
    "qualify-billing",
  ],
  [
    "paid fallback enabled",
    { paidFallback: "enabled" },
    "policy",
    "unqualified-billing",
    "qualify-billing",
  ],
  [
    "quota exhausted",
    { quota: "exhausted" },
    "limits",
    "paused",
    "qualify-billing",
  ],
  [
    "quota unknown",
    { quota: "unknown" },
    "limits",
    "unavailable",
    "qualify-billing",
  ],
])("denies admission with %s", (_, change, id, reason, remediation) => {
  // given: a specific reported barrier to subscription admission
  const supplied = { ...observations, ...change };
  // when: evaluating offline admission
  const outcome = decideSubscriptionAdmission({
    ...request,
    observations: supplied,
  });
  // then: the denial points to the reported barrier and fixed remediation
  expect(outcome).toEqual({ status: "blocked", id, reason, remediation });
});

it("reevaluates a retry after verified stop without granting new authority", () => {
  // given: the predecessor stopped and the reported window ends before the retry
  const retry = { ...request, precedingEffect: "verified-stopped" };
  const original = structuredClone(retry);
  // when: evaluating the retry before and at expiration
  const withinWindow = decideSubscriptionAdmission(retry);
  const afterWindow = decideSubscriptionAdmission({
    ...retry,
    now: eligibility.expiresAt,
  });
  // then: neither decision authorizes dispatch or consumes or releases an existing hold
  expect(withinWindow).toEqual(qualificationGap);
  expect(afterWindow).toEqual({
    status: "blocked",
    id: "billing",
    reason: "stale-reference",
    remediation: "qualify-billing",
  });
  expect(retry).toEqual(original);
});

it("returns reconciliation as the priority for an unresolved preceding effect", () => {
  // given: no confirmed prior disposition and a later expired eligibility claim
  const retry = {
    ...request,
    precedingEffect: "unresolved",
    now: eligibility.expiresAt,
  };
  // when: evaluating a repeat request
  const outcome = decideSubscriptionAdmission(retry);
  // then: preserve the hold for reconciliation and keep the result redacted
  expect(outcome).toEqual({
    status: "blocked",
    id: "holds",
    reason: "uncertain-effect",
    remediation: "reconcile-run",
  });
});
