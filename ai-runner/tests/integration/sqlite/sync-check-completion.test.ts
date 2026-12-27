import { expect, it } from "vitest";
import {
  newStageCheckGate,
  recordSyncCheck,
  reserveStageCheck,
  stageCheckKey,
  type SyncCheckAttempt,
  type SyncCheckRecord,
} from "../../../src/domain/conflicts/checks.js";
import type { SyncCheckSet } from "../../../src/domain/conflicts/sync.js";
import { machineReceipt } from "../../../src/domain/evidence.js";
import type { OfflineCheckResult } from "../../../src/infrastructure/checks/index.js";
import { withLocalRun } from "../../../src/infrastructure/processes/local-supervisor.js";
import { holds } from "../../../src/infrastructure/sqlite/effects.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { syncCheckNeedsReconciliation } from "../../../src/infrastructure/sqlite/sync.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { fixture } from "../../unit/coordination/ordinary-check-fixtures.js";
import { temporaryHome } from "./fixtures.js";

function startSyncCheck(
  store: ReturnType<typeof openSqliteRunner>,
  seed: ReturnType<typeof openStorage>,
) {
  const f = fixture("stage", false, true);
  const { state, version } = f.run();
  const { owner } = f;
  const { profile } = state.history.at(-1)!;
  const recipe = profile.checks.find((entry) => entry.scope === "stage")!;
  const binding = {
    repository: owner.repository,
    taskRef: `refs/heads/${profile.target.branch}`,
    taskHead: state.head,
    mainRef: "refs/heads/main",
    mainTip: profile.target.mainTip,
    previewId: "preview",
    targetPinId: null,
  };
  const attempt: SyncCheckAttempt = {
    id: "sync-check",
    subject: {
      owner,
      binding,
      tree: "b".repeat(40),
      phase: "pre-sync",
      sourceId: "preview",
      generation: version,
    },
    recipe,
    checker: profile.checker,
    expectedVersion: version,
    reservedVersion: version + 1,
    retryId: null,
  };
  const key = [owner.runId, owner.planRef];
  const evidenceKey = [...key, attempt.id];
  const stageKey = stageCheckKey(attempt.subject);
  const gate = reserveStageCheck(newStageCheckGate(attempt.subject), attempt)!;
  expect(
    seed.write((tx) => {
      tx.insert("run", [owner.runId], {
        state,
        version,
        phase: "checking",
        sessionsStarted: 0,
        spentUsd: "0",
      });
      tx.insert("sync-binding", key, binding);
      tx.insert("sync-candidate", key, {
        ...binding,
        owner,
        previewVersion: version,
        base: binding.mainTip,
        tree: attempt.subject.tree,
        resolution: null,
      } satisfies SyncCheckSet["candidate"]);
    }),
  ).toBe("recorded");
  const supervisor = store.claimSupervisor(owner.runId, null)!;
  const { sync } = store.run(supervisor);
  expect(
    sync.reserveCheck({
      kind: "eligible",
      attempt,
      stageKey,
      expectedGate: null,
      stageCheckGate: gate,
    }),
  ).toBe("recorded");
  expect(sync.startCheck(attempt, version + 1)).toBe("recorded");
  const generation = version + 2;
  return {
    owner,
    attempt,
    evidenceKey,
    stageKey,
    gate,
    sync,
    generation,
    supervisor,
    operator: state.owner,
    plan: state.history.at(-1)!,
  };
}

it.each([
  { live: true, passed: true, phase: "checked" },
  { live: false, passed: true, phase: "checking" },
  { live: false, passed: false, phase: "paused" },
])(
  "settles the observed sync check and its evidence atomically ($live, $passed)",
  async ({ live, passed, phase }) => {
    // given: an authorized executing stage check with a fully observed checker result
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    using seed = openStorage(temp.home);
    const { owner, attempt, evidenceKey, stageKey, gate, sync, generation } =
      startSyncCheck(store, seed);
    const { recipe, checker } = attempt;
    expect(sync.authorizeCheckDispatch(attempt, generation, generation)).toBe(
      "recorded",
    );
    if (recipe.name !== "npm-test") throw new Error("Expected npm fixture");
    const receipt = machineReceipt.parse({
      version: 1,
      kind: "check",
      id: "sync-check-receipt",
      runId: owner.runId,
      planRef: owner.planRef,
      scope: "stage",
      recipeId: recipe.recipeId,
      attemptId: attempt.id,
      candidate: attempt.subject.tree,
      checkerDigest: checker.digest,
      imageId: checker.imageId,
      checkId: recipe.name,
      argv: recipe.argv,
      assertions: recipe.assertions,
      observedExitCode: passed ? 0 : 1,
      observedDigest: passed ? recipe.assertions[1].digest : null,
      passed,
    });
    const result = {
      kind: "observed",
      disposition: passed ? "passed" : "required-test-failed",
      cleanup: "confirmed",
      containers: ["observed-container"],
      names: ["observed-name"],
      receipt,
      probe: null,
      failingAssertions: passed ? [] : ["exit-zero"],
      reproduction: {
        recipeId: receipt.recipeId,
        tree: attempt.subject.tree,
        checkerDigest: receipt.checkerDigest,
        imageId: receipt.imageId,
      },
    } satisfies OfflineCheckResult;
    const execution: SyncCheckRecord["execution"] = {
      id: "sync-check-execution",
      attemptId: attempt.id,
      subject: attempt.subject,
      startedVersion: generation,
      observedVersion: generation,
      receipt,
    };
    const complete = (
      diagnostic: Extract<OfflineCheckResult, { kind: "observed" }> = result,
    ) =>
      recordSyncCheck(
        {
          attemptId: attempt.id,
          observationId: execution.id,
          expectedVersion: generation,
        },
        {
          version: generation,
          attempt,
          execution,
          previous: null,
          stageCheckGate: gate,
          live,
        },
        sync.checkWithObservation(diagnostic, 24),
      );

    // then: uncertain cleanup or a mismatched diagnostic cannot complete the attempt
    expect(await complete({ ...result, cleanup: "uncertain" })).toMatchObject({
      kind: "rejected",
    });
    expect(
      await complete({
        ...result,
        receipt: { ...receipt, id: "another-receipt" },
      }),
    ).toMatchObject({ kind: "rejected" });

    // when: a collision at the final settlement event rejects the completion
    const eventKey = [`sync-check:${attempt.id}`];
    expect(
      seed.write((tx) => tx.insert("event-id", eventKey, { occupied: true })),
    ).toBe("recorded");
    expect(await complete()).toMatchObject({ kind: "rejected" });

    // then: a reopened reader sees neither partial evidence nor any custody changes
    using reopened = openStorage(temp.home, "read-only");
    reopened.inspect((tx) => {
      expect(tx.get("checker-diagnostics", evidenceKey)).toBeNull();
      expect(tx.get("checker-measurement", evidenceKey)).toBeNull();
      expect(tx.get("sync-check-execution", [execution.id])).toBeNull();
      expect(tx.get("sync-check-execution-used", [execution.id])).toBeNull();
      expect(tx.get("check-receipt", [receipt.id])).toBeNull();
      expect(tx.get("evidence-id", [receipt.id])).toBeNull();
      expect(tx.all("event", [owner.runId])).toEqual([]);
      expect(tx.get("run", [owner.runId])).toMatchObject({
        phase: "checking",
        version: generation,
      });
      expect(tx.get("sync-check", [attempt.id])).toBeNull();
      expect(tx.get("stage-gate", stageKey)).toEqual(gate);
      expect(holds(tx, owner).checker).toEqual({
        attemptId: attempt.id,
        generation,
        state: "executing",
      });
    });

    // when: the same trusted observation can commit
    expect(seed.write((tx) => tx.delete("event-id", eventKey))).toBe(
      "recorded",
    );
    expect(await complete()).toMatchObject({
      kind: "recorded",
      stage: passed ? "clear" : "paused",
    });

    // then: the full evidence and transition are durable together
    reopened.inspect((tx) => {
      expect(tx.get("checker-diagnostics", evidenceKey)).toEqual(result);
      expect(tx.get("checker-measurement", evidenceKey)).toEqual({
        receiptId: receipt.id,
        durationMs: 24,
      });
      expect(tx.get("sync-check-execution", [execution.id])).toEqual(execution);
      expect(tx.get("sync-check-execution-used", [execution.id])).toBe(
        attempt.id,
      );
      expect(tx.get("check-receipt", [receipt.id])).toEqual(receipt);
      expect(tx.get("sync-check", [attempt.id])).toEqual({
        attempt,
        execution,
        recordedVersion: generation + 1,
      });
      expect(tx.get("stage-gate", stageKey)).toMatchObject({
        pending: [],
        current:
          live && passed
            ? [{ attemptId: attempt.id, receiptId: receipt.id }]
            : [],
        failures: passed
          ? []
          : [{ attemptId: attempt.id, receiptId: receipt.id }],
      });
      expect(holds(tx, owner).checker).toBeNull();
      expect(tx.get("run", [owner.runId])).toMatchObject({
        phase,
        version: generation + 1,
      });
      expect(tx.all("event", [owner.runId])).toHaveLength(1);
    });
  },
);

it("retires a started sync check with its verified non-dispatch diagnostics", () => {
  // given: an executing check for the original pin whose dispatch has not been authorized
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  using seed = openStorage(temp.home);
  const { owner, attempt, evidenceKey, stageKey, gate, sync, generation } =
    startSyncCheck(store, seed);
  const { binding } = attempt.subject;
  const observed = { ...binding, mainTip: "9".repeat(40) };
  const advancement = {
    from: binding.mainTip,
    to: observed.mainTip,
    ancestry: "forward" as const,
  };
  const diagnostic = {
    kind: "blocked",
    reason: "unverified-start",
    cleanup: "not-needed",
    containers: [],
    names: [],
  } satisfies OfflineCheckResult;
  const retire = (result: Extract<OfflineCheckResult, { kind: "blocked" }>) =>
    sync.retireUndispatchedCheck(
      attempt,
      generation,
      generation,
      { observed, advancement },
      result,
    );
  const assertHeld = () =>
    seed.inspect((tx) => {
      expect(holds(tx, owner).checker).toMatchObject({
        attemptId: attempt.id,
        generation,
        state: "executing",
      });
      expect(tx.get("stage-gate", stageKey)).toEqual(gate);
      expect(tx.get("sync-check-dispatch", [attempt.id])).toMatchObject({
        state: "pending",
      });
    });

  // when: cleanup is uncertain or exact diagnostics cannot be attached
  expect(retire({ ...diagnostic, cleanup: "uncertain" })).toBe("conflict");
  assertHeld();
  const previous = { existingDiagnostic: true };
  expect(
    seed.write((tx) => tx.insert("checker-diagnostics", evidenceKey, previous)),
  ).toBe("recorded");
  expect(retire(diagnostic)).toBe("conflict");
  assertHeld();
  expect(seed.read((tx) => tx.get("checker-diagnostics", evidenceKey))).toEqual(
    previous,
  );

  // when: the original epoch can retire with confirmed non-dispatch
  expect(
    seed.write((tx) => tx.delete("checker-diagnostics", evidenceKey)),
  ).toBe("recorded");
  expect(retire(diagnostic)).toBe("recorded");

  // then: diagnostics and retirement are durable together, without check evidence
  using reopened = openStorage(temp.home, "read-only");
  reopened.inspect((tx) => {
    expect(tx.get("checker-diagnostics", evidenceKey)).toEqual(diagnostic);
    expect(tx.get("sync-check-dispatch", [attempt.id])).toMatchObject({
      state: "retired",
      generation,
      observed,
      advancement,
    });
    expect(holds(tx, owner).checker).toBeNull();
    expect(tx.get("stage-gate", stageKey)).toEqual({ ...gate, pending: [] });
    expect(tx.get("checker-measurement", evidenceKey)).toBeNull();
    expect(tx.get("sync-check", [attempt.id])).toBeNull();
  });
});

function startApprovedSyncCheck(
  store: ReturnType<typeof openSqliteRunner>,
  seed: ReturnType<typeof openStorage>,
) {
  const started = startSyncCheck(store, seed);
  const { owner, operator, plan } = started;
  const { proofId } = plan.approval!;
  const { receiptId: reviewId, reviewer } = plan.review!;
  const authority = { actor: operator, proofId };
  expect(
    seed.write((tx) => {
      tx.insert("authority", [owner.runId, proofId], authority);
      tx.insert("plan-approval", [owner.runId, proofId], {
        owner,
        authority,
        reviewId,
      });
      tx.insert("plan-review", [reviewId], {
        id: reviewId,
        runId: owner.runId,
        planRef: owner.planRef,
        author: plan.plan.author,
        reviewer,
        passed: true,
      });
    }),
  ).toBe("recorded");
  return started;
}

it.each([
  "matching custody",
  "unrelated epoch",
  "missing start",
  "missing stage gate",
  "mixed binding",
  "conflicting diagnostic",
  "conflicting execution",
])(
  "captures only exact stopped sync checker evidence with %s",
  async (evidence) => {
    // given: an approved check whose managed supervisor stopped before dispatch
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    using seed = openStorage(temp.home);
    const {
      owner,
      attempt,
      evidenceKey,
      stageKey,
      sync: old,
      generation,
      supervisor,
      operator,
    } = startApprovedSyncCheck(store, seed);
    const { binding } = attempt.subject;
    const key = [owner.runId, owner.planRef];
    const target = {
      observed: { ...binding, mainTip: "9".repeat(40) },
      advancement: {
        from: binding.mainTip,
        to: "9".repeat(40),
        ancestry: "forward" as const,
      },
    };
    expect(
      seed.write((tx) => {
        // The former managed process has exited. Its token still occupies SQLite.
        tx.insert("managed-supervisor", [owner.runId], true);
        switch (evidence) {
          case "unrelated epoch":
            tx.put("sync-check-dispatch", [attempt.id], {
              supervisor: { ...supervisor, token: "unrelated-epoch" },
              state: "pending",
            });
            break;
          case "missing start":
            tx.delete("sync-check-start", [attempt.id]);
            break;
          case "missing stage gate":
            tx.delete("stage-gate", stageKey);
            break;
          case "mixed binding":
            tx.put("sync-binding", key, {
              ...binding,
              previewId: "other-preview",
            });
            break;
          case "conflicting diagnostic":
            tx.insert("checker-diagnostics", evidenceKey, {
              cleanup: "uncertain",
            });
            break;
          case "conflicting execution":
            tx.insert("sync-check-execution", ["old-execution"], {
              attemptId: attempt.id,
            });
            break;
        }
      }),
    ).toBe("recorded");

    // when: a new supervisor takes over and reads the stopped check
    const takenOver = await withLocalRun(temp.home, owner.runId, ({ sync }) => {
      const witness = sync.stoppedCheck(owner, generation);

      // then: only matching evidence gives the new supervisor custody
      if (evidence === "matching custody") {
        expect(witness).toEqual({ attempt, generation, supervisor });

        // and: the former supervisor cannot dispatch or retire the check
        expect(
          old.authorizeCheckDispatch(attempt, generation, generation),
        ).toBe("conflict");
        expect(
          old.retireStoppedCheck(witness!, operator, generation, target),
        ).toBe("conflict");

        // when: the preview binding changes after capture
        expect(
          seed.write((tx) =>
            tx.put("sync-binding", key, {
              ...binding,
              previewId: "moved-after-capture",
            }),
          ),
        ).toBe("recorded");

        // then: the new supervisor cannot retire against the stale binding
        expect(
          sync.retireStoppedCheck(witness!, operator, generation, target),
        ).toBe("conflict");
      } else {
        // then: inconsistent evidence cannot grant custody or support retirement
        expect(witness).toBeNull();
        expect(
          seed.read((tx) => tx.get("sync-check-stopped-custody", [attempt.id])),
        ).toBeNull();
        expect(
          sync.retireStoppedCheck(
            { attempt, generation, supervisor },
            operator,
            generation,
            target,
          ),
        ).toBe("conflict");
      }

      // and: each refusal preserves the executing hold for reconciliation
      expect(seed.read((tx) => syncCheckNeedsReconciliation(tx, owner))).toBe(
        true,
      );
      expect(seed.read((tx) => holds(tx, owner).checker)).toEqual({
        attemptId: attempt.id,
        generation,
        state: "executing",
      });

      if (evidence === "matching custody") {
        // when: only the captured binding is restored
        expect(seed.write((tx) => tx.put("sync-binding", key, binding))).toBe(
          "recorded",
        );

        // then: the current supervisor can retire the same attempt with the same witness
        expect(
          sync.retireStoppedCheck(witness!, operator, generation, target),
        ).toBe("recorded");
        expect(seed.read((tx) => holds(tx, owner).checker)).toBeNull();
      }
    });
    expect(takenOver.kind).toBe("completed");
  },
);

const preDispatchFailure = (
  reason: Extract<OfflineCheckResult, { kind: "blocked" }>["reason"],
) =>
  ({
    kind: "blocked",
    reason,
    cleanup: "not-needed",
    containers: [],
    names: [],
  }) satisfies OfflineCheckResult;

it.each([
  {
    name: "cancelled",
    diagnostic: preDispatchFailure("cancelled"),
    recover: true,
  },
  {
    name: "timed out",
    diagnostic: preDispatchFailure("timeout"),
    recover: true,
  },
  {
    name: "image unavailable",
    diagnostic: preDispatchFailure("image-unavailable"),
    recover: true,
  },
  {
    name: "already authorized",
    diagnostic: preDispatchFailure("cancelled"),
    authorized: true,
  },
  {
    name: "approval unverified",
    diagnostic: preDispatchFailure("invalid-approval"),
  },
  {
    name: "candidate unverified",
    diagnostic: preDispatchFailure("invalid-candidate"),
  },
  {
    name: "start unverified",
    diagnostic: preDispatchFailure("unverified-start"),
  },
  {
    name: "nonempty checker name",
    diagnostic: { ...preDispatchFailure("cancelled"), names: ["checker"] },
  },
  {
    name: "nonempty container ID",
    diagnostic: { ...preDispatchFailure("timeout"), containers: ["checker"] },
  },
  {
    name: "cleanup uncertain",
    diagnostic: { ...preDispatchFailure("cancelled"), cleanup: "uncertain" },
  },
  {
    name: "incomplete diagnostic",
    diagnostic: { kind: "blocked", reason: "cancelled", cleanup: "not-needed" },
  },
  {
    name: "observed result",
    diagnostic: { ...preDispatchFailure("cancelled"), kind: "observed" },
  },
])(
  "recovers only a proven non-dispatch diagnostic ($name)",
  async ({ diagnostic, recover, authorized }) => {
    // given: a stopped approved check with a recorded diagnostic and dispatch state
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    using seed = openStorage(temp.home);
    const {
      owner,
      attempt,
      evidenceKey,
      stageKey,
      gate,
      sync: old,
      generation,
      supervisor,
      operator,
    } = startApprovedSyncCheck(store, seed);
    const { binding } = attempt.subject;
    const observed = { ...binding, mainTip: "9".repeat(40) };
    const target = {
      observed,
      advancement: {
        from: binding.mainTip,
        to: observed.mainTip,
        ancestry: "forward" as const,
      },
    };
    if (authorized)
      expect(old.authorizeCheckDispatch(attempt, generation, generation)).toBe(
        "recorded",
      );
    expect(
      seed.write((tx) => {
        tx.insert("managed-supervisor", [owner.runId], true);
        tx.insert("checker-diagnostics", evidenceKey, diagnostic);
      }),
    ).toBe("recorded");

    // when: the new supervisor inspects the stopped check
    const takenOver = await withLocalRun(temp.home, owner.runId, ({ sync }) => {
      const witness = sync.stoppedCheck(owner, generation);

      // then: only proof of non-dispatch permits recovery
      if (!recover) {
        expect(witness).toBeNull();
        expect(seed.read((tx) => holds(tx, owner).checker?.attemptId)).toBe(
          attempt.id,
        );
        return;
      }
      expect(witness).toEqual({ attempt, generation, supervisor, diagnostic });

      // when: another admissible diagnostic replaces the captured one
      const replacement = preDispatchFailure(
        diagnostic.reason === "cancelled" ? "image-unavailable" : "cancelled",
      );
      expect(
        seed.write((tx) =>
          tx.put("checker-diagnostics", evidenceKey, replacement),
        ),
      ).toBe("recorded");

      // then: the replacement cannot reuse the original witness
      expect(
        sync.retireStoppedCheck(witness!, operator, generation, target),
      ).toBe("conflict");

      // when: the exact captured diagnostic is restored
      expect(
        seed.write((tx) =>
          tx.put("checker-diagnostics", evidenceKey, diagnostic),
        ),
      ).toBe("recorded");

      // then: retirement succeeds once and releases the hold without a check result
      expect(
        sync.retireStoppedCheck(witness!, operator, generation, target),
      ).toBe("recorded");
      expect(
        sync.retireStoppedCheck(witness!, operator, generation, target),
      ).toBe("conflict");
      seed.inspect((tx) => {
        expect(tx.get("checker-diagnostics", evidenceKey)).toEqual(diagnostic);
        expect(tx.get("stage-gate", stageKey)).toEqual({
          ...gate,
          pending: [],
        });
        expect(tx.get("sync-check-dispatch", [attempt.id])).toMatchObject({
          state: "retired",
          generation,
        });
        expect(holds(tx, owner).checker).toBeNull();
        expect(tx.get("sync-check", [attempt.id])).toBeNull();
      });
    });
    expect(takenOver.kind).toBe("completed");
  },
);
