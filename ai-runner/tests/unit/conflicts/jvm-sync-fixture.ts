import {
  recordSyncCheck,
  type StageCheckGate,
  type SyncCheckAttempt,
  type SyncCheckRecord,
  type SyncCheckSubject,
} from "../../../src/domain/conflicts/checks.js";
import {
  decideSyncCheck,
  decideSyncPreview,
  type SyncCheckSet,
} from "../../../src/domain/conflicts/sync.js";
import {
  machineReceipt,
  type JvmBuildFacts,
} from "../../../src/domain/evidence.js";
import { jvmReceiptFixture } from "../../fixtures/jvm-contracts.js";
import { jvmChainFixture } from "../delivery/jvm-links-fixture.js";

type CheckFacts = Parameters<typeof decideSyncCheck>[1];
const tree = "d".repeat(40);
const mainTip = "e".repeat(40);
export const mergeCommit = "f".repeat(40);

export function jvmSyncFixture() {
  const chain = jvmChainFixture();
  const { active, command, currentApproval, link, historical, runId, planRef } =
    chain;
  const { repository, head: baseline, ...plan } = command;
  const owner = { runId, planRef, repository };
  const branch = {
    repository,
    taskRef: "refs/heads/task",
    taskHead: link.commit,
    mainRef: "refs/heads/main",
    mainTip,
  };
  const targetPin = {
    ...branch,
    owner,
    id: "current-pin",
    approvedMainTip: active.profile.target.mainTip,
    previousMainTip: active.profile.target.mainTip,
    planReviewId: active.review!.receiptId,
    approvalProofId: active.approval!.proofId,
  };
  const stateVersion = 18;
  const request = {
    plan,
    branch,
    links: [link],
    planTaskIntent: active.plan.goal,
    targetPinId: targetPin.id,
  };
  const facts = {
    ...branch,
    preview: {
      ...branch,
      base: baseline,
      kind: "clean" as const,
      tree,
      previewId: "clean-preview",
      observedVersion: stateVersion - 1,
    },
    ancestors: { base: baseline, taskHead: branch.taskHead, mainTip },
    targetPin,
    stateVersion,
    sessionsStarted: 2,
    conflictsStarted: 0,
    spentUsd: "0",
    uncertain: false,
    checks: null,
    workerEffects: [],
    reviewSlot: null,
    checkSlot: null,
  };
  let approvalVersion = stateVersion;
  let observedBuild: JvmBuildFacts | null = null;
  const stageGates: Partial<Record<SyncCheckSubject["phase"], StageCheckGate>> =
    {};
  const records = new Map<string, SyncCheckRecord>();
  const source = {
    ...historical,
    readCurrentApproval: (id: string) =>
      id === runId
        ? {
            state: currentApproval.state,
            facts: {
              ...currentApproval.facts,
              review: {
                ...currentApproval.facts.review,
                stateVersion: approvalVersion,
              },
            },
          }
        : null,
    syncJvmBuildFacts: () => observedBuild,
    stageCheckGate: (
      key: readonly [string, string, string, SyncCheckSubject["phase"]],
    ) => stageGates[key[3]] ?? null,
    syncCheck: (id: string) => records.get(id) ?? null,
  };
  const preview = decideSyncPreview(request, facts, source);
  if (preview.kind !== "prepare-checks" || preview.intake !== "ready")
    throw Error(
      `Sync fixture has no verified card history: ${JSON.stringify(preview)}`,
    );
  const candidate = preview.candidate;
  const preBuild: JvmBuildFacts = {
    runId,
    planRef,
    phase: "pre-sync",
    tree,
    head: branch.taskHead,
    sourceId: facts.preview.previewId,
    generation: facts.preview.observedVersion,
    sync: { targetPinId: targetPin.id, previewId: facts.preview.previewId },
    source: {
      kind: "verified-parent",
      revision: branch.taskHead,
      abbreviatedRevision: branch.taskHead.slice(0, 7),
      revisionCount: 22,
    },
  };
  observedBuild = preBuild;
  const recipe = active.profile.checks.find(
    (entry) => entry.scope === "stage",
  )!;
  const checkCommand = {
    request,
    purpose: "pre-sync" as const,
    expectedVersion: stateVersion,
    recipeId: recipe.recipeId,
    attemptId: "check-pre-sync",
  };
  function readApprovalAt(version: number) {
    approvalVersion = version;
  }
  function readBuild(build: JvmBuildFacts | null) {
    observedBuild = build;
  }
  async function settleCheck(
    attempt: SyncCheckAttempt,
    gate: StageCheckGate,
    build: JvmBuildFacts,
    current: CheckFacts,
    passed = true,
  ) {
    stageGates[attempt.subject.phase] = gate;
    const { cardId: _cardId, ...raw } = jvmReceiptFixture();
    const committed = build.phase === "post-sync";
    const receipt = machineReceipt.parse({
      ...raw,
      id: `receipt-${attempt.id}`,
      scope: "stage",
      recipeId: attempt.recipe.recipeId,
      runId,
      planRef,
      attemptId: attempt.id,
      candidate: committed ? build.head : build.tree,
      candidateKind: committed ? "head" : "tree",
      source: build.source,
      passed,
      completion: { kind: "exited", exitCode: passed ? 0 : 1 },
      artifact: {
        ...raw.artifact,
        applicationVersion: `1.${build.source.revisionCount}.${build.source.abbreviatedRevision}`,
      },
    });
    const version = attempt.reservedVersion + 1;
    const execution = {
      id: `exit-${attempt.id}`,
      attemptId: attempt.id,
      subject: attempt.subject,
      startedVersion: attempt.reservedVersion,
      observedVersion: version,
      receipt,
    };
    const result = await recordSyncCheck(
      {
        expectedVersion: version,
        attemptId: attempt.id,
        observationId: execution.id,
      },
      {
        version,
        execution,
        attempt,
        previous: null,
        stageCheckGate: gate,
        live: true,
        jvmBuildFacts: build,
      },
      {
        apply: async (record, _version, stage) => {
          if (!stage) throw Error("Missing stage check update");
          records.set(attempt.id, record);
          stageGates[attempt.subject.phase] = stage.next;
          return "recorded";
        },
      },
    );
    if (result.kind !== "recorded")
      throw Error(`Fixture check was not recorded: ${JSON.stringify(result)}`);
    const record = records.get(attempt.id)!;
    const checks: SyncCheckSet = {
      candidate: current.candidate!,
      receipts: [receipt],
      bindings: [{ recipeId: recipe.recipeId, receiptId: receipt.id }],
      attempts: { [recipe.recipeId]: attempt.id },
    };
    const stateVersion = record.recordedVersion;
    readApprovalAt(stateVersion);
    return { ...current, checks, stateVersion };
  }
  return {
    source,
    active,
    owner,
    request,
    checkCommand,
    facts: { ...facts, candidate },
    preBuild,
    readApprovalAt,
    readBuild,
    settleCheck,
  };
}

export function syncReviewer(
  candidate: SyncCheckSet["candidate"],
  scenario: ReturnType<typeof jvmSyncFixture>,
  label: string,
) {
  const { active, owner } = scenario;
  const attemptId = `review-attempt-${label}`;
  return {
    ...owner,
    id: `review-assignment-${label}`,
    attemptId,
    generation: 1,
    role: "reviewer" as const,
    scope: { kind: "stage" as const },
    actor: "independent-reviewer",
    sessionId: `review-session-${label}`,
    profileId: active.profile.id,
    requested: active.profile.roles.reviewer,
    worktree: {
      ...owner,
      id: `view-${label}`,
      claimId: `review-claim-${label}`,
      generation: 1,
      attemptId,
      path: `/workers/${label}`,
      ref: `refs/heads/codex/${label}`,
      head: candidate.taskHead,
      access: "read" as const,
    },
    files: [],
    input: candidate.tree,
    reviewId: `sync-review-${label}`,
    toolPolicy: "restricted-v1" as const,
    reviewSubject: {
      worker: active.profile.identity.operator,
      ref: candidate.taskRef,
      head: candidate.taskHead,
      claimId: null,
      generation: null,
      workerAttemptId: null,
    },
  };
}
