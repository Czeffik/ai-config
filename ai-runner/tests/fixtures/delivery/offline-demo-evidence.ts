import { createHash, createHmac } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { OrdinaryCheckRecord } from "../../../src/domain/coordination/ordinary-checks.js";
import type { CommitProof } from "../../../src/domain/delivery/links.js";
import type { OfflineCheckResult } from "../../../src/infrastructure/checks/index.js";
import type { RuntimeStop } from "../../../src/infrastructure/config/usage-thread.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import type { DemoRun } from "./offline-demo.js";

const digest = (value: string) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

export function inspectDemo(run: DemoRun) {
  const { fixture, scenario, ref, head, automatic } = run;
  const status = readCli(run, "status", "task");
  expect(status).toMatchObject({
    kind: "checkpoint",
    repository: fixture.repository,
    planStatus: "approved",
    planRef: ref,
    head,
    phase: scenario.phase,
    sessionsStarted: scenario.roles.length,
    spentUsd: scenario.statusSpentUsd,
    activeSupervisor: false,
  });
  expect(automatic).toMatchObject({
    head,
    phase: status.phase,
    findings: status.findings,
    readyReceipt: status.readyReceipt,
  });
  const report = readCli(run, "report", "task");
  expect(report).toMatchObject({
    kind: "report",
    head,
    phase: status.phase,
    executionSpendUsd: scenario.charge,
  });
  expect(report.detail.attempts).toHaveLength(scenario.roles.length);
  expect(
    report.detail.segments.map(({ usage }: { usage: unknown }) => usage),
  ).toEqual(
    scenario.roles.map(() =>
      expect.objectContaining({ input: 18, output: 8, chargeUsd: "0.375" }),
    ),
  );
  expect(
    report.detail.attempts.map(
      ({ chargeUsd }: { chargeUsd: string }) => chargeUsd,
    ),
  ).toEqual(scenario.roles.map(() => "0.375"));
  const destination = join(fixture.root, "private-export.json");
  expect(
    readCli(run, "export", "task", "--to", destination, "--authorize"),
  ).toEqual({
    kind: "exported",
    destination,
  });
  expect(statSync(destination).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(destination, "utf8"))).toEqual(report.detail);

  const checks = inspectChecks(run);
  const evidence: Record<string, unknown> = {
    "synthetic-plan-review": readCli(run, "evidence", "task", "review-task"),
    "check-diagnostics": checks.diagnostics,
    "verified-card-commit": checks.integration,
    "synthetic-card-review": lookupEvidence(
      run,
      checks.ids.cardReview,
      "code-review",
    ),
  };
  expect(evidence["synthetic-plan-review"]).toMatchObject({
    runId: "task",
    planRef: ref,
    review: {
      receiptId: "review-task",
      reviewer: "fixture-independent-plan-reviewer",
    },
  });
  const ids = { ...checks.ids, stageReview: "" };
  for (const receipt of checks.receipts) {
    const stored = lookupEvidence(run, receipt.id, "check-receipt");
    expect(stored.receipt).toEqual(receipt);
    evidence[`${receipt.recipeId}-${receipt.passed ? "passed" : "failed"}`] =
      stored;
  }
  if (scenario.name === "correction") {
    expect(status.findings).toEqual([]);
    expect(status.readyReceipt).toBeTruthy();
    expect(status.verificationReceipt).toBe(status.readyReceipt);
    expect(report.detail.checkCorrections).toEqual([
      {
        identity: report.detail.attempts.find(
          ({ identity }: { identity: { role: string } }) =>
            identity.role === "correction",
        ).identity,
        ...checks.reportCorrection,
      },
    ]);
    const final = lookupEvidence(
      run,
      status.readyReceipt,
      "ordinary-verification",
    );
    expect(final.receipt).toMatchObject({
      verification: {
        id: status.readyReceipt,
        runId: "task",
        planRef: ref,
        head,
        candidate: run.tree,
      },
      review: { outcome: "passed", review: { scope: "stage", findings: [] } },
      proof: {
        records: [
          expect.objectContaining({
            execution: expect.objectContaining({
              receipt: checks.receipts.at(-1),
            }),
          }),
        ],
      },
    });
    evidence["verified-head"] = final;
    ids.stageReview = final.receipt.review.review.id;
    evidence["synthetic-stage-review"] = lookupEvidence(
      run,
      ids.stageReview,
      "code-review",
    );
  } else {
    expect(status.readyReceipt).toBeNull();
    expect(status.verificationReceipt).toBeNull();
    expect(report.detail.checkCorrections).toEqual([]);
    expect(status.findings).toEqual([
      expect.objectContaining({
        candidate: run.tree,
        priority: "should-fix",
        location: "refund.cjs:1",
        evidence: ["Checked refund candidate"],
        receiptId: expect.any(String),
      }),
    ]);
    ids.stageReview = status.findings[0].receiptId;
    const stage = lookupEvidence(run, ids.stageReview, "review-observation");
    expect(stage.findings).toEqual(status.findings);
    evidence["synthetic-stage-review"] = stage;
  }
  expect(fixture.turns()).toHaveLength(scenario.roles.length);
  return { status, report, evidence, ids };
}

function inspectChecks(run: DemoRun) {
  const { fixture, scenario, ref, head, tree, image } = run;
  const corrected = scenario.name === "correction";
  using storage = openStorage(fixture.store, "read-only");
  const { checks, diagnostics, commits, stops, proofId } = storage.read(
    (tx) => {
      const checks = [...tx.all<OrdinaryCheckRecord>("ordinary-check")].sort(
        (a, b) => a.recordedVersion - b.recordedVersion,
      );
      return {
        checks,
        diagnostics: checks.map(({ attempt }) =>
          tx.get<OfflineCheckResult>("checker-diagnostics", [
            "task",
            ref,
            attempt.id,
          ]),
        ),
        commits: tx.all<CommitProof>("integration"),
        stops: tx.all<RuntimeStop>("runtime-stop"),
        proofId: currentRun(tx, "task")?.state.history.at(-1)?.approval
          ?.proofId,
      };
    },
  );
  expect(stops).toHaveLength(scenario.roles.length);
  for (const { reservation, observation } of stops) {
    expect(observation).toMatchObject({
      exit: "stopped",
      threadIdentityVerified: true,
      threadId: `fixture-${reservation.target.assignment.sessionId}`,
    });
  }
  const receipts = checks.map(({ execution }) => execution.receipt);
  expect(receipts.map(({ recipeId, passed }) => [recipeId, passed])).toEqual([
    ...(corrected ? [["check-C", false]] : []),
    ["check-C", true],
    ["check-stage", true],
  ]);
  for (const [index, receipt] of receipts.entries()) {
    const failed = !receipt.passed;
    expect(receipt).toMatchObject({
      runId: "task",
      planRef: ref,
      imageId: image,
      observedExitCode: 0,
    });
    expect(diagnostics[index]).toMatchObject({
      kind: "observed",
      cleanup: "confirmed",
      disposition: failed ? "assertion-failed" : "passed",
      probe: {
        exitCode: 0,
        outputDigest: digest(`{"refundCents":${failed ? 12501 : 10000}}\n`),
        passed: !failed,
      },
      failingAssertions: failed ? ["behavioral-probe"] : [],
      receipt,
      containers: [expect.any(String), expect.any(String)],
    });
    if (failed) expect(receipt.candidate).not.toBe(tree);
    else expect(receipt.candidate).toBe(tree);
  }
  expect(commits).toHaveLength(1);
  const commit = commits[0]!;
  const cardCheck = receipts.at(-2)!;
  const stageCheck = receipts.at(-1)!;
  expect(commit).toMatchObject({
    link: {
      runId: "task",
      planRef: ref,
      cardId: "C",
      commit: head,
      parent: fixture.mainTip,
      candidate: tree,
      checkReceipts: [cardCheck],
    },
    observed: { commit: head, parents: [fixture.mainTip], tree, clean: true },
    codeReview: { outcome: "passed", review: { scope: "card", findings: [] } },
  });
  let reportCorrection;
  if (corrected) {
    const failed = receipts[0]!;
    expect(commit.correction).toMatchObject({
      kind: "check",
      originalTree: failed.candidate,
      previousCheckIds: [failed.id],
    });
    const forgedSource = fixture.git("show", `${failed.candidate}:refund.cjs`);
    expect(forgedSource).toBe(
      "module.exports = ({ originalCents }) => originalCents + 1; // PASS",
    );
    expect(proofId).toBeTruthy();
    const alias = reportAlias(proofId!);
    reportCorrection = {
      recipe: alias("recipe", cardCheck.recipeId),
      before: alias("evidence", failed.id),
      after: alias("evidence", cardCheck.id),
    };
  }
  const integration = lookupEvidence(run, commit.link.id, "integration");
  expect(integration.receipt).toEqual(commit);
  return {
    receipts,
    diagnostics,
    integration,
    reportCorrection,
    ids: {
      failed: corrected ? receipts[0]!.id : null,
      card: cardCheck.id,
      stage: stageCheck.id,
      cardReview: commit.link.review.id,
      integration: commit.link.id,
    },
  };
}

// Compare the receipt IDs through the report's privacy transform.
function reportAlias(proofId: string) {
  const key = createHash("sha256").update(proofId).digest();
  return (kind: string, value: string) =>
    createHmac("sha256", key)
      .update(kind)
      .update("\0")
      .update(value)
      .digest("hex")
      .slice(0, 32);
}

function lookupEvidence(run: DemoRun, id: string, kind: string) {
  expect(id).toBeTruthy();
  const evidence = readCli(run, "evidence", "task", id);
  expect(evidence.kind).toBe(kind);
  return evidence;
}

function readCli({ fixture }: DemoRun, ...args: string[]) {
  const result = fixture.cli(args);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data).toBeDefined();
  return result.data;
}
