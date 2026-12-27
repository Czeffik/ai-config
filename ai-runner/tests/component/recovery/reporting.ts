import { expect, it } from "vitest";
import type { RuntimeStop } from "../../../src/infrastructure/config/composition-role-runtime.js";
import type { ThreadBinding } from "../../../src/infrastructure/codex/adapter.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";
import { installOfflinePricing } from "../../fixtures/recovery/pricing.js";
import {
  command,
  hasRecoveryImage,
  recoveryWorkspace,
} from "../../fixtures/recovery/workspace.js";

it.skipIf(!hasRecoveryImage)(
  "reports the verified charge of a failed SDK turn and unknown cost of an abandoned turn",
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

      // then: the failed turn retains its quoted charge and the abandoned turn remains unsettled
      const failedReport = fixture.cli(["report", "failed"]);
      expect(failedReport.code, failedReport.stderr).toBe(0);
      expect(failedReport.data).toMatchObject({
        executionSpendUsd: "0.375",
        knownExecutionSpendUsd: "0.375",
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
        coverage: { expectedSegments: 2, observedSegments: 1, missingRuns: 0 },
        totals: { chargeUsd: null, knownChargeUsd: "0.375" },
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

const pricingImage = "sha256:" + "f".repeat(64);

it("retains a trusted price for a stopped failed turn and excludes a rejected thread", () => {
  // given: an offline SDK and a price source that can quote one failed turn
  const fixture = recoveryWorkspace("manual", pricingImage);
  try {
    const { readQuoteLog } = installOfflinePricing(fixture.root, {
      image: pricingImage,
      unpricedRun: "unpriced",
      chargeUsd: "0.50",
    });
    const draft = JSON.parse(fixture.draft);
    const priced = approve(fixture, "priced", fixture.draft);
    draft.profile.target.branch = "codex/unpriced";
    const unpriced = approve(fixture, "unpriced", JSON.stringify(draft));
    draft.profile.target.branch = "codex/reused";
    const reused = approve(fixture, "reused", JSON.stringify(draft));
    draft.profile.target.branch = "codex/never-dispatched";
    const unstarted = approve(fixture, "unstarted", JSON.stringify(draft));

    // when: two identified turns fail without counters, another SDK stream repeats a thread,
    // and an unrelated run stops at reservation
    for (const [run, ref, branch] of [
      ["priced", priced, "codex/cli-fixture"],
      ["unpriced", unpriced, "codex/unpriced"],
    ] as const) {
      fixture.control({ failBranch: branch });
      const result = fixture.invoke(command("execute", run, ref, "--live"));
      expect(result.code, result.stderr).toBe(0);
      expect(result.data).toMatchObject({
        sessionsStarted: 1,
        spentUsd: run === "priced" ? "0.5" : null,
        delivery: { kind: "wait", reason: "turn-failed" },
      });
    }
    const threads = fixture
      .turns()
      .map(({ task }) => "fixture-" + task.assignment.sessionId);
    fixture.control({
      failBranch: "codex/reused",
      repeatThreadId: threads[0],
    });
    const conflicted = fixture.invoke(
      command("execute", "reused", reused, "--live"),
    );
    expect(conflicted.code, conflicted.stderr).toBe(0);
    expect(conflicted.data).toMatchObject({
      sessionsStarted: 1,
      spentUsd: null,
      delivery: { kind: "wait", reason: "thread-binding" },
    });

    const reserved = fixture.invoke(
      command("execute", "unstarted", unstarted, "--live"),
      "implementer-role-reserved",
    );
    expect(reserved.signal, reserved.stderr).toBe("SIGKILL");
    expect(fixture.interruption()).toMatchObject({
      bucket: "role-approval",
      value: {
        kind: "delivery",
        intent: {
          cardId: "C",
          step: {
            runId: "unstarted",
            planRef: unstarted,
            role: "implementer",
            generation: 1,
          },
        },
      },
    });
    expect(fixture.turns()).toHaveLength(3);
    const quoteLog = readQuoteLog();
    expect(quoteLog.requests).toEqual(
      threads.map((threadId) => ({
        exit: "stopped",
        kind: "failed",
        threadId,
        usage: null,
      })),
    );

    // then: fresh CLI readers recover only the verified charge and keep counters unknown
    const metered = {
      chargeUsd: "0.5",
      knownChargeUsd: "0.5",
      input: null,
      cachedInput: null,
      output: null,
      reasoning: null,
    };
    const role = fixture.cli(["report", "priced", "--role", "implementer"]);
    expect(role.code, role.stderr).toBe(0);
    expect(role.data.detail).toMatchObject({
      coverage: { expectedSegments: 1, observedSegments: 1 },
      segments: [{ usage: metered }],
      roles: [metered],
      outcomes: { failed: 1, retries: 0 },
    });
    const run = fixture.cli(["report", "priced"]);
    expect(run.code, run.stderr).toBe(0);
    expect(run.data).toMatchObject({
      spentUsd: "0.5",
      executionSpendUsd: "0.5",
      knownExecutionSpendUsd: "0.5",
    });
    const missing = fixture.cli(["report", "unpriced"]);
    expect(missing.code, missing.stderr).toBe(0);
    expect(missing.data).toMatchObject({
      spentUsd: null,
      executionSpendUsd: null,
      knownExecutionSpendUsd: null,
      detail: {
        coverage: { expectedSegments: 1, observedSegments: 0 },
        segments: [{ usage: { chargeUsd: null, input: null, output: null } }],
      },
    });
    expect(fixture.cli(["report", "reused"]).data).toMatchObject({
      executionSpendUsd: null,
      knownExecutionSpendUsd: null,
      detail: { coverage: { expectedSegments: 1, observedSegments: 0 } },
    });
    const compare = (other: string) => {
      const result = fixture.cli(["compare", "priced", other]);
      expect(result.code, result.stderr).toBe(0);
      return result.data.inventory;
    };
    const unpricedComparison = compare("unpriced");
    const reusedComparison = compare("reused");
    for (const comparison of [unpricedComparison, reusedComparison])
      expect(comparison).toMatchObject({
        coverage: { expectedSegments: 2, observedSegments: 1, missingRuns: 0 },
        totals: { ...metered, chargeUsd: null },
        outcomes: { failed: 2, retries: 0 },
      });

    // and: explicit resume and independent readers never repeat the quote or count it twice
    const resumed = fixture.invoke(
      command("execute", "priced", priced, "--resume", "--live"),
    );
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(resumed.data).toMatchObject({ sessionsStarted: 1, spentUsd: "0.5" });
    expect(fixture.cli(["report", "priced"]).data.detail).toEqual(
      run.data.detail,
    );
    expect(compare("unpriced")).toEqual(unpricedComparison);
    expect(compare("reused")).toEqual(reusedComparison);
    expect(readQuoteLog().raw).toBe(quoteLog.raw);
    expect(fixture.turns()).toHaveLength(3);
  } finally {
    fixture.dispose();
  }
}, 45_000);

it("keeps a timed-out turn with conflicting SDK threads unpriced after restart", () => {
  // given: a confined SDK that announces two thread IDs before waiting past the deadline
  const fixture = recoveryWorkspace("manual", pricingImage);
  try {
    const { hasQuoteLog } = installOfflinePricing(fixture.root, {
      image: pricingImage,
      unpricedRun: "unpriced",
      chargeUsd: "0.50",
    });
    const draft = JSON.parse(fixture.draft);
    draft.profile.limits.timeoutSeconds = 2;
    const ref = approve(fixture, "timeout", JSON.stringify(draft));
    fixture.control({
      timeoutBranch: "codex/cli-fixture",
      repeatThreadId: "unrelated-fixture-thread",
    });
    const live = command("execute", "timeout", ref, "--live");

    // when: the native turn times out and a new process reads the durable outcome
    const result = fixture.invoke(live);
    expect(result.code, result.stderr).toBe(0);
    expect(result.data).toMatchObject({
      delivery: { kind: "wait", reason: "timeout" },
      sessionsStarted: 1,
      spentUsd: null,
    });
    const readReport = () => {
      const report = fixture.cli(["report", "timeout"]);
      expect(report.code, report.stderr).toBe(0);
      return report.data;
    };
    expect(readReport()).toMatchObject({
      executionSpendUsd: null,
      knownExecutionSpendUsd: null,
      detail: {
        coverage: { expectedSegments: 1, observedSegments: 0 },
        segments: [{ usage: { chargeUsd: null, input: null, output: null } }],
      },
    });

    // then: the captured stop records the rejected identity and replay makes no quote
    using store = openStorage(fixture.store, "read-only");
    expect(store.read((tx) => tx.all<RuntimeStop>("runtime-stop"))).toEqual([
      expect.objectContaining({
        observation: expect.objectContaining({
          kind: "timeout",
          reason: "timeout",
          exit: "stopped",
          threadIdentityVerified: false,
        }),
      }),
    ]);
    const resumed = fixture.invoke([...live, "--resume"]);
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(resumed.data).toMatchObject({ sessionsStarted: 1, spentUsd: null });
    expect(readReport().executionSpendUsd).toBeNull();
    expect(hasQuoteLog()).toBe(false);
    expect(fixture.turns()).toHaveLength(1);
  } finally {
    fixture.dispose();
  }
}, 30_000);

it.each([
  "matching",
  "missing",
  "foreign assignment",
  "claimed by another reservation",
] as const)(
  "recovers usage when the thread binding is %s after interrupted candidate capture",
  (bindingState) => {
    // given: an approved run with an offline billing source and paused candidate checks
    const fixture = refundWorkspace({
      image: pricingImage,
      docker: "/unused",
      socket: "/unused.sock",
      scenario: "manual",
      pausedConsumer: "candidate",
    });
    try {
      const { readQuoteLog } = installOfflinePricing(fixture.root, {
        image: pricingImage,
        unpricedRun: "unpriced",
        chargeUsd: "0.50",
      });
      const ref = approve(fixture, "task", fixture.draft);
      const live = command("execute", "task", ref, "--live");

      // when: the foreground stops with a captured candidate and no inventory receipt
      const interrupted = fixture.invoke(live, "candidate-captured");
      expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      expect(fixture.turns()).toHaveLength(1);
      const originalRequests = readQuoteLog().raw.trim().split("\n");
      expect(originalRequests).toHaveLength(1);
      using store = openStorage(fixture.store);
      const [binding] = store.read((tx) =>
        tx.all<ThreadBinding>("codex-thread", ["task"]),
      );
      expect(binding?.threadId).toBe(JSON.parse(originalRequests[0]!).threadId);
      expect(
        store.write((tx) => {
          const key = ["task", binding!.reservationId];
          if (bindingState === "missing") tx.delete("codex-thread", key);
          if (bindingState === "foreign assignment")
            tx.put("codex-thread", key, {
              ...binding,
              assignmentId: "foreign",
            });
          if (bindingState === "claimed by another reservation")
            tx.put("codex-thread-id", [binding!.threadId], "foreign");
        }),
      ).toBe("recorded");

      // then: only the matching binding can quote again and the captured counters survive
      const charge = bindingState === "matching" ? "0.5" : null;
      const resume = [...live, "--resume"];
      for (const _replay of [1, 2]) {
        const resumed = fixture.invoke(resume);
        expect(resumed.code, resumed.stderr).toBe(0);
        expect(resumed.data).toMatchObject({
          sessionsStarted: 1,
          spentUsd: charge,
          delivery: { kind: "wait", reason: "candidate-subscriber-pending" },
        });
        expect(readQuoteLog().raw.trim().split("\n")).toEqual(
          charge === null
            ? originalRequests
            : [...originalRequests, ...originalRequests],
        );
      }
      const report = fixture.cli(["report", "task", "--role", "implementer"]);
      expect(report.code, report.stderr).toBe(0);
      expect(report.data.detail).toMatchObject({
        coverage: { expectedSegments: 1, observedSegments: 1 },
        segments: [{ usage: { chargeUsd: charge, input: 18, output: 8 } }],
      });
      expect(fixture.turns()).toHaveLength(1);
    } finally {
      fixture.dispose();
    }
  },
  45_000,
);
