import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import type {
  SyncHeadReceipt,
  SyncedVerificationRecord,
} from "../../../src/domain/conflicts/sync.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;
beforeAll(buildCli, 25_000);

it.skipIf(!image)(
  "recovers the stopped second sync when main advances again before the receipt",
  () => {
    // given: an approved task with a completed card and one recorded task-side sync
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "sync-clean",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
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
      };
      const advanceMain = (file: string) => {
        writeFileSync(join(fixture.repository, file), `${file}\n`);
        fixture.git("add", file);
        fixture.git("commit", "-m", `Add ${file} on main`);
        return fixture.git("rev-parse", "main");
      };
      const currentReceipt = () => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) =>
          tx.get<SyncHeadReceipt>("sync-head-current", ["task", ref]),
        )!;
      };
      for (const action of ["assign", "check", "review"]) run(action, "--live");
      run("record");
      const cardHead = fixture.git("rev-parse", taskBranch);
      const firstMain = advanceMain("first-main.txt");
      run("execute", "--resume", "--live");
      const first = fixture.cli(["status", "task"]).data;
      const firstSync = currentReceipt();
      expect(first).toMatchObject({
        phase: "ready",
        head: firstSync.head,
        readyReceipt: expect.any(String),
        sessionsStarted: 4,
      });
      expect(firstSync.parents).toEqual([cardHead, firstMain]);

      // when: main moves at the handoff and the owner presents the first approval
      const secondMain = advanceMain("second-main.txt");
      const denied = step("accept", "--receipt", first.readyReceipt);
      // then: stale acceptance is withheld with the first evidence and refs intact
      expect(denied.code).toBe(1);
      expect(fixture.turns()).toHaveLength(4);
      expect(currentReceipt()).toEqual(firstSync);
      expect(fixture.git("rev-parse", taskBranch)).toBe(firstSync.head);
      expect(fixture.git("rev-parse", "main")).toBe(secondMain);

      // when: the owner resumes and the foreground stops after the second ref write
      const interrupted = fixture.invoke(
        ["execute", "task", "--ref", ref, "--authorize", "--resume", "--live"],
        "sync-writer-exited",
      );
      expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      const secondHead = fixture.git("rev-parse", taskBranch);
      expect(secondHead).not.toBe(firstSync.head);
      expect(currentReceipt()).toEqual(firstSync);
      expect(fixture.turns()).toHaveLength(5);

      // when: main moves again while the task ref is installed but its receipt is pending
      const thirdMain = advanceMain("third-main.txt");
      expect(step("accept", "--receipt", first.readyReceipt).code).toBe(1);
      expect(fixture.turns()).toHaveLength(5);
      run("execute", "--resume", "--live");

      // then: recovery records the exact stopped effect and verifies a fresh parent pair
      const ready = fixture.cli(["status", "task"]).data;
      const thirdSync = currentReceipt();
      expect(ready).toMatchObject({
        phase: "ready",
        head: thirdSync.head,
        readyReceipt: expect.any(String),
        sessionsStarted: 7,
      });
      expect(ready.readyReceipt).not.toBe(first.readyReceipt);
      expect(thirdSync.parents).toEqual([secondHead, thirdMain]);
      expect(fixture.git("show", "-s", "--format=%P", taskBranch)).toBe(
        `${secondHead} ${thirdMain}`,
      );
      expect(fixture.git("show", "-s", "--format=%P", secondHead)).toBe(
        `${firstSync.head} ${secondMain}`,
      );
      expect(fixture.git("show", "-s", "--format=%P", firstSync.head)).toBe(
        `${cardHead} ${firstMain}`,
      );
      expect(fixture.git("rev-parse", "main")).toBe(thirdMain);
      using db = openStorage(fixture.store, "read-only");
      const secondSync = db.read((tx) =>
        tx.get<SyncHeadReceipt>("sync-head-by-task", ["task", ref, secondHead]),
      )!;
      expect(secondSync).toMatchObject({
        head: secondHead,
        parents: [firstSync.head, secondMain],
      });
      const receipts = [firstSync, secondSync, thirdSync];
      for (const receipt of receipts) {
        expect(db.read((tx) => tx.get("sync-head", [receipt.id]))).toEqual(
          receipt,
        );
        expect(
          db.read((tx) =>
            tx.get("sync-head-by-effect", [receipt.reservationId]),
          ),
        ).toEqual(receipt);
      }
      expect(new Set(receipts.map(({ reviewId }) => reviewId)).size).toBe(3);
      const checks = receipts.flatMap(({ checkReceiptIds }) => checkReceiptIds);
      expect(new Set(checks).size).toBe(checks.length);
      const verifications = db.read((tx) =>
        tx.all<SyncedVerificationRecord>("synced-verification"),
      );
      expect(
        verifications.map(({ verification }) => verification.head).sort(),
      ).toEqual([firstSync.head, thirdSync.head].sort());
      const final = verifications.find(
        ({ verification }) => verification.head === thirdSync.head,
      )!;
      expect(final.evidence.review.approval).toMatchObject({
        purpose: "post-sync",
        subjectId: thirdSync.id,
        binding: { taskHead: thirdSync.head, mainTip: thirdMain },
      });
      const finalChecks = final.evidence.checks.bindings.map(
        ({ receiptId }) => receiptId,
      );
      expect(finalChecks.length).toBeGreaterThan(0);
      expect(finalChecks.filter((id) => checks.includes(id))).toEqual([]);
      expect(step("accept", "--receipt", first.readyReceipt).code).toBe(1);
      run("accept", "--receipt", ready.readyReceipt);
      expect(fixture.cli(["status", "task"]).data.phase).toBe("accepted");
      expect(fixture.turns().map(({ role }: { role: string }) => role)).toEqual(
        ["implementer", ...Array.from({ length: 6 }, () => "reviewer")],
      );
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);
