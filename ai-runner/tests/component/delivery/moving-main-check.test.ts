import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import type { StageCheckGate } from "../../../src/domain/conflicts/checks.js";
import type {
  SyncCheckRecord,
  SyncHeadReceipt,
  SyncReviewRecord,
} from "../../../src/domain/conflicts/sync.js";
import type { OfflineCheckResult } from "../../../src/infrastructure/checks/index.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { movingMainWorkspace } from "../../fixtures/delivery/moving-main.js";
import { buildCli } from "../../fixtures/cli/workspace.js";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;
const docker =
  process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker";
beforeAll(buildCli, 25_000);

it.skipIf(!image).each([
  { phase: "pre-sync", moved: "main", passed: true },
  { phase: "post-sync", moved: "main", passed: true },
  { phase: "pre-sync", moved: "task", passed: true },
  { phase: "pre-sync", moved: "main", passed: false },
] as const)(
  "handles $moved movement during the $phase check (pass $passed)",
  async ({ phase, moved, passed }) => {
    // Given an approved disposable task and a target that advances during a chosen check.
    const taskBranch = "codex/cli-fixture";
    const fixture = movingMainWorkspace({
      image: image!,
      docker,
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      phase,
      passed,
      taskRef: moved === "task" ? `refs/heads/${taskBranch}` : null,
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const scope = ["task", ref];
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
      for (const action of ["assign", "check", "review"]) run(action, "--live");
      run("record");
      const cardHead = fixture.git("rev-parse", taskBranch);
      writeFileSync(
        join(fixture.repository, "first-main.txt"),
        "First main advance.\n",
      );
      fixture.git("add", "first-main.txt");
      if (!passed) {
        writeFileSync(
          join(fixture.repository, "package.json"),
          JSON.stringify({ scripts: { test: "node -e 'process.exit(1)'" } }),
        );
        fixture.git("add", "package.json");
      }
      fixture.git("commit", "-m", "Advance main before the first sync");
      const firstMain = fixture.git("rev-parse", "main");

      fixture.armMovement();

      // When the authorized execution reaches the armed checker boundary.
      const stopped = step("execute", "--resume", "--live");

      // Then the refs and the observed checker receipt reflect the exact interruption.
      const laterMain = fixture.git("rev-parse", "main");
      const taskAtStop = fixture.git("rev-parse", taskBranch);
      expect(laterMain).not.toBe(firstMain);
      if (moved === "task") expect(taskAtStop).toBe(laterMain);
      else if (phase === "pre-sync") expect(taskAtStop).toBe(cardHead);
      else {
        expect(fixture.git("show", "-s", "--format=%P", taskAtStop)).toBe(
          `${cardHead} ${firstMain}`,
        );
      }

      const historical = (() => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) => {
          const gate = tx.get<StageCheckGate>("stage-gate", [
            fixture.repository,
            ...scope,
            phase,
          ]);
          const record = tx
            .all<SyncCheckRecord>("sync-check")
            .find(({ attempt }) => attempt.subject.phase === phase);
          const attemptId = record?.attempt.id ?? gate?.pending[0]?.id;
          expect(attemptId).toBeDefined();
          const diagnostic = tx.get<OfflineCheckResult>("checker-diagnostics", [
            ...scope,
            attemptId!,
          ]);
          // Assert the failure is after a trustworthy completed checker run.
          expect(diagnostic).toMatchObject({
            kind: "observed",
            cleanup: "confirmed",
            receipt: { passed },
          });
          const holds = tx.get("holds", scope);
          if (moved === "task") {
            expect(holds).toMatchObject({
              checker: { attemptId, state: "executing" },
            });
            expect(gate?.pending.map(({ id }) => id)).toEqual([attemptId]);
            expect(gate?.current).toEqual([]);
            expect(record).toBeUndefined();
            return null;
          }
          expect(holds).toMatchObject({ checker: null });
          expect(gate).toMatchObject({
            subject: { binding: { mainTip: firstMain, taskHead: taskAtStop } },
            pending: [],
            current: [],
            failures: passed ? [] : [expect.objectContaining({ attemptId })],
          });
          expect(record?.execution).toMatchObject({
            subject: { binding: { mainTip: firstMain, taskHead: taskAtStop } },
            receipt: diagnostic?.kind === "observed" ? diagnostic.receipt : {},
          });
          return record!;
        });
      })();
      if (!historical) {
        expect(stopped.code, stopped.stderr).toBe(1);
        // When the owner resumes after the task head moved.
        const denied = step("execute", "--resume", "--live");

        // Then the runner refuses to continue from the unexpected task head.
        expect(denied.code).toBe(1);
        expect(fixture.turns()).toHaveLength(2);
        expect(fixture.git("rev-parse", taskBranch)).toBe(taskAtStop);
        expect(fixture.git("rev-parse", "main")).toBe(laterMain);
        return;
      }
      expect(stopped.code, stopped.stderr).toBe(0);
      expect(stopped.data.delivery).toEqual({
        kind: "wait",
        reason: passed ? "sync-target-moved-again" : "owner-decision",
      });
      expect(stopped.data.readyReceipt ?? null).toBeNull();
      const reviewsBeforeResume = phase === "pre-sync" ? 2 : 3;
      expect(fixture.turns()).toHaveLength(reviewsBeforeResume);
      if (!passed) {
        expect(stopped.data.phase).toBe("paused");
        // When the owner resumes without a decision on the failed check.
        const stillPaused = run("execute", "--resume", "--live");

        // Then the pause persists without new reviews or ref changes.
        expect(stillPaused.delivery).toEqual({
          kind: "wait",
          reason: "owner-decision",
        });
        expect(fixture.turns()).toHaveLength(reviewsBeforeResume);
        expect(fixture.git("rev-parse", taskBranch)).toBe(taskAtStop);
        expect(fixture.git("rev-parse", "main")).toBe(laterMain);
        return;
      }

      // When the owner resumes after the target moved during a passing check.
      const ready = run("execute", "--resume", "--live");

      // Then the runner uses fresh checks and independent reviews for the new target.
      expect(ready).toMatchObject({
        phase: "ready",
        readyReceipt: expect.any(String),
      });
      const head = fixture.git("rev-parse", taskBranch);
      expect(fixture.git("show", "-s", "--format=%P", head)).toBe(
        `${taskAtStop} ${laterMain}`,
      );
      expect(fixture.git("rev-parse", "main")).toBe(laterMain);
      expect(fixture.turns()).toHaveLength(reviewsBeforeResume + 2);

      {
        using db = openStorage(fixture.store, "read-only");
        db.read((tx) => {
          expect(tx.get("sync-check", [historical.attempt.id])).toEqual(
            historical,
          );
          const sync = tx.get<SyncHeadReceipt>("sync-head-current", scope)!;
          expect(sync).toMatchObject({
            head,
            parents: [taskAtStop, laterMain],
          });
          const reviews = tx
            .all<SyncReviewRecord>("sync-review")
            .filter(({ approval }) => approval.binding.mainTip === laterMain);
          expect(
            reviews.map(({ approval }) => approval.purpose).sort(),
          ).toEqual(["post-sync", "pre-sync"]);
          const checkIds = reviews.flatMap(({ approval }) => {
            const expectedTask =
              approval.purpose === "pre-sync" ? taskAtStop : head;
            expect(approval.checkRecords).toHaveLength(1);
            expect(
              approval.checkRecords[0]?.attempt.subject.binding,
            ).toMatchObject({
              taskHead: expectedTask,
              mainTip: laterMain,
            });
            return approval.checkRecords.map(
              ({ execution }) => execution.receipt.id,
            );
          });
          expect(new Set(checkIds).size).toBe(2);
          expect(checkIds).not.toContain(historical.execution.receipt.id);
          expect(sync.checkReceiptIds).not.toContain(
            historical.execution.receipt.id,
          );
        });
      }
      // When the owner accepts the new ready receipt.
      run("accept", "--receipt", ready.readyReceipt);

      // Then the task is accepted.
      expect(fixture.cli(["status", "task"]).data.phase).toBe("accepted");
    } finally {
      await fixture.dispose();
    }
  },
  120_000,
);
