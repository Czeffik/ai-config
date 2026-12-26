import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { approve } from "../../fixtures/delivery/approved.js";
import {
  command,
  compete,
  hasRecoveryImage,
  recoveryWorkspace,
} from "../../fixtures/recovery/workspace.js";

it.skipIf(!hasRecoveryImage)(
  "retains two owner questions across a simulated working day while another run finishes",
  async () => {
    // given: two approved tasks share the fixture repository and use separate refs
    const fixture = recoveryWorkspace();
    try {
      fixture.control({ twoQuestions: true });
      const morning = JSON.parse(fixture.draft);
      morning.plan.cards[1].dependsOn = [];
      const ref = approve(fixture, "deduction", JSON.stringify(morning));
      const afternoon = JSON.parse(fixture.draft);
      afternoon.profile.target.branch = "codex/independent";
      afternoon.plan.cards = afternoon.plan.cards.filter(
        ({ id }: { id: string }) => id === "C",
      );
      afternoon.profile.cards = afternoon.profile.cards.filter(
        ({ id }: { id: string }) => id === "C",
      );
      afternoon.profile.checks = afternoon.profile.checks.filter(
        ({ cardId }: { cardId?: string }) => !cardId || cardId === "C",
      );
      const independent = approve(
        fixture,
        "independent",
        JSON.stringify(afternoon),
      );
      const start = command("execute", "deduction", ref, "--live");
      const resume = [...start, "--resume"];
      const gitMain = fixture.git("rev-parse", "main");

      // when: the morning foreground is interrupted after committing its independent card
      fixture.time("09:00");
      const stopped = fixture.invoke(start, "checkpoint");
      expect(stopped.signal, JSON.stringify(stopped)).toBe("SIGKILL");
      expect(fixture.interruption()).toMatchObject({
        bucket: "local-checkpoint",
      });
      expect(fixture.invoke(resume).code).toBe(0);

      // then: both exact question generations survive and the other task runs during the pause
      const questions = fixture.cli(["resume", "deduction"]).data.questions;
      expect(questions, JSON.stringify(fixture.turns())).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "deduction", generation: 1 }),
          expect.objectContaining({ id: "receipt-wording", generation: 1 }),
        ]),
      );
      expect(questions).toHaveLength(2);
      const waiting = fixture.cli(["status", "deduction"]).data;
      expect(waiting.sessionsStarted).toBe(4);
      expect(waiting.workerHolds ?? []).toEqual([]);
      const noon = fixture.time("12:30");
      const other = fixture.invoke(
        command("execute", "independent", independent, "--live"),
      );
      expect(other.code, other.stderr).toBe(0);
      expect(other.data).toMatchObject({ phase: "ready", sessionsStarted: 3 });
      expect(fixture.git("rev-parse", "codex/independent")).toBe(
        other.data.head,
      );

      fixture.time("16:50");
      expect(fixture.invoke(start).stderr).toContain("--resume");
      const competitors = await compete(fixture, resume);
      expect(competitors.some(({ code }) => code === 0)).toBe(true);
      for (const outcome of competitors.filter(({ code }) => code !== 0))
        expect(outcome.stderr).toContain("Foreground custody denied");
      expect(fixture.cli(["resume", "deduction"]).data.questions).toEqual(
        questions,
      );
      expect(fixture.turns()).toHaveLength(7);

      // when: the owner answers both recorded generations and explicitly resumes
      const evening = fixture.time("17:00");
      for (const [id, answer] of [
        ["deduction", "Use a deduction of 2500 cents"],
        ["receipt-wording", "Use the approved deduction wording"],
      ] as const) {
        const answered = fixture.cli(
          command(
            "resolve-question",
            "deduction",
            ref,
            id,
            "--generation",
            "1",
            "--kind",
            "clarification",
            "--answer",
            answer,
          ),
        );
        expect(answered.code, answered.stderr).toBe(0);
      }
      const ready = fixture.invoke(resume);

      // then: time, Git history, local evidence and session charges remain task-specific
      expect(ready.code, ready.stderr).toBe(0);
      expect(ready.data).toMatchObject({
        phase: "ready",
        sessionsStarted: 9,
        questions: [],
      });
      expect(
        fixture.git(
          "log",
          "--reverse",
          "--format=%s",
          `${gitMain}..codex/cli-fixture`,
        ),
      ).toBe("Implement C\nImplement A\nImplement B");
      expect(fixture.git("rev-parse", "main")).toBe(gitMain);
      for (const [branch, openedAt] of [
        ["codex/cli-fixture", evening],
        ["codex/independent", noon],
      ] as const) {
        const commitTime = Date.parse(
          fixture.git("show", "-s", "--format=%cI", branch),
        );
        expect(commitTime).toBeGreaterThanOrEqual(Date.parse(openedAt));
        expect(commitTime).toBeLessThan(Date.parse(openedAt) + 60 * 60 * 1_000);
      }
      const turns = fixture.turns();
      expect(
        new Set(turns.map(({ task }) => task.assignment.sessionId)).size,
      ).toBe(12);
      for (const [id, spent, receipt] of [
        ["deduction", "3.375", ready.data.readyReceipt],
        ["independent", "1.125", other.data.readyReceipt],
      ] as const) {
        const report = fixture.cli(["report", id]);
        expect(report.code, report.stderr).toBe(0);
        expect(report.data).toMatchObject({ executionSpendUsd: spent });
        expect(fixture.cli(["evidence", id, receipt]).code).toBe(0);
        const path = join(fixture.root, `${id}-report.json`);
        expect(
          fixture.cli(["export", id, "--to", path, "--authorize"]).code,
        ).toBe(0);
        expect(existsSync(path)).toBe(true);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(readFileSync(path, "utf8")).not.toContain(
          "synthetic-offline-sdk-key",
        );
      }
      expect(fixture.turns()).toEqual(turns);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);
