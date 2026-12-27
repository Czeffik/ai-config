import { describe, expect, it, vi } from "vitest";
import { validateDeliveryChain } from "../../../src/domain/delivery/links.js";
import { jvmChainFixture } from "./jvm-links-fixture.js";

const otherCommit = "d".repeat(40);
const otherTree = "e".repeat(40);

describe("JVM delivery chain", () => {
  it("reconstructs the exact independently observed child using the original check parent", () => {
    // given: the recorded card checks used the parent, and Git now contains its direct child
    const { active, runId, planRef, link, historical, historicalFacts } =
      jvmChainFixture();
    const lookup = vi.fn(historical.jvmCardProof!).mockImplementation(() => ({
      ...historicalFacts,
      git: { ...historicalFacts.git, taskHead: otherCommit },
    }));
    const integration = vi.fn(historical.integration!);
    const before = structuredClone(link);
    const port = { jvmCardProof: lookup, integration };

    // when: reconstructing the chain twice from the same authoritative facts
    const chain = validateDeliveryChain(active, runId, planRef, [link], port);
    const replay = validateDeliveryChain(active, runId, planRef, [link], port);

    // then: the immutable result uses the new child, with no change to the original evidence
    expect(chain).toMatchObject({
      head: link.commit,
      cards: [link.cardId],
      receipts: expect.arrayContaining([link.id, link.review.id]),
    });
    expect(replay).toEqual(chain);
    expect(Object.isFrozen(chain)).toBe(true);
    expect(Object.isFrozen(chain?.attempts)).toBe(true);
    expect(link).toEqual(before);
    expect(integration.mock.calls).toEqual([[link.id], [link.id]]);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "historical",
        runId,
        planRef,
        cardId: link.cardId,
        integrationId: link.id,
      }),
    );
  });

  it("holds the pending candidate at its reviewed parent before a commit", () => {
    // given: separate trusted live candidate facts and the sealed review and checks
    const { active, runId, planRef, link, proof, pending } = jvmChainFixture();
    const integration = vi.fn();
    const lookup = vi.fn(pending.jvmCardProof!);

    // when: validating the proposed next link
    const chain = validateDeliveryChain(
      active,
      runId,
      planRef,
      [],
      { integration, jvmCardProof: lookup },
      proof,
    );

    // then: a valid pending proof can extend the chain without a historical receipt
    expect(chain?.head).toBe(link.commit);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "prepare", integrationId: link.id }),
    );
    expect(integration).not.toHaveBeenCalled();
  });

  it("recovers a pending link only at its independently observed new task tip", () => {
    // given: the exact proof was prepared and Git now contains its intended direct child
    const { active, runId, planRef, link, proof, recovered, recoveredFacts } =
      jvmChainFixture();
    const recover = (port = recovered) =>
      validateDeliveryChain(active, runId, planRef, [], port, proof, "recover");

    // then: the observed child must also be the task tip for this recovery
    expect(recover()?.head).toBe(link.commit);
    expect(
      recover({
        jvmCardProof: () => ({
          ...recoveredFacts,
          git: { ...recoveredFacts.git, taskHead: otherCommit },
        }),
      }),
    ).toBeNull();
    expect(
      validateDeliveryChain(
        active,
        runId,
        planRef,
        [],
        { jvmCardProof: () => recoveredFacts },
        proof,
      ),
    ).toBeNull();
  });

  it("requires independent historical provenance even with a complete integration row", () => {
    // given: the legacy integration lookup reports the exact observed commit
    const { active, runId, planRef, link, historical } = jvmChainFixture();

    // then: its evidence cannot supply verified JVM origin and attempt provenance by itself
    expect(
      validateDeliveryChain(active, runId, planRef, [link], {
        integration: historical.integration!,
      }),
    ).toBeNull();
    expect(
      validateDeliveryChain(active, runId, planRef, [link], {
        jvmCardProof: historical.jvmCardProof!,
      }),
    ).toBeNull();
  });

  it("rejects historical observations that substitute the new tip for the sealed check parent", () => {
    // given: source metadata from the new tip has a valid shape and concerns the same tree
    const { active, runId, planRef, link, historical, historicalFacts } =
      jvmChainFixture();
    const { git } = historicalFacts;
    const source = {
      ...git.build.source,
      revision: link.commit,
      abbreviatedRevision: link.commit.slice(0, 7),
    };

    // then: the passing receipt remains tied to the independently observed original parent
    expect(
      validateDeliveryChain(active, runId, planRef, [link], {
        ...historical,
        jvmCardProof: () => ({
          ...historicalFacts,
          git: { ...git, build: { ...git.build, head: link.commit, source } },
        }),
      }),
    ).toBeNull();
  });

  it("rejects a missing or substituted direct-child observation", () => {
    // given: the stored integration agrees with the proposed link
    const {
      active,
      runId,
      planRef,
      link,
      historical,
      historicalFacts,
      pendingFacts,
    } = jvmChainFixture();
    const { git } = historicalFacts;

    // then: separate Git must still attest that exact history
    for (const observed of [
      undefined,
      { ...git.observed, tree: otherTree },
      { ...git.observed, commit: otherCommit },
      { ...git.observed, parents: [otherCommit] },
      { ...git.observed, parents: [link.parent, otherCommit] },
      { ...git.observed, clean: false },
    ]) {
      expect(
        validateDeliveryChain(active, runId, planRef, [link], {
          ...historical,
          jvmCardProof: () => ({
            ...historicalFacts,
            git: { ...git, observed },
          }),
        }),
      ).toBeNull();
    }
    expect(
      validateDeliveryChain(active, runId, planRef, [link], {
        ...historical,
        jvmCardProof: () => pendingFacts,
      }),
    ).toBeNull();
  });

  it("rejects changed source, generation, phase, review, intent and attempt provenance", () => {
    // given: the trusted records are otherwise exact
    const {
      active,
      runId,
      planRef,
      link,
      historical,
      historicalFacts: record,
    } = jvmChainFixture();
    const {
      git,
      reviewedSubject,
      checks: [check],
    } = record;
    const { build } = git;

    // then: each independent fact must match the seal and reviewed card
    for (const change of [
      { git: { ...git, build: { ...build, tree: otherTree } } },
      {
        git: { ...git, build: { ...build, generation: build.generation + 1 } },
      },
      { git: { ...git, build: { ...build, sourceId: "new-candidate" } } },
      {
        git: {
          ...git,
          build: { ...build, source: { ...build.source, revisionCount: 21 } },
        },
      },
      {
        git: {
          ...git,
          build: {
            ...build,
            source: { ...build.source, abbreviatedRevision: "aaaaaaaa" },
          },
        },
      },
      {
        git: {
          ...git,
          build: {
            ...build,
            phase: "pre-sync",
            sync: { previewId: "preview", targetPinId: "pin" },
          },
        },
      },
      { reviewedSubject: { ...reviewedSubject, reviewId: "different-review" } },
      { reviewedSubject: { ...reviewedSubject, cardId: "different-card" } },
      { reviewedSubject: { ...reviewedSubject, workerGeneration: 3 } },
      { reviewedSubject: { ...reviewedSubject, jvmBuild: undefined } },
      { intent: { ...record.intent, tree: otherTree } },
      { intent: { ...record.intent, parent: otherCommit } },
      { intent: { ...record.intent, commit: otherCommit } },
      { checks: [] },
      { checks: [check, check] },
      { checks: [{ ...check, attemptId: "other-check-attempt" }] },
      {
        checks: [{ ...check, jvmBuild: { ...check!.jvmBuild, generation: 3 } }],
      },
      {
        checks: [
          { ...check, recipe: { ...check!.recipe, recipeId: "other-recipe" } },
        ],
      },
      {
        checks: [
          {
            ...check,
            recipe: {
              ...check!.recipe,
              assertions: {
                ...check!.recipe.assertions,
                artifact: {
                  ...check!.recipe.assertions.artifact,
                  maxBytes: 133000000,
                },
              },
            },
          },
        ],
      },
      {
        checks: [
          { ...check, receipt: { ...check!.receipt, id: "other-receipt" } },
        ],
      },
      {
        checks: [
          {
            ...check,
            receipt: {
              ...check!.receipt,
              artifact: { ...check!.receipt.artifact, bytes: 43 },
            },
          },
        ],
      },
    ]) {
      expect(
        validateDeliveryChain(active, runId, planRef, [link], {
          ...historical,
          jvmCardProof: () => ({ ...record, ...change }),
        }),
      ).toBeNull();
    }
  });

  it("rejects moved or unavailable live candidates and cannot use preparation facts at recovery", () => {
    // given: the pre-effect observation is bound to the reviewed candidate
    const { active, runId, planRef, proof, pendingFacts } = jvmChainFixture();
    const { git } = pendingFacts;

    // then: missing or stale live state cannot promote the pending proof
    for (const stale of [
      undefined,
      { ...git, taskHead: otherCommit },
      { ...git, ref: "refs/heads/another-candidate" },
      { ...git, clean: false },
      { ...git, build: { ...git.build, tree: otherTree } },
    ]) {
      expect(
        validateDeliveryChain(
          active,
          runId,
          planRef,
          [],
          { jvmCardProof: () => ({ ...pendingFacts, git: stale }) },
          proof,
        ),
      ).toBeNull();
    }
    expect(
      validateDeliveryChain(
        active,
        runId,
        planRef,
        [],
        { jvmCardProof: () => pendingFacts },
        proof,
        "recover",
      ),
    ).toBeNull();
  });
});
