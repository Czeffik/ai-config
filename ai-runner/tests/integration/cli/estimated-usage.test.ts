import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  approvedPrerequisite,
  taskWorkspace,
} from "../../fixtures/cli/task.js";
import { recordExecutionUsage } from "../../fixtures/cli/record-execution-usage.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";

it("estimates only a stopped attempt and exports the same private token evidence without inventing a charge", async () => {
  // given an exact closed inventory with a verified thread and stop spanning UTC midnight
  using fixture = taskWorkspace();
  const planRef = await approvedPrerequisite(fixture);
  const { cli } = fixture;
  recordExecutionUsage(fixture, {
    runId: "task",
    planRef,
    assignmentId: "assignment",
    sessionId: "session",
    chargeUsd: null,
  });
  // then the report and export use the attempt's UTC start day and the actual charge stays unknown
  const report = cli(["report", "task", "--role", "implementer"]);
  expect(report.code, report.stderr).toBe(0);
  expect(report.data.detail).toMatchObject({
    totals: { input: 20, cachedInput: 0, output: 4, chargeUsd: null },
    apiEquivalent: { totalUsd: "0.00008", complete: true },
    segments: [
      {
        apiEquivalent: {
          modelBasis: "requested",
          rateSnapshot: { priceDate: "2026-12-27" },
        },
      },
    ],
  });
  const path = join(fixture.root, "report.json");
  const saved = cli([
    "export",
    "task",
    "--role",
    "implementer",
    "--to",
    path,
    "--authorize",
  ]);
  expect(saved.code, saved.stderr).toBe(0);
  const contents = readFileSync(path, "utf8");
  expect(JSON.parse(contents)).toEqual(report.data.detail);
  expect(contents).not.toContain("gpt-6.2-sol");
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

it("isolates corrupt comparison evidence from usage and checkpoint reports", async () => {
  // given a valid inventory and a malformed rate in a private store
  using fixture = taskWorkspace();
  const planRef = await approvedPrerequisite(fixture);
  recordExecutionUsage(fixture, {
    runId: "task",
    planRef,
    assignmentId: "assignment",
    sessionId: "session",
    chargeUsd: "0.25",
  });
  using db = openStorage(fixture.store, "existing");
  expect(
    db.write((tx) =>
      tx.insert("api-equivalent-price", ["2026-12-27", "extra"], {
        private: "PRIVATE_TEST_MARKER",
      }),
    ),
  ).toBe("recorded");
  // when the raw catalog is rejected, trusted counters and actual charges remain available
  const report = fixture.cli(["report", "task", "--role", "implementer"]);
  expect(report.code, report.stderr).toBe(0);
  expect(report.stdout).not.toContain("PRIVATE_TEST_MARKER");
  expect(report.data.detail).toMatchObject({
    totals: { input: 20, output: 4, chargeUsd: "0.25" },
    apiEquivalent: { complete: false, totalUsd: null },
  });
  const prices = fixture.cli(["prices"]);
  expect(prices.code).toBe(1);
  expect(prices.stderr).not.toContain("PRIVATE_TEST_MARKER");
});

it.each([
  "no-stop",
  "missing",
  "unverified",
  "foreign",
  "mismatched-counts",
] as const)(
  "keeps token evidence unknown with a %s thread or receipt",
  async (thread) => {
    using fixture = taskWorkspace();
    const planRef = await approvedPrerequisite(fixture);
    recordExecutionUsage(fixture, {
      runId: "task",
      planRef,
      assignmentId: "assignment",
      sessionId: "session",
      chargeUsd: "0.25",
      thread,
    });
    const report = fixture.cli(["report", "task", "--role", "implementer"]);
    expect(report.code, report.stderr).toBe(0);
    expect(report.data.detail).toMatchObject({
      totals: {
        input: null,
        cachedInput: null,
        output: null,
        chargeUsd: "0.25",
      },
      apiEquivalent: { complete: false, totalUsd: null },
    });
  },
);
