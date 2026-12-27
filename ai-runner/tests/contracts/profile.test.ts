import { describe, expect, it } from "vitest";
import { approvedProfile, outcome } from "../../src/domain/contracts.js";
import { validProfile } from "../fixtures.js";

describe("approved profile contract", () => {
  it("accepts a pinned profile and rejects changes to frozen checks", () => {
    // given: an approved, synthetic profile with card and stage checks
    const profile = validProfile();
    const [card, stage] = profile.checks;
    // when: both complete and invalid forms are parsed
    // then: unsupported checks, commands and assertions are rejected
    const parsed = approvedProfile.parse(profile);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.roles.implementer)).toBe(true);
    expect(Object.isFrozen(parsed.checks)).toBe(true);
    expect(
      approvedProfile.safeParse({
        ...profile,
        checks: [{ ...card, name: "unknown" }, stage],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        checks: [{ ...card, argv: ["sh", "-c", "echo pass"] }, stage],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        checks: [{ ...card, cardId: "" }, stage],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        checks: [{ ...card, assertions: ["exit-zero"] }, stage],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        checks: [
          {
            ...card,
            assertions: [
              "exit-zero",
              {
                kind: "file-sha256",
                path: "../secret",
                digest: "sha256:" + "a".repeat(64),
              },
            ],
          },
          stage,
        ],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        checks: [{ command: "echo pass" }, stage],
      }).success,
    ).toBe(false);
  });
  it("requires supported policy, explicit identity, budget, safe paths and every check scope", () => {
    // given: the same approved profile
    const profile = validProfile();
    expect(
      approvedProfile.safeParse({
        ...profile,
        roles: {
          ...profile.roles,
          reviewer: { model: "fixture", effort: "high" },
        },
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        cards: [{ id: "card-1", allowedFiles: ["../outside/**"] }],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        cards: [{ id: "card-1", allowedFiles: [] }],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        cards: [{ id: "card-1", allowedFiles: ["private/**"] }],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        consumers: { candidate: 2, usage: 0, review: 1, worktree: 0 },
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({ ...profile, consumers: {} }).success,
    ).toBe(false);
    // when: required bindings are changed or omitted
    // then: each invalid form is rejected
    expect(
      approvedProfile.safeParse({ ...profile, policyVersion: "unknown" })
        .success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({ ...profile, secret: "token" }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({ ...profile, identity: undefined }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({ ...profile, checks: [profile.checks[0]] })
        .success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        cards: [{ id: "other", allowedFiles: ["src/**"] }],
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        limits: { ...profile.limits, budgetUsd: "-1" },
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({ ...profile, allowedFiles: ["../outside/**"] })
        .success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({ ...profile, allowedFiles: ["/absolute/**"] })
        .success,
    ).toBe(false);
  });
  it("accepts immutable outcome evidence and rejects an unlinked success", () => {
    // given: a successful transition with evidence
    const result = {
      version: 1,
      kind: "accepted",
      eventId: "event-1",
      transitionId: "tx-1",
      evidence: ["receipt-1"],
    };
    // when: both complete and incomplete outcomes are parsed
    // then: a success needs its evidence link
    const parsed = outcome.parse(result);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.evidence)).toBe(true);
    expect(outcome.safeParse({ ...result, evidence: [] }).success).toBe(false);
  });
  it("rejects credential-bearing provider identifiers and sync to main", () => {
    const profile = validProfile();
    expect(
      approvedProfile.safeParse({
        ...profile,
        roles: {
          ...profile.roles,
          implementer: {
            ...profile.roles.implementer,
            provider: "https://user:fake-secret@example.test",
          },
        },
      }).success,
    ).toBe(false);
    expect(
      approvedProfile.safeParse({
        ...profile,
        target: { ...profile.target, branch: "main" },
      }).success,
    ).toBe(false);
  });
  it("rejects duplicate check identities in a scope", () => {
    const profile = validProfile();
    expect(
      approvedProfile.safeParse({
        ...profile,
        checks: [...profile.checks, profile.checks[0]],
      }).success,
    ).toBe(false);
  });
  it.each(["implementer", "reviewer"] as const)(
    "rejects credentials in every %s role identifier",
    (role) => {
      const profile = validProfile();
      for (const field of ["provider", "client", "model", "effort"]) {
        expect(
          approvedProfile.safeParse({
            ...profile,
            roles: {
              ...profile.roles,
              [role]: {
                ...profile.roles[role],
                [field]: "https://user:fake-secret@example.test",
              },
            },
          }).success,
        ).toBe(false);
      }
    },
  );
  it.each(["none", "merge-pinned-main"])(
    "rejects main as target regardless of sync %s",
    (policy) => {
      const profile = validProfile();
      for (const branch of ["main", "refs/heads/main"]) {
        expect(
          approvedProfile.safeParse({
            ...profile,
            target: { ...profile.target, branch },
            sync: { ...profile.sync, policy },
          }).success,
        ).toBe(false);
      }
    },
  );
  it.each(["implementer", "reviewer"] as const)(
    "rejects recognizable secrets in every %s field",
    (role) => {
      const profile = validProfile();
      for (const field of ["provider", "client", "model", "effort"]) {
        expect(
          approvedProfile.safeParse({
            ...profile,
            roles: {
              ...profile.roles,
              [role]: {
                ...profile.roles[role],
                [field]: "sk-proj-" + "X".repeat(90),
              },
            },
          }).success,
        ).toBe(false);
      }
    },
  );
  it("rejects recognizable secrets anywhere in a profile, including delimited values", () => {
    const profile = validProfile();
    const secret = "sk-proj-" + "X".repeat(90);
    const cases = [
      { ...profile, id: secret },
      { ...profile, identity: { ...profile.identity, operator: secret } },
      { ...profile, identity: { ...profile.identity, gitName: secret } },
      { ...profile, target: { ...profile.target, branch: secret } },
      {
        ...profile,
        checks: [{ ...profile.checks[0], recipeId: secret }, profile.checks[1]],
      },
      {
        ...profile,
        roles: {
          ...profile.roles,
          reviewer: { ...profile.roles.reviewer, model: "openai/" + secret },
        },
      },
      { ...profile, allowedFiles: ["src/" + secret + "/**"] },
    ];
    for (const candidate of cases)
      expect(approvedProfile.safeParse(candidate).success).toBe(false);
  });
  it("accepts ordinary identifiers and short credential-like labels", () => {
    const profile = validProfile();
    expect(
      approvedProfile.safeParse({
        ...profile,
        id: "sk-project-fixture",
        roles: {
          ...profile.roles,
          reviewer: {
            ...profile.roles.reviewer,
            model: "openai/fixture-model",
          },
        },
      }).success,
    ).toBe(true);
  });
  it("rejects embedded credentials without exposing their values in issues", () => {
    const profile = validProfile();
    const values = [
      "ci-sk-proj-" + "X".repeat(90),
      "https://user:fake-secret@example.test",
      "npm_" + "X".repeat(36),
    ];
    for (const value of values) {
      for (const candidate of [
        { ...profile, identity: { ...profile.identity, gitName: value } },
        { ...profile, id: value },
        {
          ...profile,
          checks: [
            { ...profile.checks[0], recipeId: value },
            profile.checks[1],
          ],
        },
        {
          ...profile,
          checks: [{ ...profile.checks[0], cardId: value }, profile.checks[1]],
        },
        { ...profile, cards: [{ id: value, allowedFiles: ["private/**"] }] },
      ]) {
        const result = approvedProfile.safeParse(candidate);
        expect(result.success).toBe(false);
        if (!result.success)
          expect(JSON.stringify(result.error.issues)).not.toContain(value);
      }
    }
  });
  it.each(["none", "merge-pinned-main"])(
    "enforces unambiguous Git branch syntax for %s",
    (policy) => {
      const profile = validProfile();
      for (const branch of [
        "HEAD",
        "-b",
        "refs//heads/main",
        "main",
        "refs/heads/main",
        "feature//bad",
        "feature/../bad",
        "feature/.hidden",
        "feature/bad.lock",
        "feature/bad.",
        "feature/",
        "feature/@{bad",
        "feature/bad~name",
      ]) {
        expect(
          approvedProfile.safeParse({
            ...profile,
            target: { ...profile.target, branch },
            sync: { ...profile.sync, policy },
          }).success,
        ).toBe(false);
      }
      expect(
        approvedProfile.safeParse({
          ...profile,
          target: { ...profile.target, branch: "feature/valid-branch_1" },
          sync: { ...profile.sync, policy },
        }).success,
      ).toBe(true);
    },
  );
  it("accepts task identifiers without mistaking their suffix for a key", () => {
    const profile = validProfile();
    for (const id of [
      "codex/task-implement-new-runner",
      "task-20261224-1234567",
    ]) {
      expect(approvedProfile.safeParse({ ...profile, id }).success).toBe(true);
    }
  });
  it("rejects credentials in unknown object keys before strict validation can expose them", () => {
    const profile = validProfile();
    const secret = "sk-proj-" + "X".repeat(90);
    for (const candidate of [
      { ...profile, [secret]: "unknown" },
      { ...profile, identity: { ...profile.identity, [secret]: "unknown" } },
      { ...profile, cards: [{ ...profile.cards[0], [secret]: "unknown" }] },
    ]) {
      const result = approvedProfile.safeParse(candidate);
      expect(result.success).toBe(false);
      if (!result.success)
        expect(JSON.stringify(result.error.issues)).not.toContain(secret);
    }
  });
  it("rejects authorization headers and private keys without exposing them", () => {
    // given: a synthetic header and a multiline key
    const profile = validProfile();
    const values = [
      "Authorization: Bearer " + "X".repeat(40),
      "-----BEGIN PRIVATE KEY-----\n" +
        "X".repeat(50) +
        "\n-----END PRIVATE KEY-----",
    ];
    for (const value of values) {
      for (const candidate of [
        { ...profile, identity: { ...profile.identity, gitName: value } },
        { ...profile, [value]: "unknown" },
      ]) {
        // when: the credential occurs in a field or an unknown key
        const result = approvedProfile.safeParse(candidate);
        // then: serialized diagnostics cannot echo any line, even with escaped newlines
        expect(result.success).toBe(false);
        if (!result.success) {
          const issues = JSON.stringify(result.error.issues);
          for (const line of value.split("\n"))
            expect(issues).not.toContain(line);
        }
      }
    }
  });
  it("does not expose arbitrary unknown keys in validation issues", () => {
    const profile = validProfile();
    const key = "arbitrary-user-supplied-unknown-key";
    for (const candidate of [
      { ...profile, [key]: true },
      { ...profile, identity: { ...profile.identity, [key]: true } },
      { ...profile, cards: [{ ...profile.cards[0], [key]: true }] },
    ]) {
      const result = approvedProfile.safeParse(candidate);
      expect(result.success).toBe(false);
      if (!result.success)
        expect(JSON.stringify(result.error.issues)).not.toContain(key);
    }
  });
  it("distinguishes AWS access key IDs from normal region names", () => {
    const profile = validProfile();
    expect(
      approvedProfile.safeParse({
        ...profile,
        id: "asia-pacific-infrastructure",
      }).success,
    ).toBe(true);
    for (const id of ["AKIA" + "A1".repeat(8), "ASIA" + "A1".repeat(8)])
      expect(approvedProfile.safeParse({ ...profile, id }).success).toBe(false);
  });
  it("rejects recognizable credential schemes and named secret assignments safely", () => {
    const profile = validProfile();
    const secret = "x".repeat(40);
    const values = [
      "Bearer " + secret,
      "Authorization: Basic Zml4dHVyZTpzZWNyZXQ=",
      "https://example.test?access_token=" + secret,
      "password=" + secret,
      "API_KEY=" + secret,
      "client_secret: " + secret,
      "token=" + secret,
      "authorization=" + secret,
    ];
    for (const value of values) {
      for (const candidate of [
        { ...profile, id: value },
        { ...profile, identity: { ...profile.identity, gitName: value } },
      ]) {
        const result = approvedProfile.safeParse(candidate);
        expect(result.success).toBe(false);
        if (!result.success)
          expect(JSON.stringify(result.error.issues)).not.toContain(value);
      }
    }
  });
  it("accepts normal text and identifiers resembling credential labels", () => {
    const profile = validProfile();
    for (const value of [
      "passwordless user",
      "tokenizer maintainer",
      "API key rotation",
      "authorization review",
      "https://example.test?view=token",
    ]) {
      expect(
        approvedProfile.safeParse({
          ...profile,
          identity: { ...profile.identity, gitName: value },
        }).success,
      ).toBe(true);
    }
    expect(
      approvedProfile.safeParse({
        ...profile,
        id: "codex/task-20261224-1234567",
      }).success,
    ).toBe(true);
    expect(
      approvedProfile.safeParse({ ...profile, id: "invalid id" }).success,
    ).toBe(false);
  });
});
