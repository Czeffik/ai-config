import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approvedPrerequisite } from "./task.js";
import type { cliWorkspace } from "./workspace.js";

type PlanningSegment = {
  sessionId: string;
  segmentId: string;
  assignmentId: string;
  attemptId: string;
  start: string;
  end: string;
  pricingSource: string | null;
  chargeUsd: string | null;
};

export async function preparePlanningComparison(
  workspace: ReturnType<typeof cliWorkspace>,
) {
  const { cli, git, root, store } = workspace;
  const reviewer = "fixture-independent-plan-reviewer";
  const first = await approvedPrerequisite(workspace, {
    runId: "first",
    receipt: "review-first",
    reviewer,
  });
  const draft = JSON.parse(workspace.draft());
  draft.profile.target.branch = "codex/alternate";
  draft.plan.goal = "A different approved plan";
  const second = await approvedPrerequisite(workspace, {
    runId: "second",
    draft: JSON.stringify(draft),
    receipt: "review-second",
    reviewer,
  });
  expect(first).not.toBe(second);

  const importInvoice = (
    runId: "first" | "second",
    rows: readonly PlanningSegment[],
    totalUsd: string | null,
    sourceId = "planner-meter",
  ) => {
    const source = { kind: "provider-export", id: sourceId };
    const planRef = runId === "first" ? first : second;
    const file = join(root, runId + "-invoice.json");
    const binding = join(root, runId + "-binding.json");
    const invoice = JSON.stringify({
      version: 1,
      source,
      rows: rows.map((row) => ({
        ...row,
        runId,
        approvedRef: planRef,
        planningRevision: "1",
        observedAt: row.end,
      })),
      totalUsd,
    });
    writeFileSync(file, invoice, { mode: 0o600 });
    const digest = createHash("sha256").update(invoice).digest("hex");
    writeFileSync(
      binding,
      JSON.stringify({
        version: 1,
        runId,
        planRef,
        source: { ...source, digest },
        roster: {
          planning: "present",
          "plan-review": "absent",
          coordination: "absent",
          manual: "absent",
          setup: "absent",
        },
        segments: rows.map(({ chargeUsd: _charge, ...identity }) => ({
          ...identity,
          category: "planning",
        })),
      }),
      { mode: 0o600 },
    );
    const result = cli([
      "import-usage",
      runId,
      "--ref",
      planRef,
      "--file",
      file,
      "--binding",
      binding,
      "--source",
      source.id,
      "--digest",
      digest,
      "--authorize",
    ]);
    expect(result.code, result.stderr).toBe(0);
    return result.data;
  };
  const compare = (reverse = false) => {
    const ids = reverse ? ["second", "first"] : ["first", "second"];
    const result = cli(["compare", ...ids]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.data.kind).toBe("comparison");
    return result.data.inventory;
  };
  const workflow = () => {
    using db = openStorage(store, "read-only");
    return {
      refs: git("show-ref"),
      runs: db.read((tx) =>
        ["first", "second"].map((id) => currentRun(tx, id)),
      ),
    };
  };
  const readReceipts = (segmentId: string) => {
    using db = openStorage(store, "read-only");
    return db.read((tx) =>
      ["first", "second"].map((runId) =>
        tx.get("delivery-external-usage", [runId, segmentId]),
      ),
    );
  };
  return { importInvoice, compare, workflow, readReceipts, first, second };
}
