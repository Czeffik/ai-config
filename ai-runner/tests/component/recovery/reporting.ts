import { expect, it } from "vitest";
import { approve } from "../../fixtures/delivery/approved.js";
import {
  command,
  hasRecoveryImage,
  recoveryWorkspace,
} from "../../fixtures/recovery/workspace.js";

it.skipIf(!hasRecoveryImage)(
  "reports a failed and an abandoned SDK turn from local evidence with their original uncertainty",
  () => {
    // given: two approved tasks whose synthetic SDK has distinct terminal behavior
    const fixture = recoveryWorkspace("manual");
    try {
      const failed = approve(fixture, "failed", fixture.draft);
      const draft = JSON.parse(fixture.draft);
      draft.profile.target.branch = "codex/abandoned";
      const abandoned = approve(fixture, "abandoned", JSON.stringify(draft));
      fixture.control({ failBranch: "codex/cli-fixture" });

      // when: one turn fails and the owner leaves the other at a stopped-effect checkpoint
      const failedTask = fixture.invoke(
        command("execute", "failed", failed, "--live"),
      );
      expect(failedTask.code, failedTask.stderr).toBe(0);
      expect(failedTask.data).toMatchObject({
        sessionsStarted: 1,
        delivery: { kind: "wait", reason: "turn-failed" },
      });
      const abandonedTask = fixture.invoke(
        command("execute", "abandoned", abandoned, "--live"),
        "model-write",
      );
      expect(abandonedTask.signal, JSON.stringify(abandonedTask)).toBe(
        "SIGKILL",
      );
      const history = fixture.git("show-ref");
      const turns = fixture.turns();
      expect(turns).toHaveLength(2);

      // then: readers retrieve both attempts without claiming a success, retry, or known charge
      const failedReport = fixture.cli(["report", "failed"]);
      expect(failedReport.code, failedReport.stderr).toBe(0);
      expect(failedReport.data).toMatchObject({
        executionSpendUsd: null,
        detail: {
          outcomes: { failed: 1, retries: 0 },
          attempts: [{ result: "failed", retry: false }],
        },
      });
      const abandonedReport = fixture.cli(["report", "abandoned"]);
      expect(abandonedReport.code, abandonedReport.stderr).toBe(0);
      expect(abandonedReport.data).toMatchObject({
        executionSpendUsd: null,
        detail: {
          outcomes: { failed: null, retries: 0 },
          attempts: [{ result: null, retry: false }],
        },
      });
      const comparison = fixture.cli(["compare", "failed", "abandoned"]);
      expect(comparison.code, comparison.stderr).toBe(0);
      expect(comparison.data.inventory).toMatchObject({
        selection: "inventory",
        coverage: { expectedSegments: 2, missingRuns: 0 },
        attempts: expect.arrayContaining([
          expect.objectContaining({ result: "failed" }),
          expect.objectContaining({ result: null }),
        ]),
        outcomes: { failed: null, retries: 0 },
      });
      for (const id of ["failed", "abandoned"])
        expect(fixture.cli(["resume", id]).data).toMatchObject({
          sessionsStarted: 1,
          readyReceipt: null,
          executionLimits: { sessionsRemaining: 11 },
        });
      expect(fixture.turns()).toEqual(turns);
      expect(fixture.git("show-ref")).toBe(history);
    } finally {
      fixture.dispose();
    }
  },
  45_000,
);
