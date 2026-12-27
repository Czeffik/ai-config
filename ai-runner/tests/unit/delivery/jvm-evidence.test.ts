import { describe, expect, it } from "vitest";
import {
  checksEvidenceComplete,
  expectedJvmCheckContext,
  machineReceipt,
  receiptAuthorizesPass,
  receiptMatchesCheck,
  sameJvmBuildContext,
  verifyJvmBuildContext,
  type JvmBuildFacts,
  type JvmBuildSubject,
} from "../../../src/domain/evidence.js";
import {
  readSubject,
  sameCheckedSubject,
} from "../../../src/domain/delivery/subject.js";
import { jvmCheck } from "../../../src/domain/jvm-contracts.js";
import {
  jvmCheckContextFixture,
  jvmCheckFixture,
  jvmReceiptFixture,
} from "../../fixtures/jvm-contracts.js";
import { jvmProfile } from "../../fixtures/jvm-profile.js";

const parent = "a".repeat(40);
const tree = "b".repeat(40);
const commit = "c".repeat(40);
const otherCommit = "d".repeat(40);
const mainTip = "e".repeat(40);
const { runId, planRef, attemptId, checkerDigest, imageId, source } =
  jvmCheckContextFixture();

const card: JvmBuildSubject = {
  runId,
  planRef,
  phase: "ordinary-card",
  tree,
  head: parent,
  sourceId: "source-1",
  generation: 1,
};
const stage: JvmBuildSubject = {
  ...card,
  phase: "ordinary-stage",
  head: commit,
};
const commitSource = {
  kind: "verified-commit",
  revision: commit,
  abbreviatedRevision: "cccccccc",
  revisionCount: 47,
} as const;
const { cardId: _cardId, ...cardCheck } = jvmCheckFixture();
const stageCheck = { ...cardCheck, scope: "stage", recipeId: "stage-build" };

function stageReceipt(raw = jvmReceiptFixture(jvmCheckFixture())) {
  const { cardId: _cardId, ...receipt } = raw;
  return {
    ...receipt,
    scope: "stage",
    recipeId: stageCheck.recipeId,
    candidate: commit,
    candidateKind: "head",
    source: commitSource,
    artifact: { ...receipt.artifact, applicationVersion: "1.47.cccccccc" },
  };
}

describe("verified JVM check subjects", () => {
  it("binds a card to its independently observed parent and tree", () => {
    // given: verified build metadata and the check intent that names its origin
    const facts = { ...card, source };
    const recipe = jvmCheckFixture();
    const receipt = jvmReceiptFixture(recipe);
    const expected = {
      runId,
      planRef,
      attemptId,
      checkerDigest,
      imageId,
      candidate: tree,
    };

    // when: both the original and changed origins are examined
    const jvmBuild = verifyJvmBuildContext(card, facts)!;
    const amendedSource = {
      ...source,
      abbreviatedRevision: "aaaaaa",
      revisionCount: 21,
    };
    const amendedBuild = verifyJvmBuildContext(card, {
      ...card,
      source: amendedSource,
    });

    // then: only verified metadata for the exact seal authorizes the passing receipt
    expect(Object.isFrozen(jvmBuild.source)).toBe(true);
    expect(
      receiptAuthorizesPass(receipt, recipe, { ...expected, jvmBuild }),
    ).toBe(true);
    expect(receiptAuthorizesPass(receipt, recipe, expected)).toBe(false);
    expect(
      receiptAuthorizesPass(receipt, recipe, jvmCheckContextFixture()),
    ).toBe(true);
    expect(
      receiptAuthorizesPass(receipt, recipe, {
        ...jvmCheckContextFixture(),
        jvmBuild,
      }),
    ).toBe(false);
    expect(
      receiptAuthorizesPass(receipt, recipe, {
        ...expected,
        jvmBuild: amendedBuild!,
      }),
    ).toBe(false);
    expect(verifyJvmBuildContext(card, undefined)).toBeNull();
    expect(
      verifyJvmBuildContext(card, { ...facts, head: otherCommit }),
    ).toBeNull();
    expect(
      verifyJvmBuildContext(card, { ...facts, tree: otherCommit }),
    ).toBeNull();
    expect(
      verifyJvmBuildContext(card, { ...facts, runId: "other-run" }),
    ).toBeNull();
    expect(
      verifyJvmBuildContext(card, { ...facts, planRef: "other-plan" }),
    ).toBeNull();
    expect(verifyJvmBuildContext(card, { ...facts, generation: 2 })).toBeNull();
    expect(
      verifyJvmBuildContext(card, {
        ...facts,
        source: { ...source, revisionCount: 0 },
      }),
    ).toBeNull();
    expect(
      verifyJvmBuildContext(card, {
        ...facts,
        source: { ...source, abbreviatedRevision: "ddddddd" },
      }),
    ).toBeNull();
    expect(sameJvmBuildContext(jvmBuild, amendedBuild)).toBe(false);
    expect(
      sameJvmBuildContext(jvmBuild, verifyJvmBuildContext(card, facts)),
    ).toBe(true);
  });

  it("keeps historical card metadata distinct from the current tip and a renewed intent", () => {
    // given: the retained intent names the checked tree and the original parent
    const historical = verifyJvmBuildContext(card, { ...card, source })!;
    const renewed = { ...card, sourceId: "source-2", generation: 2 };
    const settledTip = {
      ...card,
      head: commit,
      source: { ...commitSource, kind: "verified-parent" as const },
    };

    // then: historical parent facts match their own intent after the tip advances
    expect(
      sameJvmBuildContext(
        historical,
        verifyJvmBuildContext(card, { ...card, source }),
      ),
    ).toBe(true);
    expect(verifyJvmBuildContext(card, settledTip)).toBeNull();
    expect(verifyJvmBuildContext(renewed, { ...card, source })).toBeNull();
    expect(
      sameJvmBuildContext(
        historical,
        verifyJvmBuildContext(renewed, { ...renewed, source }),
      ),
    ).toBe(false);
  });

  it("binds a final ordinary check to its committed HEAD while retaining the review tree", () => {
    // given: a final stage with a separate observed commit and tree
    const jvmBuild = verifyJvmBuildContext(stage, {
      ...stage,
      source: commitSource,
    })!;
    const receipt = stageReceipt();
    const expected = {
      runId,
      planRef,
      attemptId,
      checkerDigest,
      imageId,
      candidate: tree,
      jvmBuild,
    };
    const sameTreeAtNewHead = { ...stage, head: otherCommit };
    const changed = verifyJvmBuildContext(sameTreeAtNewHead, {
      ...sameTreeAtNewHead,
      source: {
        ...commitSource,
        revision: otherCommit,
        abbreviatedRevision: "ddddddd",
      },
    });

    // then: the approved receipt and ordinary review require the exact HEAD/tree pair
    expect(
      expectedJvmCheckContext(jvmBuild, jvmCheck.parse(stageCheck), attemptId),
    ).toMatchObject({
      candidate: commit,
      candidateKind: "head",
      applicationVersion: "1.47.cccccccc",
    });
    expect(receiptAuthorizesPass(receipt, stageCheck, expected)).toBe(true);
    expect(
      receiptAuthorizesPass(receipt, stageCheck, {
        ...expected,
        candidate: commit,
      }),
    ).toBe(false);
    expect(
      receiptAuthorizesPass(receipt, stageCheck, {
        ...expected,
        jvmBuild: changed!,
      }),
    ).toBe(false);
    expect(
      receiptAuthorizesPass(
        receipt,
        { ...stageCheck, recipeId: "other" },
        expected,
      ),
    ).toBe(false);

    const review = {
      runId,
      planRef,
      phase: "checked",
      cardId: null,
      head: commit,
      candidate: tree,
      ref: "refs/heads/task",
      worker: "worker",
      workerAttemptId: null,
      workerGeneration: null,
      correctionAttemptId: null,
      checkReceipts: [machineReceipt.parse(receipt)],
      reviewAttemptId: null,
      reviewId: null,
      jvmBuild,
    };
    const subject = readSubject(
      { currentSubject: () => review },
      runId,
      planRef,
      "checked",
    );
    expect(subject).toMatchObject({ candidate: tree, head: commit });
    expect(sameCheckedSubject(subject!, review)).toBe(true);
    expect(
      sameCheckedSubject(subject!, { ...review, jvmBuild: changed! }),
    ).toBe(false);
    for (const stale of [
      { ...review, head: otherCommit },
      { ...review, candidate: otherCommit },
      { ...review, jvmBuild: undefined },
    ]) {
      expect(
        readSubject({ currentSubject: () => stale }, runId, planRef, "checked"),
      ).toBeNull();
    }
  });

  it("uses the pre-sync parent and revalidated post-sync merge as different sources", () => {
    // given: the run first checks a preview and then observes the authorized merge
    const before: JvmBuildSubject = {
      ...card,
      phase: "pre-sync",
      sync: { previewId: "preview-1", targetPinId: "pin-1" },
    };
    const after: JvmBuildSubject = {
      ...stage,
      phase: "post-sync",
      sync: {
        previewId: "preview-2",
        targetPinId: "pin-2",
        receiptId: "sync-head-1",
      },
    };
    const facts: JvmBuildFacts = {
      ...after,
      source: commitSource,
      observedParents: [parent, mainTip],
      syncHead: {
        id: "sync-head-1",
        owner: { runId, planRef },
        head: commit,
        candidate: tree,
        parents: [parent, mainTip],
      },
    };
    const old = verifyJvmBuildContext(before, { ...before, source })!;
    const current = verifyJvmBuildContext(after, facts)!;
    const base = {
      runId,
      planRef,
      attemptId,
      checkerDigest,
      imageId,
      candidate: tree,
    };

    // then: each receipt can match only its own phase and renewed pins invalidate old seals
    const preSync = {
      ...stageReceipt(),
      candidateKind: "tree",
      candidate: tree,
      source,
      artifact: {
        ...stageReceipt().artifact,
        applicationVersion: "1.20.aaaaaaa",
      },
    };
    expect(
      receiptAuthorizesPass(preSync, stageCheck, { ...base, jvmBuild: old }),
    ).toBe(true);
    expect(
      receiptAuthorizesPass(stageReceipt(), stageCheck, {
        ...base,
        jvmBuild: current,
      }),
    ).toBe(true);
    expect(
      receiptAuthorizesPass(preSync, stageCheck, {
        ...base,
        jvmBuild: current,
      }),
    ).toBe(false);
    const { syncHead: _syncHead, ...noSyncHead } = facts;
    expect(verifyJvmBuildContext(after, noSyncHead)).toBeNull();
    expect(
      verifyJvmBuildContext(after, {
        ...facts,
        observedParents: [mainTip, parent],
      }),
    ).toBeNull();
    expect(verifyJvmBuildContext(after, { ...facts, source })).toBeNull();
    expect(
      verifyJvmBuildContext(after, {
        ...facts,
        syncHead: { ...facts.syncHead!, head: parent },
      }),
    ).toBeNull();
    expect(
      verifyJvmBuildContext(after, {
        ...facts,
        syncHead: { ...facts.syncHead!, candidate: otherCommit },
      }),
    ).toBeNull();
    const renewed = {
      ...after,
      sync: { ...after.sync!, targetPinId: "pin-3" },
    };
    expect(verifyJvmBuildContext(renewed, facts)).toBeNull();
    expect(
      sameJvmBuildContext(
        current,
        verifyJvmBuildContext(renewed, { ...facts, ...renewed }),
      ),
    ).toBe(false);
  });

  it("computes application versions for each exact recipe and distinguishes a confirmed failure", () => {
    // given: two recipes share an independently observed source but have different version policies
    const first = jvmCheckFixture();
    const second = {
      ...first,
      recipeId: "recipe-fixed-version",
      assertions: {
        ...first.assertions,
        artifact: {
          ...first.assertions.artifact,
          version: { kind: "fixed", value: "25.1" },
        },
      },
    };
    const baseProfile = jvmProfile();
    const profile = { ...baseProfile, checks: [...baseProfile.checks, second] };
    const firstReceipt = jvmReceiptFixture(first);
    const secondReceipt = {
      ...firstReceipt,
      recipeId: second.recipeId,
      assertions: second.assertions,
      id: "receipt-2",
      attemptId: "check-attempt-2",
      artifact: { ...firstReceipt.artifact, applicationVersion: "25.1" },
    };
    const jvmBuild = verifyJvmBuildContext(card, { ...card, source })!;
    const bindings = [firstReceipt, secondReceipt].map(({ id, recipeId }) => ({
      receiptId: id,
      recipeId,
    }));
    const scope = { scope: "card", cardId: first.cardId };
    const expected = {
      runId,
      planRef,
      candidate: tree,
      jvmBuild,
      attempts: Object.fromEntries(
        [firstReceipt, secondReceipt].map(({ recipeId, attemptId }) => [
          recipeId,
          attemptId,
        ]),
      ),
    };

    // then: version policy, recipe, attempt and successful observations must all match
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings,
        [firstReceipt, secondReceipt],
        expected,
      ),
    ).toBe(true);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings,
        [firstReceipt, secondReceipt],
        { ...expected, jvmBuild: undefined },
      ),
    ).toBe(false);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings,
        [firstReceipt, { ...secondReceipt, artifact: firstReceipt.artifact }],
        expected,
      ),
    ).toBe(false);
    const failed = {
      ...firstReceipt,
      passed: false,
      completion: { kind: "exited", exitCode: 1 },
    };
    const check = {
      runId,
      planRef,
      attemptId,
      checkerDigest,
      imageId,
      candidate: tree,
      jvmBuild,
    };
    expect(receiptMatchesCheck(failed, first, check)).toBe(true);
    expect(receiptAuthorizesPass(failed, first, check)).toBe(false);
    expect(
      receiptMatchesCheck(failed, first, {
        ...check,
        attemptId: "stale-attempt",
      }),
    ).toBe(false);
    expect(
      checksEvidenceComplete(
        profile,
        scope,
        bindings,
        [failed, secondReceipt],
        expected,
      ),
    ).toBe(false);
  });
});
