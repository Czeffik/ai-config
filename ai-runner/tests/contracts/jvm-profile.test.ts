import {
  verifiedCardContextFixture,
  jvmReceiptFixture,
} from "../fixtures/jvm-contracts.js";
import { checksEvidenceComplete } from "../../src/domain/evidence.js";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { approvedProfile } from "../../src/domain/contracts.js";
import {
  savePlan,
  replan,
  reviewPlan,
  approvePlan,
} from "../../src/domain/plans/lifecycle.js";
import { validProfile } from "../fixtures.js";
import { jvmProfile } from "../fixtures/jvm-profile.js";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

it("retains the original serialized npm approval and rejects a partial upgrade", () => {
  // given: an installed npm profile with its original checker identity
  const profile = validProfile();
  // when: the legacy approval is read
  const actual = approvedProfile.parse(profile);
  // then: the byte sequence and version remain fixed
  expect(digest(JSON.stringify(actual))).toBe(
    "8f30842e9ac59645c012f8b20a44cb4f005e046d9a8b07ad647a32c5fe69fc1a",
  );
  expect(approvedProfile.safeParse({ ...profile, version: 2 }).success).toBe(
    false,
  );
  expect(
    approvedProfile.safeParse({ ...profile, runtime: jvmProfile().runtime })
      .success,
  ).toBe(false);
});

it("requires a coherent approved runtime, budget and checker for every JVM recipe", () => {
  // given: a profile with card and stage evidence bound to a specific runtime
  const profile = jvmProfile();
  // when: the profile is parsed
  const actual = approvedProfile.parse(profile);
  // then: versions, scope, billing, provider and recipe types cannot be interchanged
  expect(actual).toEqual(profile);
  expect(Object.isFrozen(actual.checks[0])).toBe(true);
  for (const delta of [
    { version: 1 },
    { policyVersion: "1" },
    { runtimeVersion: "1" },
    { version: 3 },
    { runtime: undefined },
    { runtime: { ...profile.runtime, token: "hidden" } },
    { limits: { ...profile.limits, budgetUsd: "100" } },
    {
      roles: {
        ...profile.roles,
        reviewer: { ...profile.roles.reviewer, provider: "other" },
      },
    },
    { checker: { ...profile.checker, imageId: "sha256:" + "0".repeat(64) } },
    { checks: validProfile().checks },
    { checks: [...profile.checks, ...validProfile().checks] },
    { checks: [profile.checks[0]] },
    { checks: [...profile.checks, profile.checks[0]] },
    { id: "sk-proj-0123456789abcdefghijklmno" },
  ])
    expect(approvedProfile.safeParse({ ...profile, ...delta }).success).toBe(
      false,
    );
});

it("binds the installed runtime to the draft and prevents approval using legacy evidence or replanning to v1", () => {
  // given: a concrete plan and its authenticated author
  const profile = jvmProfile();
  const operator = profile.identity.operator;
  const command = {
    state: {
      runId: "first",
      repository: profile.target.repository,
      head: profile.target.mainTip,
      owner: operator,
      revision: 0,
      history: [],
      questions: [],
    },
    at: "2026-12-27T00:00:00Z",
    digest,
    operator,
    profile,
    plan: {
      author: operator,
      goal: "Upgrade",
      constraints: [],
      acceptance: ["Boot starts"],
      cards: profile.cards.map((card) => ({
        ...card,
        outcome: "Upgrade",
        dependsOn: [],
      })),
    },
  };
  // when: the same inputs are proposed under a different runtime identity
  const first = savePlan(command);
  const second = savePlan({
    ...command,
    profile: {
      ...profile,
      runtime: { ...profile.runtime, issuerId: "different-issuer" },
    },
  });
  if (first.kind !== "saved" || second.kind !== "saved")
    throw Error("Failed to save JVM draft");
  const planRef = first.state.history[0]!.ref;
  // then: the new digest cannot be approved by submitting an old-style review
  expect(second.state.history[0]!.ref).not.toBe(planRef);
  const current = {
    state: first.state,
    operator,
    digest,
    at: command.at,
    planRef,
  };
  expect(
    reviewPlan({
      ...current,
      author: operator,
      reviewer: "reviewer",
      findings: [],
      reviewReceiptId: "legacy",
    }).kind,
  ).toBe("rejected");
  expect(
    approvePlan({
      ...current,
      approvalProofId: "proof",
      state: {
        ...first.state,
        history: [
          {
            ...first.state.history[0],
            status: "reviewed",
            review: {
              at: command.at,
              reviewer: "reviewer",
              receiptId: "legacy",
            },
          },
        ],
      },
    }).kind,
  ).toBe("rejected");
  // when: the draft is invalidated and the caller attempts to strip the new evidence requirements
  const invalidated = replan({ ...current, reason: "new baseline" });
  if (invalidated.kind !== "replanned") throw Error("Failed to replan");
  const replacement = { ...command, state: invalidated.state };
  // then: only a complete replacement with current guarantees is accepted
  expect(savePlan({ ...replacement, profile: validProfile() }).kind).toBe(
    "rejected",
  );
  expect(savePlan(replacement).kind).toBe("saved");
});

it("requires a trusted build source and rejects a different approved recipe or attempt", () => {
  // given: one independent observation of a card tree
  const profile = jvmProfile();
  const receipt = jvmReceiptFixture();
  const { attemptId, ...context } = verifiedCardContextFixture();
  const expected = { ...context, attempts: { [receipt.recipeId]: attemptId } };
  const complete = (
    facts: Parameters<typeof checksEvidenceComplete>[4],
    item: unknown = receipt,
  ) =>
    checksEvidenceComplete(
      profile,
      { scope: "card", cardId: receipt.cardId },
      [{ recipeId: receipt.recipeId, receiptId: receipt.id }],
      [item],
      facts,
    );
  // when: the same trusted observation is checked against the profile and independent source
  // then: only the exact attempt and source metadata pass
  expect(complete(expected)).toBe(true);
  const { jvmBuild: _build, ...missing } = expected;
  expect(complete(missing)).toBe(false);
  for (const delta of [
    {
      jvmBuild: {
        ...context.jvmBuild,
        source: { ...context.jvmBuild.source, revisionCount: 21 },
      },
    },
    { candidate: "c".repeat(40) },
    { attempts: { [receipt.recipeId]: "other" } },
  ])
    expect(complete({ ...expected, ...delta })).toBe(false);
  expect(
    complete(expected, {
      ...receipt,
      artifact: { ...receipt.artifact, applicationVersion: "1.2.3" },
    }),
  ).toBe(false);
  expect(complete(expected, { ...receipt, recipeId: "stage-build" })).toBe(
    false,
  );
});
