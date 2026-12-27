import { expect, it, vi } from "vitest";
import { approvedProfile } from "../../../src/domain/contracts.js";
import {
  matchingSyncCheck,
  reserveStageCheck,
  stageCheckKey,
  stageCheckBlock,
  stageCheckAllowsReview,
  checkBinding,
  newStageCheckGate,
  prepareSyncCheckAttempt,
  recordSyncCheck,
  type SyncCheckPort,
} from "../../../src/domain/conflicts/checks.js";
import { validProfile } from "../../fixtures.js";

it("preserves the truthful failed check while denying a receipt from another subject generation or phase", async () => {
  // given: an authorized pre-sync attempt and its independently observed failed check
  const profile = approvedProfile.parse(validProfile());
  const owner = {
    runId: "run",
    planRef: "approved",
    repository: profile.target.repository,
  };
  const binding = {
    repository: owner.repository,
    taskRef: "refs/heads/task",
    taskHead: "d".repeat(40),
    mainRef: "refs/heads/main",
    mainTip: profile.target.mainTip,
    targetPinId: null,
    previewId: "preview",
  };
  const subject = {
    owner,
    binding,
    tree: "e".repeat(40),
    phase: "pre-sync" as const,
    sourceId: "preview",
    generation: 10,
  };
  const attempt = prepareSyncCheckAttempt(
    "attempt",
    "stage-check",
    11,
    subject,
    profile,
  );
  if (!attempt) throw Error("attempt");
  if (attempt.recipe.name !== "npm-test")
    throw new Error("Expected npm fixture");
  const receipt = {
    version: 1 as const,
    kind: "check" as const,
    scope: "stage" as const,
    id: "failed-check",
    runId: owner.runId,
    planRef: owner.planRef,
    recipeId: attempt.recipe.recipeId,
    attemptId: attempt.id,
    candidate: subject.tree,
    checkerDigest: attempt.checker.digest,
    imageId: attempt.checker.imageId,
    checkId: attempt.recipe.name,
    argv: attempt.recipe.argv,
    assertions: attempt.recipe.assertions,
    observedExitCode: 1,
    observedDigest: null,
    passed: false,
  };
  const execution = {
    id: "observation",
    attemptId: attempt.id,
    subject,
    startedVersion: 12,
    observedVersion: 13,
    receipt,
  };
  const command = {
    attemptId: attempt.id,
    observationId: execution.id,
    expectedVersion: 14,
  };
  const facts = {
    version: 14,
    attempt,
    execution,
    previous: null,
    stageCheckGate: reserveStageCheck(newStageCheckGate(subject), attempt),
  };
  const apply = vi.fn<SyncCheckPort["apply"]>(async () => "recorded");
  // when: storing and replaying the check after observation
  expect(await recordSyncCheck(command, facts, { apply })).toMatchObject({
    kind: "recorded",
  });
  const record = apply.mock.calls[0]![0];
  expect(
    await recordSyncCheck(
      command,
      { ...facts, version: 16, previous: record },
      { apply },
    ),
  ).toMatchObject({ kind: "duplicate" });
  // then: its evidence is retained with the original identity and observation, once
  expect(apply).toHaveBeenCalledOnce();
  expect(record).toMatchObject({
    execution: { receipt: { passed: false, observedExitCode: 1 } },
    recordedVersion: 15,
  });
  expect(matchingSyncCheck(subject, receipt, 15, record)).toBe(true);
  for (const other of [
    { ...subject, generation: 11 },
    { ...subject, phase: "post-sync" as const },
    { ...subject, binding: { ...binding, taskHead: "a".repeat(40) } },
  ])
    expect(matchingSyncCheck(other, receipt, 15, record)).toBe(false);
  expect(matchingSyncCheck(subject, receipt, 14, record)).toBe(false);
  // An independently observed receipt cannot finish an attempt absent from the durable stage index.
  const unreserved = { ...facts, stageCheckGate: newStageCheckGate(subject) };
  expect(await recordSyncCheck(command, unreserved, { apply })).toMatchObject({
    kind: "rejected",
  });
  expect(apply).toHaveBeenCalledOnce();
});

it("indexes pending checks by stable stage and preserves out-of-order results without making them current", async () => {
  // given: two mandatory recipes and two independently observed previews of the same Git candidate
  const draft = validProfile();
  draft.checks.push({
    ...draft.checks.find((entry) => entry.scope === "stage")!,
    recipeId: "other-stage-check",
  });
  const profile = approvedProfile.parse(draft);
  const owner = {
    runId: "run",
    planRef: "approved",
    repository: profile.target.repository,
  };
  const subject = {
    owner,
    phase: "pre-sync" as const,
    sourceId: "preview-1",
    generation: 10,
    tree: "a".repeat(40),
    binding: {
      repository: owner.repository,
      taskRef: "refs/heads/task",
      taskHead: "b".repeat(40),
      mainRef: "refs/heads/main",
      mainTip: profile.target.mainTip,
      targetPinId: null,
      previewId: "preview-1",
    },
  };
  const refreshed = {
    ...subject,
    sourceId: "preview-2",
    generation: 12,
    binding: { ...subject.binding, previewId: "preview-2" },
  };
  const postSync = {
    ...refreshed,
    phase: "post-sync" as const,
    sourceId: "sync-receipt",
  };
  expect(stageCheckKey(refreshed)).toEqual(stageCheckKey(subject));
  expect(stageCheckKey(postSync)).not.toEqual(stageCheckKey(subject));
  function attempt(
    id: string,
    recipeId: string,
    version: number,
    target: typeof subject | typeof postSync = refreshed,
  ) {
    const reserved = prepareSyncCheckAttempt(
      id,
      recipeId,
      version,
      target,
      profile,
    );
    if (!reserved) throw Error("attempt");
    return reserved;
  }
  async function finish(
    a: ReturnType<typeof attempt>,
    gate: NonNullable<ReturnType<typeof reserveStageCheck>>,
    version: number,
    { passed = true, live = true } = {},
  ) {
    if (a.recipe.name !== "npm-test") throw new Error("Expected npm fixture");
    const receipt = {
      version: 1 as const,
      kind: "check" as const,
      scope: "stage" as const,
      id: "receipt-" + a.id,
      runId: owner.runId,
      planRef: owner.planRef,
      recipeId: a.recipe.recipeId,
      attemptId: a.id,
      candidate: a.subject.tree,
      checkerDigest: a.checker.digest,
      imageId: a.checker.imageId,
      checkId: a.recipe.name,
      argv: a.recipe.argv,
      assertions: a.recipe.assertions,
      observedExitCode: passed ? 0 : 1,
      observedDigest: passed ? a.recipe.assertions[1].digest : null,
      passed,
    };
    const execution = {
      id: "observation-" + a.id,
      attemptId: a.id,
      subject: a.subject,
      startedVersion: a.reservedVersion,
      observedVersion: version,
      receipt,
    };
    const apply = vi.fn<SyncCheckPort["apply"]>(async () => "recorded");
    const result = await recordSyncCheck(
      {
        attemptId: a.id,
        observationId: execution.id,
        expectedVersion: version,
      },
      {
        version,
        attempt: a,
        execution,
        previous: null,
        stageCheckGate: gate,
        live,
      },
      { apply },
    );
    return { result, write: apply.mock.calls[0] };
  }

  const older = attempt("older", "stage-check", 10, subject);
  const first = reserveStageCheck(newStageCheckGate(subject), older);
  if (!first) throw Error("first");
  const other = attempt("other", "other-stage-check", 12);
  const both = reserveStageCheck(first, other);
  if (!both) throw Error("both");
  // when: a passing check settles after main moves before the stage subject refreshes
  const superseded = await finish(older, first, 11, { live: false });

  // then: the pass is recorded without becoming current evidence
  expect(superseded.result).toMatchObject({ kind: "recorded" });
  expect(superseded.write![0].execution.receipt.passed).toBe(true);
  expect(superseded.write![2].next).toMatchObject({ pending: [], current: [] });

  // when: a failing check settles against the same superseded checkout
  const supersededFailure = await finish(older, first, 11, {
    live: false,
    passed: false,
  });

  // then: the failure is recorded and pauses the stage
  expect(supersededFailure.result).toMatchObject({
    kind: "recorded",
    stage: "paused",
  });
  expect(supersededFailure.write![2].next.failures).toMatchObject([
    { attemptId: older.id },
  ]);

  // when: the newer checkout's second recipe finishes before the old checkout's first recipe
  const newest = await finish(other, both, 13);

  // then: the older recipe still blocks review and cannot be reserved twice
  expect(newest.result).toMatchObject({ kind: "recorded", stage: "pending" });
  const waiting = newest.write![2].next;
  expect(waiting.pending).toEqual([older]);
  expect(stageCheckBlock(waiting, refreshed)).toBe(
    "mandatory-stage-check-pending",
  );
  expect(
    reserveStageCheck(waiting, attempt("same-recipe", "stage-check", 14)),
  ).toBeNull();

  // when: the first recipe's old checkout reports a late pass
  const oldPass = await finish(older, waiting, 14);

  // then: the pass is stored without becoming evidence for the refreshed checkout
  const afterOldPass = oldPass.write![2].next;
  expect(oldPass.result).toMatchObject({ kind: "recorded" });
  expect(afterOldPass.current.map((entry) => entry.attemptId)).toEqual([
    "other",
  ]);
  expect(afterOldPass.pending).toHaveLength(0);

  // when: the same old checkout instead reports a late failure
  const oldFailure = await finish(older, waiting, 14, { passed: false });

  // then: failed evidence blocks review of the refreshed checkout
  const paused = oldFailure.write![2].next;
  expect(stageCheckBlock(paused, refreshed)).toBe(
    "mandatory-stage-check-failed",
  );
  expect(paused.failures).toMatchObject([{ attemptId: "older" }]);

  // and: the same phase blocks reuse immediately on a replacement, while another phase has its own ledger
  const replacement = attempt("replacement", "stage-check", 15);
  const pending = reserveStageCheck(afterOldPass, replacement);
  if (!pending) throw Error("replacement");
  const final = await finish(replacement, pending, 16);
  const finalGate = final.write![2].next;
  const checks = finalGate.current;
  expect(
    stageCheckAllowsReview(finalGate, { subject: refreshed, checks }),
  ).toBe(true);
  const repeated = attempt("again", "stage-check", 17);
  const underRepeat = reserveStageCheck(finalGate, repeated);
  if (!underRepeat) throw Error("repeat");
  expect(
    stageCheckAllowsReview(underRepeat, { subject: refreshed, checks }),
  ).toBe(false);
  expect(stageCheckBlock(underRepeat, refreshed)).toBe(
    "mandatory-stage-check-pending",
  );
  const completedRepeat = await finish(repeated, underRepeat, 18);
  const renewed = completedRepeat.write![2].next;
  expect(stageCheckAllowsReview(renewed, { subject: refreshed, checks })).toBe(
    false,
  );
  expect(
    stageCheckAllowsReview(renewed, {
      subject: refreshed,
      checks: renewed.current,
    }),
  ).toBe(true);
  const postAttempt = attempt("post", "stage-check", 17, postSync);
  const separate = reserveStageCheck(newStageCheckGate(postSync), postAttempt);
  if (!separate) throw Error("post sync");
  const crossing = await finish(postAttempt, pending, 18);
  expect(crossing.result).toMatchObject({ kind: "rejected" });
  expect(crossing.write).toBeUndefined();
  expect((await finish(postAttempt, separate, 18)).result).toMatchObject({
    kind: "recorded",
    stage: "clear",
  });
  expect(finalGate.current).toEqual([
    checkBinding(newest.write![0]),
    checkBinding(final.write![0]),
  ]);
});
