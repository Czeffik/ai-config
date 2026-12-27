import { expect, it, vi } from "vitest";
import {
  executionMatches,
  matchingCheckRecord,
  newCheckGate,
  newStageCheckGate,
  prepareCheckAttempt,
  prepareSyncCheckAttempt,
  recordSyncCheck,
  reserveCheck,
  reserveStageCheck,
  settleCheck,
  type SyncCheckPort,
  type SyncCheckSubject,
} from "../../../src/domain/conflicts/checks.js";
import { approvedProfile } from "../../../src/domain/contracts.js";
import {
  machineReceipt,
  type JvmBuildFacts,
} from "../../../src/domain/evidence.js";
import { jvmCheck } from "../../../src/domain/jvm-contracts.js";
import {
  jvmCheckContextFixture,
  jvmCheckFixture,
  jvmReceiptFixture,
} from "../../fixtures/jvm-contracts.js";
import { jvmProfile } from "../../fixtures/jvm-profile.js";

const {
  runId,
  planRef,
  attemptId,
  candidate: tree,
  source,
} = jvmCheckContextFixture();
const owner = { runId, planRef, repository: "/example" };
const parent = source.revision;
const head = "c".repeat(40);
const mainTip = "d".repeat(40);
const oldMainTip = "e".repeat(40);
const syncHead = {
  id: "original-sync-receipt",
  owner,
  taskRef: "refs/heads/task",
  head,
  candidate: tree,
  parents: [parent, oldMainTip] as const,
  previewId: "original-preview",
  targetPinId: "original-pin",
};
const version = 14;
const card = {
  owner,
  tree,
  head: parent,
  sourceId: "worker-output",
  generation: 10,
  phase: "ordinary-card" as const,
  origin: { cardId: "card-1" },
};
const ordinaryStage = {
  ...card,
  head,
  sourceId: "committed-stage",
  phase: "ordinary-stage" as const,
  origin: null,
};
const postSync = {
  owner,
  tree,
  sourceId: "renewed-preview",
  generation: 10,
  phase: "post-sync",
  binding: {
    repository: owner.repository,
    taskRef: syncHead.taskRef,
    taskHead: head,
    mainRef: "refs/heads/main",
    mainTip,
    targetPinId: "renewed-pin",
    previewId: "renewed-preview",
  },
} satisfies SyncCheckSubject;
const preSync = {
  ...postSync,
  phase: "pre-sync" as const,
  binding: { ...postSync.binding, taskHead: parent },
};
const commitSource = {
  kind: "verified-commit",
  revision: head,
  abbreviatedRevision: "ccccccc",
  revisionCount: 47,
} as const;

const profile = approvedProfile.parse(jvmProfile());
const cardRecipe = jvmCheck.parse(jvmCheckFixture());
const stageRecipe = jvmCheck.parse(jvmProfile().checks[1]);
const cardFacts: JvmBuildFacts = {
  runId,
  planRef,
  tree,
  head: parent,
  sourceId: card.sourceId,
  generation: card.generation,
  phase: card.phase,
  source,
};
const ordinaryStageFacts: JvmBuildFacts = {
  ...cardFacts,
  head,
  phase: ordinaryStage.phase,
  sourceId: ordinaryStage.sourceId,
  source: commitSource,
};
const syncIdentity = {
  previewId: preSync.binding.previewId,
  targetPinId: preSync.binding.targetPinId,
};
const preSyncFacts: JvmBuildFacts = {
  ...cardFacts,
  phase: preSync.phase,
  sourceId: preSync.sourceId,
  sync: syncIdentity,
};
const postSyncFacts: JvmBuildFacts = {
  ...preSyncFacts,
  phase: postSync.phase,
  head,
  source: commitSource,
  sync: { ...syncIdentity, receiptId: syncHead.id },
  observedParents: syncHead.parents,
  syncHead,
};

function prepareCard(facts?: JvmBuildFacts) {
  return prepareCheckAttempt(
    attemptId,
    version,
    card,
    cardRecipe,
    profile.checker,
    null,
    facts,
  );
}

function prepareSync(subject: SyncCheckSubject, facts?: JvmBuildFacts) {
  return prepareSyncCheckAttempt(
    attemptId,
    stageRecipe.recipeId,
    version,
    subject,
    profile,
    null,
    facts,
  );
}

function rawStageReceipt() {
  const { cardId: _cardId, ...receipt } = jvmReceiptFixture();
  return {
    ...receipt,
    scope: "stage",
    recipeId: stageRecipe.recipeId,
    candidate: head,
    candidateKind: "head",
    source: commitSource,
    artifact: { ...receipt.artifact, applicationVersion: "1.47.ccccccc" },
  };
}

function observe<S>(subject: S, rawReceipt: unknown) {
  return {
    id: "observation",
    attemptId,
    subject,
    startedVersion: version + 1,
    observedVersion: version + 2,
    receipt: machineReceipt.parse(rawReceipt),
  };
}

function pendingPostSync(rawReceipt = rawStageReceipt()) {
  const attempt = prepareSync(postSync, postSyncFacts);
  if (!attempt) throw Error("The verified JVM attempt must be admissible");
  const gate = reserveStageCheck(
    newStageCheckGate(postSync),
    attempt,
    postSyncFacts,
  );
  if (!gate) throw Error("The verified JVM attempt must be reservable");
  const execution = observe(postSync, rawReceipt);
  return {
    command: {
      attemptId,
      observationId: execution.id,
      expectedVersion: execution.observedVersion,
    },
    facts: {
      version: execution.observedVersion,
      attempt,
      execution,
      previous: null,
      stageCheckGate: gate,
    },
  };
}

it("requires independently verified card and sync context on preparation and reservation", () => {
  // given: valid ordinary and sync subjects with the same candidate tree
  const cardAttempt = prepareCard(cardFacts)!;
  const syncAttempt = prepareSync(preSync, preSyncFacts)!;
  const ordinaryGate = newCheckGate(card);
  const syncGate = newStageCheckGate(preSync);

  // when: preparing and reserving with the exact facts
  expect(cardAttempt.jvmBuild).toMatchObject(cardFacts);
  expect(syncAttempt.jvmBuild).toMatchObject(preSyncFacts);
  expect(Object.isFrozen(cardAttempt.jvmBuild?.source)).toBe(true);
  expect(
    reserveCheck(ordinaryGate, cardAttempt, true, cardFacts)?.pending,
  ).toEqual([cardAttempt]);
  expect(
    reserveStageCheck(syncGate, syncAttempt, preSyncFacts)?.pending,
  ).toEqual([syncAttempt]);

  // then: missing and changed facts cannot reserve
  expect(prepareCard()).toBeNull();
  expect(prepareSync(preSync)).toBeNull();
  expect(reserveCheck(ordinaryGate, cardAttempt, true)).toBeNull();
  expect(reserveStageCheck(syncGate, syncAttempt)).toBeNull();
  expect(
    reserveStageCheck(syncGate, syncAttempt, {
      ...preSyncFacts,
      source: { ...source, revisionCount: 21 },
    }),
  ).toBeNull();
  const { jvmBuild: _seal, ...unsealed } = cardAttempt;
  expect(reserveCheck(ordinaryGate, unsealed, true, cardFacts)).toBeNull();
});

it.each([
  ["run", { runId: "other-run" }],
  ["plan", { planRef: "other-plan" }],
  ["tree", { tree: "f".repeat(40) }],
  ["parent", { head }],
  ["source identity", { sourceId: "previous-output" }],
  ["generation", { generation: 9 }],
  ["phase", { phase: "ordinary-stage" as const }],
])("rejects a changed ordinary %s before reservation", (_field, change) => {
  // given: facts that disagree with the independently named card subject
  const facts = { ...cardFacts, ...change };
  // when: preparing the attempt
  const result = prepareCard(facts);
  // then: the mismatched identity cannot be sealed
  expect(result).toBeNull();
});

it.each([
  ["belongs to another card", { cardId: "card-2" }],
  ["has no origin", undefined],
  ["has no card ID", {}],
  ["has a blank card ID", { cardId: " " }],
])("rejects a JVM card check whose subject %s", (_reason, origin) => {
  // given: exact Git facts, a recipe for card-1 and a passing receipt for that recipe
  const subject = { ...card, origin };
  const validAttempt = prepareCard(cardFacts)!;
  const storedAttempt = { ...validAttempt, subject };
  const execution = observe(subject, jvmReceiptFixture());

  // when: both a new request and a stored attempt claim the incompatible card
  const prepared = prepareCheckAttempt(
    attemptId,
    version,
    subject,
    cardRecipe,
    profile.checker,
    null,
    cardFacts,
  );
  const reserved = reserveCheck(
    newCheckGate(subject),
    storedAttempt,
    true,
    cardFacts,
  );

  // then: matching Git metadata and a recipe-matching receipt cannot authorize the other card
  expect.soft(prepared).toBeNull();
  expect.soft(reserved).toBeNull();
  expect(executionMatches(storedAttempt, execution)).toBe(false);
});

it("checks ordinary cards at their tree and ordinary stages at their exact commit", () => {
  // given: ordinary card and stage intents, both with the same candidate tree
  const cardAttempt = prepareCard(cardFacts)!;
  const stageAttempt = prepareCheckAttempt(
    attemptId,
    version,
    ordinaryStage,
    stageRecipe,
    profile.checker,
    null,
    ordinaryStageFacts,
  )!;
  const cardExecution = observe(card, jvmReceiptFixture());
  const stageExecution = observe(ordinaryStage, rawStageReceipt());

  // when: comparing exact and substituted results
  expect(executionMatches(cardAttempt, cardExecution)).toBe(true);
  expect(executionMatches(stageAttempt, stageExecution)).toBe(true);
  const { jvmBuild: _seal, ...unsealed } = stageAttempt;
  expect(executionMatches(unsealed, stageExecution)).toBe(false);
  expect(
    executionMatches(
      stageAttempt,
      observe(ordinaryStage, {
        ...rawStageReceipt(),
        candidate: tree,
        candidateKind: "tree",
        source,
        artifact: jvmReceiptFixture().artifact,
      }),
    ),
  ).toBe(false);
  const changedHead = { ...ordinaryStage, head: parent };
  expect(
    executionMatches(
      { ...stageAttempt, subject: changedHead },
      { ...stageExecution, subject: changedHead },
    ),
  ).toBe(false);

  // then: relying on the observation as current evidence requires the independent facts again
  const record = {
    attempt: stageAttempt,
    execution: stageExecution,
    recordedVersion: stageExecution.observedVersion + 1,
  };
  expect(
    matchingCheckRecord(
      ordinaryStage,
      stageExecution.receipt,
      record.recordedVersion,
      record,
    ),
  ).toBe(false);
  expect(
    matchingCheckRecord(
      ordinaryStage,
      stageExecution.receipt,
      record.recordedVersion,
      record,
      ordinaryStageFacts,
    ),
  ).toBe(true);
  const empty = newCheckGate(ordinaryStage);
  const gate = reserveCheck(empty, stageAttempt, true, ordinaryStageFacts)!;
  expect(settleCheck(record, empty, true, ordinaryStageFacts)).toBe(empty);
  expect(settleCheck(record, gate, undefined, ordinaryStageFacts)).toBe(gate);
  expect(settleCheck(record, gate, true)).toBe(gate);
  expect(
    settleCheck(record, gate, true, ordinaryStageFacts).current,
  ).toHaveLength(1);
});

it("derives an artifact version from the selected recipe on the same sealed commit", () => {
  // given: two recipes with distinct version policies for the same JVM stage
  const raw = rawStageReceipt();
  const assertions = {
    ...raw.assertions,
    artifact: {
      ...raw.assertions.artifact,
      version: { kind: "fixed", value: "2.0.0" },
    },
  };
  const fixedRecipe = jvmCheck.parse({
    ...stageRecipe,
    recipeId: "stage-fixed",
    assertions,
  });
  const fixedReceipt = {
    ...raw,
    recipeId: fixedRecipe.recipeId,
    assertions,
    artifact: { ...raw.artifact, applicationVersion: "2.0.0" },
  };
  const gitAttempt = prepareCheckAttempt(
    attemptId,
    version,
    ordinaryStage,
    stageRecipe,
    profile.checker,
    null,
    ordinaryStageFacts,
  )!;
  const fixedAttempt = prepareCheckAttempt(
    attemptId,
    version,
    ordinaryStage,
    fixedRecipe,
    profile.checker,
    null,
    ordinaryStageFacts,
  )!;
  const gitExecution = observe(ordinaryStage, raw);
  const fixedExecution = observe(ordinaryStage, fixedReceipt);

  // when: comparing both independently computed versions to the selected recipe
  expect(executionMatches(gitAttempt, gitExecution)).toBe(true);
  expect(executionMatches(fixedAttempt, fixedExecution)).toBe(true);

  // then: a self-consistent pass cannot stand in for the other recipe
  expect(executionMatches(gitAttempt, fixedExecution)).toBe(false);
  expect(executionMatches(fixedAttempt, gitExecution)).toBe(false);
});

it("seals post-sync against the merge HEAD and current renewed pin", () => {
  // given: a verified original merge receipt and an independently renewed pin
  const attempt = prepareSync(postSync, postSyncFacts);
  // when: comparing the original proof and substitutions
  expect(attempt?.jvmBuild).toMatchObject({
    head,
    tree,
    parents: [parent, oldMainTip],
    sync: { ...syncIdentity, receiptId: syncHead.id },
  });
  // then: an unverified merge receipt, old pin, and changed parent order cannot serve as post-sync facts
  const { syncHead: _receipt, ...unproved } = postSyncFacts;
  for (const facts of [
    unproved,
    { ...postSyncFacts, observedParents: [oldMainTip, parent] },
    {
      ...postSyncFacts,
      sync: {
        ...syncIdentity,
        targetPinId: syncHead.targetPinId,
        receiptId: syncHead.id,
      },
    },
    {
      ...postSyncFacts,
      sync: {
        ...syncIdentity,
        previewId: syncHead.previewId,
        receiptId: syncHead.id,
      },
    },
    { ...postSyncFacts, sync: { ...syncIdentity, receiptId: "substitute" } },
    { ...postSyncFacts, syncHead: { ...syncHead, head: parent } },
    { ...postSyncFacts, syncHead: { ...syncHead, candidate: oldMainTip } },
  ]) {
    expect(prepareSync(postSync, facts)).toBeNull();
  }
});

it("rejects absent or changed current Git facts before promoting a sync pass", async () => {
  // given: a reserved post-sync check and its matching execution
  const { command, facts } = pendingPostSync();
  const apply = vi.fn<SyncCheckPort["apply"]>(async () => "recorded");
  const changed = {
    ...postSyncFacts,
    source: { ...commitSource, abbreviatedRevision: "cccccccc" },
  };

  // when: settling without a live declaration, facts or a matching seal
  for (const addition of [
    { jvmBuildFacts: postSyncFacts },
    { live: true },
    { live: true, jvmBuildFacts: changed },
    { live: true, jvmBuildFacts: preSyncFacts },
  ]) {
    expect(
      await recordSyncCheck(command, { ...facts, ...addition }, { apply }),
    ).toMatchObject({ kind: "rejected" });
  }
  expect(apply).not.toHaveBeenCalled();

  // then: exact current facts promote the original receipt and exact replay writes nothing
  expect(
    await recordSyncCheck(
      command,
      { ...facts, live: true, jvmBuildFacts: postSyncFacts },
      { apply },
    ),
  ).toMatchObject({ kind: "recorded" });
  const [previous, , stage] = apply.mock.calls[0]!;
  expect(stage.next.current).toMatchObject([
    { attemptId, receiptId: facts.execution.receipt.id },
  ]);
  expect(
    await recordSyncCheck(
      command,
      { ...facts, previous, version: facts.version + 3 },
      { apply },
    ),
  ).toMatchObject({ kind: "duplicate" });
  expect(
    await recordSyncCheck(
      command,
      {
        ...facts,
        previous: {
          ...previous,
          recordedVersion: previous.recordedVersion + 1,
        },
      },
      { apply },
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(apply).toHaveBeenCalledOnce();
});

it("records superseded passes and failures with the original seal without granting current authority", async () => {
  // given: the independently observed original checker results after the subject is superseded
  const passed = pendingPostSync();
  const failed = pendingPostSync({
    ...rawStageReceipt(),
    completion: { kind: "exited", exitCode: 1 },
    passed: false,
  });
  const apply = vi.fn<SyncCheckPort["apply"]>(async () => "recorded");

  // when: both observations settle against their original attempt
  expect(
    await recordSyncCheck(
      passed.command,
      { ...passed.facts, live: false },
      { apply },
    ),
  ).toMatchObject({ kind: "recorded", stage: "clear" });
  const newerSubject = { ...postSync, generation: postSync.generation + 1 };
  const newerGate = { ...failed.facts.stageCheckGate, subject: newerSubject };
  expect(
    await recordSyncCheck(
      failed.command,
      { ...failed.facts, stageCheckGate: newerGate },
      { apply },
    ),
  ).toMatchObject({ kind: "recorded", stage: "paused" });

  // then: the pass is historical while the truthful failure is retained
  expect(apply.mock.calls[0]![2].next.current).toEqual([]);
  expect(apply.mock.calls[1]![2].next.failures).toMatchObject([{ attemptId }]);
  expect(apply.mock.calls[1]![2].next.current).toEqual([]);
  expect(apply).toHaveBeenCalledTimes(2);
});
