import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, expect, it } from "vitest";
import type { SyncHeadReceipt } from "../../../src/domain/conflicts/sync.js";
import type { EffectSlot } from "../../../src/domain/coordination/effects.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";
import { refundCheckProtocol } from "../../fixtures/target-sync/refund-check-protocol.js";

beforeAll(buildCli, 25_000);

it.each([
  "reserved",
  "executing",
  "cas",
  "cas-second-advance",
  "writer-checkpoint",
  "checkpoint-fork-from-pin",
  "checkpoint-fork-from-rejected-tip",
  "checkpoint-descendant",
])(
  "classifies sync commit absence and restart after main changes at %s",
  (stage) => {
    // given: an approved task with a recorded card commit and main ahead of it
    using checker = refundCheckProtocol();
    const workspace = refundWorkspace({ ...checker, scenario: "sync-clean" });
    try {
      const ref = approve(workspace, "task", workspace.draft);
      const scope = ["task", ref];
      const task = "codex/cli-fixture";
      const step = (operation: string, ...flags: string[]) => [
        operation,
        "task",
        "--ref",
        ref,
        "--authorize",
        ...flags,
      ];
      const run = (operation: string, ...flags: string[]) => {
        const result = workspace.invoke(step(operation, ...flags));
        expect(result.code, result.stderr).toBe(0);
        return result.data;
      };
      for (const action of ["assign", "check", "review"]) run(action, "--live");
      run("record");
      const taskHead = workspace.git("rev-parse", task);
      writeFileSync(join(workspace.repository, "first-main.txt"), "On main\n");
      workspace.git("add", "first-main.txt");
      workspace.git("commit", "-m", "Advance local main");
      const before = workspace.git("rev-parse", "main");
      const after = workspace.git(
        "commit-tree",
        workspace.git("rev-parse", "main^{tree}"),
        "-p",
        before,
        "-m",
        "Advance local main at the sync commit boundary",
      );
      const changesAfterCheckpoint = stage.startsWith("checkpoint-");
      const fork = stage.startsWith("checkpoint-fork-");
      const afterRejection =
        stage === "cas-second-advance" || changesAfterCheckpoint
          ? workspace.git(
              "commit-tree",
              workspace.git("rev-parse", `${after}^{tree}`),
              "-p",
              after,
              "-m",
              "Advance local main after the rejected ref comparison",
            )
          : null;
      const currentMain = afterRejection ?? after;
      const checkpoint =
        stage === "writer-checkpoint" || changesAfterCheckpoint;
      const marker = join(workspace.root, "advanced.json");
      const fixture = {
        repository: workspace.repository,
        store: workspace.store,
        marker,
        stage: checkpoint || afterRejection ? "cas" : stage,
        scope,
        before,
        after,
        afterRejection,
      };
      const moduleUrl = (file: string) =>
        pathToFileURL(join(process.cwd(), "dist/infrastructure", file)).href;
      appendFileSync(
        join(workspace.root, "setup.mjs"),
        `
import { advanceDuringSyncCommit } from ${JSON.stringify(new URL("../../fixtures/delivery/sync-commit-drift.mjs", import.meta.url).href)};
import { LocalTargetSync } from ${JSON.stringify(moduleUrl("target-sync/git.js"))};
import { GitSession } from ${JSON.stringify(moduleUrl("git/repository.js"))};
import { openStorage } from ${JSON.stringify(moduleUrl("sqlite/storage.js"))};
advanceDuringSyncCommit({fixture:${JSON.stringify(fixture)},LocalTargetSync,GitSession,openStorage});
`,
      );

      // when: only main moves at the selected boundary of the checked ref effect
      if (checkpoint) {
        const interrupted = workspace.invoke(
          step("execute", "--resume", "--live"),
          "sync-writer-exited",
        );
        expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      } else {
        const interrupted = run("execute", "--resume", "--live");
        expect(interrupted.delivery).toEqual({
          kind: "wait",
          reason: "sync-target-moved-again",
        });
      }
      const { slot, started, reviewId } = JSON.parse(
        readFileSync(marker, "utf8"),
      ) as {
        slot: EffectSlot;
        started: number | null;
        reviewId: string;
      };
      const { id, target } = slot.reservation;
      if (target.kind !== "sync") throw Error("Missing sync reservation");

      // then: the changed main produces no task update or success receipt
      expect(started === null).toBe(stage === "reserved");
      expect(target.update.parents).toEqual([taskHead, before]);
      expect(workspace.git("rev-parse", task)).toBe(taskHead);
      expect(workspace.git("rev-parse", "main")).toBe(currentMain);
      const readEvidence = () => {
        using db = openStorage(workspace.store, "read-only");
        return db.read((tx) => ({
          effect: tx.get<EffectSlot>("effect", [id]),
          observation: tx.get("effect-current-observation", [id]),
          receipt: tx.get("sync-head-by-effect", [id]),
          current: tx.get<SyncHeadReceipt>("sync-head-current", scope),
          writerExited: tx.get("sync-ref-writer-exited", [id]),
          review: tx.get("sync-review", [reviewId]),
          checks: target.stageReview.checks.map(({ attemptId }) =>
            tx.get("sync-check", [attemptId]),
          ),
          hold: tx.get<{ ref: unknown }>("holds", scope)?.ref,
        }));
      };
      const retired = readEvidence();
      const stopEvidence = {
        effect: {
          reservation: slot.reservation,
          state: checkpoint ? "executing" : "verified-absent",
        },
        observation: checkpoint
          ? null
          : { reservationId: id, target, status: "absent" },
        hold: { id, state: checkpoint ? "executing" : "verified-absent" },
        writerExited:
          stage === "reserved"
            ? null
            : {
                kind: "stopped-absent",
                reservation: slot.reservation,
                startedVersion: started,
                advance: {
                  rejectedMain: stage === "executing" ? null : after,
                  observedMain: currentMain,
                },
              },
        receipt: null,
        current: null,
      };
      expect(retired).toMatchObject(stopEvidence);

      expect(retired.review).not.toBeNull();
      expect(retired.checks.length).toBeGreaterThan(0);
      expect(retired.checks).not.toContain(null);

      // when: main changes after the writer checkpoint and the owner explicitly resumes
      const resumeMain = changesAfterCheckpoint
        ? workspace.git(
            "commit-tree",
            workspace.git("rev-parse", `${currentMain}^{tree}`),
            "-p",
            stage === "checkpoint-fork-from-pin"
              ? before
              : stage === "checkpoint-fork-from-rejected-tip"
                ? after
                : currentMain,
            "-m",
            "Change local main after the stopped writer checkpoint",
          )
        : currentMain;
      if (changesAfterCheckpoint)
        workspace.git("update-ref", "refs/heads/main", resumeMain, currentMain);
      const turnsBeforeResume = workspace.turns();
      const next = run("execute", "--resume", "--live");

      const ready = workspace.cli(["status", "task"]).data;
      const resumed = readEvidence();
      // then: a fork excludes the retained tip and keeps the effect on hold
      if (fork) {
        expect(next.delivery.kind).toBe("wait");
        expect(ready.phase).not.toBe("ready");
        expect(resumed.effect).toMatchObject({
          reservation: slot.reservation,
          state: "uncertain",
        });
        expect(resumed.observation).toMatchObject({
          reservationId: id,
          target,
          status: "unknown",
        });
        expect(resumed.hold).toMatchObject({ id, state: "uncertain" });
        expect(resumed.receipt).toBeNull();
        expect(resumed.current).toBeNull();
        expect(resumed.writerExited).toEqual(retired.writerExited);
        expect(resumed.review).toEqual(retired.review);
        expect(resumed.checks).toEqual(retired.checks);
        expect(workspace.turns()).toEqual(turnsBeforeResume);
        expect(workspace.git("rev-parse", "main")).toBe(resumeMain);
        expect(workspace.git("rev-parse", task)).toBe(taskHead);
        return;
      }
      // and: a continuous advance gets fresh evidence without consuming the stale receipts
      expect(ready.phase).toBe("ready");
      expect(resumed.effect).toMatchObject({
        reservation: slot.reservation,
        state: "verified-absent",
      });
      expect(resumed.observation).toMatchObject({
        reservationId: id,
        target,
        status: "absent",
      });
      if (!checkpoint) expect(resumed.observation).toEqual(retired.observation);
      expect(resumed.receipt).toBeNull();
      expect(resumed.writerExited).toEqual(retired.writerExited);
      expect(resumed.review).toEqual(retired.review);
      expect(resumed.checks).toEqual(retired.checks);
      expect(resumed.current?.checkReceiptIds).not.toContain(
        target.stageReview.checks[0]?.receiptId,
      );
      expect(resumed.current).toMatchObject({
        parents: [taskHead, resumeMain],
      });
      expect(resumed.current?.reservationId).not.toBe(id);
      expect(resumed.current?.reviewId).not.toBe(reviewId);
      expect(workspace.git("rev-parse", "main")).toBe(resumeMain);
      expect(workspace.git("rev-parse", task)).toBe(resumed.current?.head);
    } finally {
      workspace.dispose();
    }
  },
  110_000,
);
