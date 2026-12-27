import { describe, expect, it } from "vitest";
import {
  publishOfflineCollection,
  type OfflinePublicationObservation,
} from "../../../src/domain/coordination/offline-publication.js";
import { runtimeDigest as digest } from "../../fixtures/runtime-contracts.js";
import {
  jvmScope,
  publicationFixture,
  runtimePreview,
} from "./offline-publication-fixture.js";

describe("offline publication authority", () => {
  it("publishes a whole runtime release after an independently verified real install preview", async () => {
    // given: runtime preview from an independent catalog and complete observed source inventory
    const preview = runtimePreview();
    if (preview.kind !== "previewed") throw new Error(preview.reason);
    expect(preview.disposition).toBe("new");
    const { release } = preview;
    const { command, lookup, port, effects, state } = publicationFixture({
      kind: "runtime-release",
      destination: release.path,
      packageDigest: release.packageDigest,
      authorityDigest: release.authorityDigest,
      sourceInventoryDigest: release.inventoryDigest,
      previewDigest: preview.previewId,
    });
    // when: the authenticated owner requests publication of that preview
    const result = await publishOfflineCollection(command, lookup, port);
    // then: a single visibility point follows durable claim and private staging
    expect(effects).toEqual(["reserve", "claim", "stage", "publish"]);
    expect(result).toMatchObject({
      kind: "published",
      evidence: { claim: { command }, inventoryDigest: digest("2") },
    });
    expect(state.slot).toEqual(result);
    expect(Object.isFrozen(result)).toBe(true);
    if (result.kind === "published")
      expect(Object.isFrozen(result.evidence.claim.command.scope)).toBe(true);
  });

  it.each(["attempt-a", "attempt-b"])(
    "grants one staging and whole-collection publication when %s wins",
    async (first) => {
      // given: the same trusted JVM facts and the same vacant destination for both writers
      const { command, lookup, port, effects } = publicationFixture();
      const second = first === "attempt-a" ? "attempt-b" : "attempt-a";
      // when: a second command reaches the guard while the winning command is staging
      const [winner, loser] = await Promise.all([
        publishOfflineCollection(
          { ...command, attemptId: first },
          lookup,
          port,
        ),
        publishOfflineCollection(
          { ...command, attemptId: second },
          lookup,
          port,
        ),
      ]);
      // then: the full reviewed collection has one claim and one publication
      expect(winner).toMatchObject({
        kind: "published",
        evidence: { claim: { command: { attemptId: first, scope: jvmScope } } },
      });
      expect(loser).toEqual({
        kind: "rejected",
        reason: "conflicting-attempt",
      });
      expect(effects).toEqual([
        "reserve",
        "claim",
        "stage",
        "fetch",
        "publish",
      ]);
    },
  );

  it("returns the original evidence on verified replay even after approval expiry", async () => {
    // given: a completed exact request and fresh verification of its published collection
    const { command, lookup, port, effects, state } = publicationFixture();
    const original = await publishOfflineCollection(command, lookup, port);
    expect(original.kind).toBe("published");
    state.facts = {
      ...state.facts,
      nowMs: 200,
      observedAtMs: 200,
      current: null,
    };
    // when: the request is repeated
    const replay = await publishOfflineCollection(command, lookup, port);
    state.facts = { ...state.facts, principalId: "another-owner" };
    const unauthorized = await publishOfflineCollection(command, lookup, port);
    // then: the original evidence remains available without another effect
    expect(replay).toEqual(original);
    expect(unauthorized).toEqual({ kind: "rejected", reason: "unauthorized" });
    expect(effects).toEqual(["reserve", "claim", "stage", "fetch", "publish"]);
  });

  it.each([
    ["before-claim", "unknown-claim", ["fence"]],
    ["after-claim", "unknown-claim", ["reserve", "claim"]],
    ["stage", "unknown-staging", ["reserve", "claim", "stage", "fetch"]],
    [
      "before-publish",
      "unknown-publication",
      ["reserve", "claim", "stage", "fetch"],
    ],
  ] as const)(
    "keeps the original attempt on hold after uncertainty at %s",
    async (loss, reason, expected) => {
      // given: a writer or stager whose result becomes unknown
      const { command, lookup, port, effects, state } = publicationFixture();
      state.loss = loss;
      // when: the first result is lost and both the original and a different attempt arrive later
      const uncertain = await publishOfflineCollection(command, lookup, port);
      state.loss = null;
      state.facts = { ...state.facts, nowMs: 200, observedAtMs: 200 };
      const repeated = await publishOfflineCollection(command, lookup, port);
      const competing = await publishOfflineCollection(
        { ...command, attemptId: "attempt-b" },
        lookup,
        port,
      );
      // then: even elapsed time cannot grant the original or another attempt staging authority
      expect(uncertain).toEqual({
        kind: "held",
        attemptId: command.attemptId,
        reason,
      });
      expect(repeated).toEqual({
        kind: "held",
        attemptId: command.attemptId,
        reason: "claim-already-held",
      });
      expect(competing).toEqual({
        kind: "rejected",
        reason: "conflicting-attempt",
      });
      expect(effects).toEqual(expected);
    },
  );

  it("reads original durable evidence once a lost publication response is independently verified", async () => {
    // given: the whole publication commits but the writer returns uncertainty
    const { command, lookup, port, effects, state } = publicationFixture();
    state.loss = "after-publish";
    const uncertain = await publishOfflineCollection(command, lookup, port);
    expect(uncertain).toEqual({
      kind: "held",
      attemptId: command.attemptId,
      reason: "unknown-publication",
    });
    expect(state.slot.kind).toBe("published");
    if (
      state.slot.kind !== "published" ||
      state.facts.custody.kind !== "published"
    )
      throw new Error("fixture failed to commit");
    const original = state.slot.evidence;
    const custody = state.facts.custody;
    // when: a verification sees an altered inventory, then a later read sees the exact original
    state.facts = {
      ...state.facts,
      custody: { ...custody, inventoryDigest: digest("f") },
    };
    const altered = await publishOfflineCollection(command, lookup, port);
    state.facts = {
      ...state.facts,
      custody: { ...custody, contentDigest: digest("d") },
    };
    const substituted = await publishOfflineCollection(command, lookup, port);
    state.facts = { ...state.facts, custody };
    const reconciled = await publishOfflineCollection(command, lookup, port);
    // then: the altered inventory fails and the exact read returns the evidence without another publication
    expect(altered).toEqual({
      kind: "held",
      attemptId: command.attemptId,
      reason: "unverified-publication",
    });
    expect(substituted).toEqual({
      kind: "held",
      attemptId: command.attemptId,
      reason: "unverified-publication",
    });
    expect(reconciled).toEqual({ kind: "published", evidence: original });
    expect(effects).toEqual(["reserve", "claim", "stage", "fetch", "publish"]);
  });
});

function vacantCustody(facts: OfflinePublicationObservation) {
  if (facts.custody.kind !== "vacant")
    throw new Error("Expected vacant custody");
  return facts.custody;
}

type Observe = (
  facts: OfflinePublicationObservation,
) => OfflinePublicationObservation;
const change: Record<string, Observe> = {
  "wrong authenticated principal": (facts) => ({
    ...facts,
    principalId: "other-owner",
  }),
  "unapproved exact preview": (facts) => ({
    ...facts,
    approval: {
      ...facts.approval!,
      scope: { ...jvmScope, previewDigest: digest("a") },
    },
  }),
  "missing explicit approval": (facts) => ({ ...facts, approval: null }),
  "unverified scope": (facts) => ({ ...facts, current: null }),
  "changed authority": (facts) => ({
    ...facts,
    current: {
      ...facts.current!,
      scope: { ...jvmScope, authorityDigest: digest("a") },
    },
  }),
  "changed content digest": (facts) => ({
    ...facts,
    current: {
      ...facts.current!,
      scope: { ...jvmScope, collectionDigest: digest("a") },
    },
  }),
  "changed snapshot": (facts) => ({
    ...facts,
    current: {
      ...facts.current!,
      scope: { ...jvmScope, snapshotDigest: digest("a") },
    },
  }),
  "changed revision": (facts) => ({
    ...facts,
    current: { ...facts.current!, revision: 8 },
  }),
  "expired approval": (facts) => ({ ...facts, nowMs: 150, observedAtMs: 150 }),
  "elapsed staging budget": (facts) => ({
    ...facts,
    nowMs: 121,
    observedAtMs: 121,
  }),
  "stale observation": (facts) => ({ ...facts, observedAtMs: 90 }),
  "unknown custody": (facts) => ({ ...facts, custody: { kind: "unknown" } }),
  "unsafe custody": (facts) => ({ ...facts, custody: { kind: "unsafe" } }),
  "outside destination": (facts) => ({
    ...facts,
    custody: {
      ...vacantCustody(facts),
      destination: "/unexpected/" + jvmScope.collectionDigest,
    },
  }),
  "changed custody owner": (facts) => ({
    ...facts,
    custody: {
      ...vacantCustody(facts),
      ownerId: "foreign-owner",
    },
  }),
  "changed custody root": (facts) => ({
    ...facts,
    custody: { ...vacantCustody(facts), rootDigest: digest("f") },
  }),
  "changed limits within budget": (facts) => ({
    ...facts,
    approval: {
      ...facts.approval!,
      limits: { ...facts.approval!.limits, maxDurationMs: 25 },
    },
  }),
  "insufficient item limit": (facts) => ({
    ...facts,
    approval: {
      ...facts.approval!,
      limits: { ...facts.approval!.limits, maxItems: 2 },
    },
  }),
  "unbounded time limit": (facts) => ({
    ...facts,
    approval: {
      ...facts.approval!,
      limits: { ...facts.approval!.limits, maxDurationMs: Infinity },
    },
  }),
};

describe("offline publication refusals", () => {
  it.each([
    ["wrong authenticated principal", "unauthorized"],
    ["unapproved exact preview", "unauthorized"],
    ["missing explicit approval", "unauthorized"],
    ["unverified scope", "scope-mismatch"],
    ["changed authority", "scope-mismatch"],
    ["changed content digest", "scope-mismatch"],
    ["changed snapshot", "scope-mismatch"],
    ["changed revision", "scope-mismatch"],
    ["expired approval", "stale-evidence"],
    ["stale observation", "stale-evidence"],
    ["unknown custody", "unverified-destination"],
    ["unsafe custody", "unverified-destination"],
    ["outside destination", "unverified-destination"],
    ["changed custody owner", "unverified-destination"],
    ["insufficient item limit", "limits-exceeded"],
    ["unbounded time limit", "limits-exceeded"],
  ])(
    "rejects %s before any write, staging or fetch",
    async (scenario, reason) => {
      // given: one changed trusted admission observation
      const { command, lookup, port, effects, state } = publicationFixture();
      state.facts = change[scenario]!(state.facts);
      // when: publication is requested
      const result = await publishOfflineCollection(command, lookup, port);
      // then: the specific rejection leaves no durable or physical effects
      expect(result).toEqual({ kind: "rejected", reason });
      expect(effects).toEqual([]);
    },
  );

  it("rejects caller-supplied admission or staging flags", async () => {
    // given: caller adds flags to a syntactically valid request
    const { command, port, effects } = publicationFixture();
    // when: it is submitted without independent authority
    const result = await publishOfflineCollection(
      { ...command, approved: true, staged: true },
      { observe: () => null },
      port,
    );
    // then: these flags grant no effects
    expect(result).toEqual({ kind: "rejected", reason: "invalid-command" });
    expect(effects).toEqual([]);
  });

  it.each([
    ["wrong authenticated principal", "unauthorized"],
    ["unapproved exact preview", "unauthorized"],
    ["changed authority", "scope-mismatch"],
    ["changed content digest", "scope-mismatch"],
    ["changed snapshot", "scope-mismatch"],
    ["changed revision", "scope-mismatch"],
    ["changed limits within budget", "scope-mismatch"],
    ["elapsed staging budget", "stale-evidence"],
    ["stale observation", "stale-evidence"],
    ["insufficient item limit", "limits-exceeded"],
    ["unknown custody", "unverified-destination"],
    ["changed custody owner", "unverified-destination"],
    ["changed custody root", "unverified-destination"],
  ])("rechecks %s inside the publication guard", async (scenario, reason) => {
    // given: a valid claim and staged content, with changed evidence at guard acquisition
    const { command, lookup, port, effects, state } = publicationFixture();
    state.beforePublishDecision = () => {
      state.facts = change[scenario]!(state.facts);
    };
    // when: the writer asks to publish the complete collection
    const result = await publishOfflineCollection(command, lookup, port);
    // then: no content is published and the same attempt stays reserved
    expect(result).toEqual({ kind: "rejected", reason });
    expect(state.slot).toMatchObject({ kind: "claimed", claim: { command } });
    expect(effects).toEqual(["reserve", "claim", "stage", "fetch"]);
  });

  type Staged = NonNullable<OfflinePublicationObservation["staged"]>;
  const invalidStage: Record<string, (staged: Staged) => Staged | null> = {
    incomplete: () => null,
    "wrong attempt": (staged) => ({ ...staged, attemptId: "other-attempt" }),
    "wrong staging identity": (staged) => ({
      ...staged,
      stageId: "other-stage",
    }),
    "wrong claimed scope digest": (staged) => ({
      ...staged,
      scope: { ...jvmScope, collectionDigest: digest("a") },
    }),
    "equal-length content substitution": (staged) => ({
      ...staged,
      contentDigest: digest("d"),
    }),
    "replaced physical directory": (staged) => ({
      ...staged,
      directoryIdentityDigest: digest("d"),
    }),
    "replaced physical inventory": (staged) => ({
      ...staged,
      inventoryDigest: digest("d"),
    }),
    "partial collection": (staged) => ({
      ...staged,
      usage: { ...staged.usage, items: 2 },
    }),
  };
  it.each(Object.keys(invalidStage))(
    "holds staged content with %s without publishing it",
    async (scenario) => {
      // given: the independently observed staging inventory does not match the claimed collection
      const { command, lookup, port, effects, state } = publicationFixture();
      state.beforePublishDecision = () => {
        state.facts = {
          ...state.facts,
          staged: invalidStage[scenario]!(state.facts.staged!),
        };
      };
      // when: staging completes and the publication guard re-reads its scope
      const result = await publishOfflineCollection(command, lookup, port);
      // then: the attempt is held with no physical publication
      expect(result).toEqual({
        kind: "held",
        attemptId: command.attemptId,
        reason: "unverified-staging",
      });
      expect(effects).toEqual(["reserve", "claim", "stage", "fetch"]);
    },
  );
});
