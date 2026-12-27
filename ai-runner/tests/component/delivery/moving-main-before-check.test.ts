import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import type {
  StageCheckGate,
  SyncCheckAttempt,
  SyncCheckRecord,
} from "../../../src/domain/conflicts/checks.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";
import { refundCheckProtocol } from "../../fixtures/target-sync/refund-check-protocol.js";

beforeAll(buildCli, 25_000);

it("recomputes target sync after main moves before checker dispatch while retaining stale task custody", () => {
  // Given a completed card and an approved clean target sync.
  using protocol = refundCheckProtocol();
  const fixture = refundWorkspace({
    ...protocol,
    scenario: "sync-clean",
    preload: new URL(
      "../../fixtures/target-sync/move-main-before-check.mjs",
      import.meta.url,
    ),
  });
  try {
    const ref = approve(fixture, "task", fixture.draft);
    const scope = ["task", ref];
    const taskBranch = "codex/cli-fixture";
    const step = (operation: string, ...flags: string[]) =>
      fixture.invoke([
        operation,
        "task",
        "--ref",
        ref,
        "--authorize",
        ...flags,
      ]);
    const run = (operation: string, ...flags: string[]) => {
      const result = step(operation, ...flags);
      expect(result.code, result.stderr).toBe(0);
      return result.data;
    };
    const dockerCalls = protocol.calls;
    for (const action of ["assign", "check", "review"]) run(action, "--live");
    run("record");
    const cardHead = fixture.git("rev-parse", taskBranch);
    fixture.git("commit", "--allow-empty", "-m", "Advance main before preview");
    const retired = new Set<string>();
    for (const timing of [
      "again-during-retirement",
      "before-reservation",
      "after-reservation",
      "after-start",
      "second-authority-read",
      "before-dispatch",
    ]) {
      const firstMain = fixture.git("rev-parse", "main");
      const callsBefore = dockerCalls().length;

      // When main advances again while the stale checker is being admitted.
      writeFileSync(join(fixture.root, "move-main-before-check"), timing);
      const stopped = step("execute", "--resume", "--live");

      // Then no checker container was opened and no old check can authorize review.
      const laterMain = fixture.git("rev-parse", "main");
      expect(laterMain).not.toBe(firstMain);
      if (timing === "again-during-retirement")
        expect(fixture.git("rev-parse", `${laterMain}~2`)).toBe(firstMain);
      expect(fixture.git("rev-parse", taskBranch)).toBe(cardHead);
      expect(
        dockerCalls()
          .slice(callsBefore)
          .map((args) => args.slice(0, 2)),
      ).toEqual(
        Array.from({ length: timing === "before-dispatch" ? 2 : 1 }, () => [
          "image",
          "inspect",
        ]),
      );
      expect(fixture.turns()).toHaveLength(2);
      {
        using db = openStorage(fixture.store, "read-only");
        db.read((tx) => {
          expect(tx.all("sync-check")).toEqual([]);
          const gate = tx.get<StageCheckGate>("stage-gate", [
            fixture.repository,
            ...scope,
            "pre-sync",
          ]);
          expect(gate?.current ?? []).toEqual([]);
          expect(gate?.failures ?? []).toEqual([]);
          const attempts = tx
            .all<SyncCheckAttempt>("sync-check-attempt")
            .filter(({ id }) => !retired.has(id));
          expect(attempts).toHaveLength(
            timing === "before-reservation" ? 0 : 1,
          );
          if (attempts[0]) {
            const attemptId = attempts[0].id;
            const generation = tx.get<number>("sync-check-start", [attemptId]);
            if (timing === "after-reservation") expect(generation).toBeNull();
            else expect(generation).toEqual(expect.any(Number));
            expect(tx.get("sync-check-dispatch", [attemptId])).toMatchObject({
              state: "retired",
              generation,
              observed: { taskHead: cardHead, mainTip: laterMain },
              advancement: {
                from: firstMain,
                to: laterMain,
                ancestry: "forward",
              },
            });
            expect(
              tx.get("checker-measurement", [...scope, attemptId]),
            ).toBeNull();
            retired.add(attemptId);
          }
          expect(gate?.pending ?? []).toEqual([]);
          expect(tx.get("holds", scope)).toMatchObject({ checker: null });
        });
      }
      expect(stopped.code, stopped.stderr).toBe(0);
      expect(stopped.data?.delivery).toEqual({
        kind: "wait",
        reason: "sync-target-moved-again",
      });
      expect(stopped.data?.readyReceipt).toBeNull();
    }

    // when: the owner resumes with both refs stable
    const laterMain = fixture.git("rev-parse", "main");
    const resumed = step("execute", "--resume", "--live");

    // Then the new target gets independent pre-sync and post-sync checks and reviews.
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(resumed.data).toMatchObject({
      phase: "ready",
      readyReceipt: expect.any(String),
    });
    expect(fixture.git("show", "-s", "--format=%P", taskBranch)).toBe(
      `${cardHead} ${laterMain}`,
    );
    expect(fixture.git("rev-parse", "main")).toBe(laterMain);
    expect(fixture.turns().map(({ role }: { role: string }) => role)).toEqual([
      "implementer",
      "reviewer",
      "reviewer",
      "reviewer",
    ]);
    {
      using db = openStorage(fixture.store, "read-only");
      db.read((tx) => {
        const checks = tx.all<SyncCheckRecord>("sync-check");
        expect(
          checks.map(({ attempt }) => attempt.subject.phase).sort(),
        ).toEqual(["post-sync", "pre-sync"]);
        for (const { attempt, execution } of checks) {
          expect(retired.has(attempt.id)).toBe(false);
          expect(attempt.subject.binding.mainTip).toBe(laterMain);
          expect(
            tx.get("checker-measurement", [...scope, attempt.id]),
          ).toMatchObject({
            receiptId: execution.receipt.id,
            durationMs: expect.any(Number),
          });
        }
      });
    }

    // when: main moves during checker start and the task moves during retirement
    const verifiedTask = fixture.git("rev-parse", taskBranch);
    fixture.git("commit", "--allow-empty", "-m", "Advance main after handoff");
    const callsBefore = dockerCalls().length;
    writeFileSync(
      join(fixture.root, "move-main-before-check"),
      "task-during-retirement",
    );
    const denied = step("execute", "--resume", "--live");

    // then: changed task custody prevents both dispatch and retirement
    expect(denied.code, denied.stderr).toBe(1);
    expect(fixture.git("rev-parse", `${taskBranch}^`)).toBe(verifiedTask);
    expect(fixture.git("rev-parse", `${taskBranch}^{tree}`)).toBe(
      fixture.git("rev-parse", `${verifiedTask}^{tree}`),
    );
    expect(
      dockerCalls()
        .slice(callsBefore)
        .map((args) => args.slice(0, 2)),
    ).toEqual([["image", "inspect"]]);
    using db = openStorage(fixture.store, "read-only");
    db.read((tx) => {
      const gate = tx.get<StageCheckGate>("stage-gate", [
        fixture.repository,
        ...scope,
        "pre-sync",
      ]);
      const [attempt] = gate!.pending;
      expect(attempt).toBeDefined();
      expect(tx.get("holds", scope)).toMatchObject({
        checker: { attemptId: attempt!.id, state: "executing" },
      });
      expect(tx.get("sync-check-dispatch", [attempt!.id])).toMatchObject({
        state: "pending",
      });
    });
    expect(step("execute", "--resume", "--live").code).toBe(1);
    expect(fixture.turns()).toHaveLength(4);
  } finally {
    fixture.dispose();
  }
}, 240_000);

it.each([
  "reservation",
  "start",
  "post-sync-start",
  "image-inspect-cancelled",
  "authorization",
  "legacy",
  "task-move",
])(
  "resumes a stale sync check only with exact non-dispatch evidence after %s",
  (interruption) => {
    // given: an approved task with a completed card and a new main tip
    using protocol = refundCheckProtocol();
    const fixture = refundWorkspace({
      ...protocol,
      scenario: "sync-clean",
      preload: new URL(
        "../../fixtures/target-sync/move-main-before-check.mjs",
        import.meta.url,
      ),
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const scope = ["task", ref];
      const task = "codex/cli-fixture";
      const invoke = (operation: string, ...flags: string[]) =>
        fixture.invoke([operation, "task", "--ref", ref, ...flags]);
      const run = (operation: string, ...flags: string[]) => {
        const result = invoke(operation, "--authorize", ...flags);
        expect(result.code, result.stderr).toBe(0);
        return result.data;
      };
      for (const action of ["assign", "check", "review"]) run(action, "--live");
      run("record");
      const cardHead = fixture.git("rev-parse", task);
      fixture.git("commit", "--allow-empty", "-m", "Advance main before sync");
      const pinnedMain = fixture.git("rev-parse", "main");

      // when: the foreground stops during admission of the selected sync check
      const postSync = interruption === "post-sync-start";
      const cancelled = interruption === "image-inspect-cancelled";
      const purpose = postSync ? "post-sync" : "pre-sync";
      const crashAt =
        cancelled || interruption === "legacy" || interruption === "task-move"
          ? "start"
          : interruption;
      writeFileSync(
        join(fixture.root, "move-main-before-check"),
        cancelled
          ? "cancel-during-image-inspect"
          : postSync
            ? "crash-post-sync-after-start"
            : `crash-after-${crashAt}`,
      );
      const callsBefore = protocol.calls().length;
      const interrupted = invoke(
        "execute",
        "--authorize",
        "--resume",
        "--live",
      );

      // then: the ledger retains the exact attempt and evidence at interruption
      expect(interrupted.signal, interrupted.stderr).toBe(
        cancelled ? null : "SIGKILL",
      );
      if (cancelled) expect(interrupted.code, interrupted.stderr).toBe(1);
      const readAttempt = () => {
        using db = openStorage(fixture.store, "read-only");
        return db.inspect((tx) => {
          const key = [fixture.repository, ...scope, purpose];
          const gate = tx.get<StageCheckGate>("stage-gate", key)!;
          const [attempt] = gate.pending;
          const id = attempt!.id;
          return {
            attempt: tx.get<SyncCheckAttempt>("sync-check-attempt", [id])!,
            dispatch: tx.get<{ supervisor: unknown }>("sync-check-dispatch", [
              id,
            ]),
            diagnostic: tx.get("checker-diagnostics", [...scope, id]),
            runEpoch: tx.get("supervisor", ["task"]),
            generation: tx.get<number>("sync-check-start", [id]),
            holds: tx.get("holds", scope),
            checks: tx.all<SyncCheckRecord>("sync-check"),
            gate,
          };
        });
      };
      const previous = readAttempt();
      const { id } = previous.attempt;
      const preDriftTask = fixture.git("rev-parse", task);
      if (postSync)
        expect(fixture.git("show", "-s", "--format=%P", task)).toBe(
          `${cardHead} ${pinnedMain}`,
        );
      else expect(preDriftTask).toBe(cardHead);
      expect(previous.attempt.subject.binding.mainTip).toBe(pinnedMain);
      expect(previous.generation === null).toBe(crashAt === "reservation");
      const previousEpoch = previous.dispatch?.supervisor;
      if (cancelled) {
        expect(previous.runEpoch).toBeNull();
        expect(previousEpoch).toMatchObject({
          runId: "task",
          token: expect.any(String),
        });
        expect(previous.diagnostic).toEqual({
          kind: "blocked",
          reason: "cancelled",
          cleanup: "not-needed",
          names: [],
          containers: [],
        });
      } else {
        expect(previousEpoch).toEqual(previous.runEpoch);
        expect(previous.diagnostic).toBeNull();
      }
      expect(previous.dispatch).toEqual({
        supervisor: previousEpoch,
        state: crashAt === "authorization" ? "authorized" : "pending",
      });
      const creates = () =>
        protocol
          .calls()
          .slice(callsBefore)
          .filter(
            ([resource, operation]) =>
              resource === "container" && operation === "create",
          ).length;
      expect(creates()).toBe(postSync ? 2 : 0);

      if (interruption === "start") {
        // when: the owner resumes before either ref moves
        const held = run("execute", "--resume", "--live");

        // then: reconciliation preserves the stopped attempt without dispatch
        expect(held.delivery).toEqual({
          kind: "wait",
          reason: "reconciliation-required",
        });
        expect(held.readyReceipt).toBeNull();
        expect(readAttempt()).toMatchObject({
          attempt: previous.attempt,
          dispatch: previous.dispatch,
          generation: previous.generation,
          holds: previous.holds,
          gate: previous.gate,
        });
        expect(creates()).toBe(0);
      }

      // given: main advances while stopped, possibly with missing dispatch or a moved task
      fixture.git(
        "commit",
        "--allow-empty",
        "-m",
        "Advance main while stopped",
      );
      const latestMain = fixture.git("rev-parse", "main");
      if (interruption === "legacy") {
        using db = openStorage(fixture.store);
        expect(db.write((tx) => tx.delete("sync-check-dispatch", [id]))).toBe(
          "recorded",
        );
      }
      if (interruption === "task-move") {
        const tree = fixture.git("rev-parse", `${cardHead}^{tree}`);
        const moved = fixture.git(
          "commit-tree",
          tree,
          "-p",
          cardHead,
          "-m",
          "Move task while stopped",
        );
        fixture.git("update-ref", `refs/heads/${task}`, moved, cardHead);
      }
      const taskBeforeResume = fixture.git("rev-parse", task);

      // when: the owner attempts to resume without authorization
      const denied = invoke("execute", "--resume", "--live");

      // then: the CLI refuses authorization before launching another session
      expect(denied.code, denied.stderr).toBe(1);
      expect(denied.stderr).toContain("ai-runner [unauthorized]");
      expect(denied.data).toBeUndefined();
      expect(fixture.turns()).toHaveLength(postSync ? 3 : 2);

      // when: the owner explicitly authorizes recovery
      const resumed = invoke("execute", "--authorize", "--resume", "--live");
      const safe =
        interruption === "reservation" ||
        interruption === "start" ||
        postSync ||
        cancelled;
      using db = openStorage(fixture.store, "read-only");
      const state = db.inspect((tx) => ({
        attempt: tx.get("sync-check-attempt", [id]),
        generation: tx.get("sync-check-start", [id]),
        dispatch: tx.get("sync-check-dispatch", [id]),
        checks: tx.all<SyncCheckRecord>("sync-check"),
        gate: tx.get("stage-gate", [fixture.repository, ...scope, purpose]),
        holds: tx.get("holds", scope),
        measurement: tx.get("checker-measurement", [...scope, id]),
        diagnostic: tx.get("checker-diagnostics", [...scope, id]),
      }));

      // then: the original evidence and the new main tip remain intact
      expect(state.attempt).toEqual(previous.attempt);
      expect(state.generation).toBe(previous.generation);
      expect(state.measurement).toBeNull();
      expect(state.diagnostic).toEqual(previous.diagnostic);
      expect(fixture.git("rev-parse", "main")).toBe(latestMain);
      if (!safe) {
        // and: task drift fails the Git check, while uncertain dispatch requires reconciliation
        if (interruption === "task-move") {
          expect(resumed.code, resumed.stderr).toBe(1);
          expect(resumed.stderr).toContain("ai-runner [git-state]");
          expect(resumed.data).toBeUndefined();
        } else {
          expect(resumed.code, resumed.stderr).toBe(0);
          expect(resumed.data.delivery).toEqual({
            kind: "wait",
            reason: "reconciliation-required",
          });
          expect(resumed.data.readyReceipt).toBeNull();
        }
        expect(fixture.git("rev-parse", task)).toBe(taskBeforeResume);
        expect(state.dispatch).toEqual(
          interruption === "legacy" ? null : previous.dispatch,
        );
        expect(state.gate).toEqual(previous.gate);
        expect(state.holds).toEqual(previous.holds);
        expect(state.checks).toEqual([]);
        expect(fixture.turns()).toHaveLength(2);
        expect(creates()).toBe(0);
        return;
      }

      // and: proven non-dispatch allows retirement and fresh checks on the new target
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(resumed.data).toMatchObject({
        phase: "ready",
        readyReceipt: expect.any(String),
      });
      expect(fixture.git("show", "-s", "--format=%P", task)).toBe(
        `${preDriftTask} ${latestMain}`,
      );
      expect(state.dispatch).toMatchObject({
        supervisor: previousEpoch,
        retiredBy: { runId: "task", token: expect.any(String) },
        state: "retired",
        generation: previous.generation,
        observed: { taskHead: preDriftTask, mainTip: latestMain },
        advancement: { from: pinnedMain, to: latestMain, ancestry: "forward" },
      });
      const fresh = state.checks.filter(({ attempt }) =>
        previous.checks.every((record) => record.attempt.id !== attempt.id),
      );
      expect(state.checks).toEqual(
        expect.arrayContaining([...previous.checks]),
      );
      expect(fresh.map(({ attempt }) => attempt.subject.phase).sort()).toEqual([
        "post-sync",
        "pre-sync",
      ]);
      for (const { attempt } of fresh) {
        expect(attempt.id).not.toBe(id);
        expect(attempt.subject.binding.mainTip).toBe(latestMain);
      }
      expect(creates()).toBe(postSync ? 6 : 4);
      expect(fixture.turns().map(({ role }: { role: string }) => role)).toEqual(
        [
          "implementer",
          ...Array.from({ length: postSync ? 4 : 3 }, () => "reviewer"),
        ],
      );
    } finally {
      fixture.dispose();
    }
  },
  90_000,
);
