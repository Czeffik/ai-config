import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withLocalRun } from "../../../src/infrastructure/processes/local-supervisor.js";
import type { Worktree } from "../../../src/domain/coordination/identity.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approve } from "../../fixtures/delivery/approved.js";
import {
  command,
  compete,
  hasRecoveryImage,
  recoveryWorkspace,
} from "../../fixtures/recovery/workspace.js";

const cases = ["eligible", "unknown", "permission", "locked"] as const;

it.skipIf(!hasRecoveryImage).each(cases)(
  "preserves independent subscriber evidence and handles a %s worker on cleanup",
  async (condition) => {
    // given: approved ordinary delivery with the worktree consumer scaled down
    const fixture = recoveryWorkspace("manual");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const resize = (enabled: boolean) =>
        withLocalRun(fixture.store, "task", (ports) =>
          ports.outbox.setEnabled("worktree", enabled),
        );
      expect(await resize(false)).toEqual({
        kind: "completed",
        value: "recorded",
      });
      for (const suffix of ["log", "metric", "span"])
        mkdirSync(join(fixture.store, `foreground-task.${suffix}.jsonl`));

      // when: the other consumers finish with all diagnostic sinks unavailable
      const start = command("execute", "task", ref, "--live");
      const stopped = fixture.invoke(start, "ready-checkpoint");
      expect(fixture.interruption()).toMatchObject({
        bucket: "verification-position",
      });
      expect(stopped.code, stopped.stderr).toBe(0);
      expect(stopped.data).toMatchObject({
        phase: "ready",
        sessionsStarted: 3,
        spentUsd: "1.125",
      });
      const deliveries = stopped.data.deliveries;
      expect(deliveries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            consumer: "worktree",
            enabled: false,
            status: "pending",
          }),
          expect.objectContaining({
            consumer: "candidate",
            status: "acknowledged",
          }),
          expect.objectContaining({
            consumer: "review",
            status: "acknowledged",
          }),
          expect.objectContaining({
            consumer: "usage",
            status: "acknowledged",
          }),
        ]),
      );
      const worker = (() => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) =>
          tx
            .all<Worktree>("worktree")
            .find(
              ({ ref, access, path }) =>
                ref !== "refs/heads/codex/cli-fixture" &&
                access === "write" &&
                existsSync(join(path, ".git")),
            ),
        )!;
      })();
      expect(existsSync(worker.path)).toBe(true);
      const report = fixture.cli(["report", "task"]);
      expect(report.code, report.stderr).toBe(0);
      expect(report.data.executionSpendUsd).toBe("1.125");
      const refund = join(worker.path, "refund.cjs");
      const before = readFileSync(refund, "utf8");
      const manualNote = join(worker.path, "unidentified.txt");
      if (condition === "unknown")
        writeFileSync(manualNote, "External work of unknown origin.\n");
      if (condition === "permission") chmodSync(refund, 0o000);
      const indexLock = join(
        fixture.git("-C", worker.path, "rev-parse", "--absolute-git-dir"),
        "index.lock",
      );
      if (condition === "locked") {
        fixture.git(
          "worktree",
          "lock",
          "--reason",
          "Fixture lock",
          worker.path,
        );
        writeFileSync(indexLock, "Unsettled private index write.\n", {
          flag: "wx",
        });
      }

      // when: worktree processing resumes with the previous review and candidate evidence
      expect(await resize(true)).toEqual({
        kind: "completed",
        value: "recorded",
      });
      const resume = [...start, "--resume"];
      for (let reopen = 0; reopen < 2; reopen += 1)
        await compete(fixture, resume);

      // then: only verified eligible work is removable
      const current = fixture.cli(["status", "task"]).data;
      expect(current).toMatchObject({
        phase: "ready",
        head: stopped.data.head,
        readyReceipt: stopped.data.readyReceipt,
        sessionsStarted: 3,
        spentUsd: "1.125",
      });
      expect(current.deliveries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            consumer: "worktree",
            enabled: true,
            status: "acknowledged",
          }),
        ]),
      );
      if (condition === "eligible") {
        expect(existsSync(worker.path)).toBe(false);
        expect(fixture.git("show-ref")).not.toContain(worker.ref);
      } else {
        expect(existsSync(worker.path)).toBe(true);
        expect(fixture.git("show-ref")).toContain(worker.ref);
        if (condition === "permission") {
          expect(statSync(refund).mode & 0o777).toBe(0);
          chmodSync(refund, 0o644);
        }
        expect(readFileSync(refund, "utf8")).toBe(before);
        if (condition === "unknown")
          expect(readFileSync(manualNote, "utf8")).toBe(
            "External work of unknown origin.\n",
          );
        if (condition === "locked") {
          expect(fixture.git("worktree", "list", "--porcelain")).toContain(
            "locked Fixture lock",
          );
          expect(readFileSync(indexLock, "utf8")).toBe(
            "Unsettled private index write.\n",
          );
        }
      }
      const updatedReport = fixture.cli(["report", "task"]);
      expect(updatedReport.code, updatedReport.stderr).toBe(0);
      expect(updatedReport.data.detail).toEqual(report.data.detail);
      expect(updatedReport.data.executionSpendUsd).toBe("1.125");
      expect(fixture.cli(["evidence", "task", current.readyReceipt]).code).toBe(
        0,
      );
      expect(fixture.turns()).toHaveLength(3);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);
