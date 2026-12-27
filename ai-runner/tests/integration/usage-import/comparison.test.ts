import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { recordExecutionUsage } from "../../fixtures/cli/record-execution-usage.js";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";

beforeAll(buildCli, 25_000);

const segment = {
  sessionId: "shared-planner-session",
  segmentId: "shared-planner-segment",
  assignmentId: "shared-planner-assignment",
  attemptId: "shared-planner-attempt",
  start: "2026-01-01T10:00:00Z",
  end: "2026-01-01T10:02:00Z",
  pricingSource: "fixture-invoice",
  chargeUsd: "2",
};
const independent = {
  ...segment,
  segmentId: "independent-segment",
  start: segment.end,
  end: "2026-01-01T10:03:00Z",
  chargeUsd: "1",
};

function comparisonFixture(workspace: ReturnType<typeof cliWorkspace>) {
  const { cli, git, root, store } = workspace;
  const first = approve(workspace, "first", workspace.draft());
  const draft = JSON.parse(workspace.draft());
  draft.profile.target.branch = "codex/alternate";
  draft.plan.goal = "A different approved plan";
  const second = approve(workspace, "second", JSON.stringify(draft));
  expect(first).not.toBe(second);

  const importInvoice = (
    runId: "first" | "second",
    rows: readonly (Omit<typeof segment, "chargeUsd" | "pricingSource"> & {
      chargeUsd: string | null;
      pricingSource: string | null;
    })[],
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
  return { importInvoice, compare, workflow, first, second };
}

it("counts one two-minute USD 2 planning segment scoped to two independently approved runs", () => {
  // given: two run-scoped exports and an independently authorized binding for each
  const workspace = cliWorkspace();
  try {
    const { compare, importInvoice, workflow, first, second } =
      comparisonFixture(workspace);
    const before = workflow();
    expect(before.runs).toMatchObject([
      { spentUsd: "0", sessionsStarted: 0 },
      { spentUsd: "0", sessionsStarted: 0 },
    ]);
    for (const [runId, amount] of [
      ["first", "2"],
      ["second", "2.00"],
    ] as const) {
      expect(
        importInvoice(runId, [{ ...segment, chargeUsd: amount }], amount),
      ).toMatchObject({ kind: "imported", status: "recorded", segments: 1 });
      expect(workspace.cli(["report", runId]).data).toMatchObject({
        teamTotalUsd: "2",
        planningSpendUsd: "2",
        executionSpendUsd: "0",
      });
    }

    // when: comparing both runs in either order from their persisted observations
    const inventory = compare();

    // then: the amounts, time and aliases represent one observation
    expect(inventory).toMatchObject({
      kind: "reported",
      comparison: { status: "inconclusive" },
      coverage: { expectedSegments: 1, observedSegments: 1, missingRuns: 0 },
      totals: { chargeUsd: "2", knownChargeUsd: "2", role: 120_000 },
      segments: [
        {
          identity: { role: "planner", scope: "planning" },
          usage: { chargeUsd: "2", knownChargeUsd: "2", role: 120_000 },
        },
      ],
      roles: [{ chargeUsd: "2", knownChargeUsd: "2", role: 120_000 }],
      team: [
        { allInUsd: "2", planningUsd: "2", executionUsd: "0" },
        { allInUsd: "0", planningUsd: "0", executionUsd: "0" },
      ],
    });
    expect(inventory.segments[0].identity.runId).toBe(inventory.team[0].runId);
    expect(compare(true).segments).toEqual(inventory.segments);
    expect(compare(true).totals).toEqual(inventory.totals);
    const serialized = JSON.stringify(inventory);
    for (const raw of [segment.sessionId, segment.segmentId, first, second])
      expect(serialized).not.toContain(raw);

    // and: receipts retain their own plan bindings and never enter the budget
    using db = openStorage(workspace.store, "read-only");
    expect(
      db.read((tx) =>
        ["first", "second"].map((runId) =>
          tx.get("delivery-external-usage", [runId, segment.segmentId]),
        ),
      ),
    ).toMatchObject([
      { runId: "first", approvedRef: first, chargeUsd: "2" },
      { runId: "second", approvedRef: second, chargeUsd: "2" },
    ]);
    expect(workflow()).toEqual(before);
  } finally {
    workspace.dispose();
  }
}, 30_000);

it.each([
  ["a conflicting charge", { ...segment, chargeUsd: "3" }, "4"],
  [
    "a conflicting assignment",
    { ...segment, assignmentId: "different-assignment" },
    "3",
  ],
  ["a conflicting source", segment, "3", "other-meter"],
  [
    "a conflicting interval under the same segment ID",
    { ...segment, end: "2026-01-01T10:01:00Z" },
    "3",
  ],
  [
    "an overlapping interval under a new segment ID",
    { ...segment, segmentId: "changed-id", end: "2026-01-01T10:01:00Z" },
    "3",
  ],
] as const)(
  "quarantines %s and preserves the adjacent independent planning observation",
  (description, disputed, invoiceTotal, sourceId?) => {
    // given: two approved runs and a disputed portion of one planner session
    const workspace = cliWorkspace();
    try {
      const { compare, importInvoice, workflow } = comparisonFixture(workspace);
      const before = workflow();
      expect(importInvoice("first", [segment], "2").status).toBe("recorded");
      expect(
        importInvoice("second", [disputed, independent], invoiceTotal, sourceId)
          .status,
      ).toBe("recorded");

      // when: measuring the comparison window
      const inventory = compare();

      // then: only the adjacent USD 1 and one minute remain independently observed
      expect(inventory, description).toMatchObject({
        kind: "reported",
        comparison: { status: "inconclusive" },
        coverage: {
          observedSegments: 1,
          quarantinedSegments: 2,
          missingRuns: 0,
        },
        totals: { chargeUsd: null, knownChargeUsd: "1", role: null },
        team: [
          { allInUsd: null, planningUsd: null, executionUsd: "0" },
          { allInUsd: null, planningUsd: null, executionUsd: "0" },
        ],
      });
      expect(
        inventory.segments.filter(
          ({ usage }: { usage: { chargeUsd: string | null } }) =>
            usage.chargeUsd !== null,
        ),
      ).toMatchObject([{ usage: { chargeUsd: "1", role: 60_000 } }]);
      expect(compare(true).totals).toEqual(inventory.totals);
      expect(workflow()).toEqual(before);
    } finally {
      workspace.dispose();
    }
  },
  30_000,
);

it.each([
  {
    conflict: "a conflicting segment identity",
    other: { ...segment, sessionId: "other-planner-session", chargeUsd: "3" },
    runner: { sessionId: segment.sessionId, assignmentId: "runner-assignment" },
  },
  {
    conflict: "an overlapping interval",
    other: {
      ...segment,
      segmentId: "other-planner-segment",
      assignmentId: "other-planner-assignment",
      start: "2026-01-01T10:01:00Z",
      chargeUsd: "3",
    },
    runner: { sessionId: "runner-session", assignmentId: segment.assignmentId },
  },
])(
  "keeps $conflict quarantined after a later runner reservation",
  ({ other, runner }) => {
    // given: two disputed planning claims and an adjacent independent interval
    const workspace = cliWorkspace();
    try {
      const { compare, importInvoice, first, workflow } =
        comparisonFixture(workspace);
      const adjacent = {
        ...other,
        segmentId: independent.segmentId,
        start: independent.start,
        end: independent.end,
        chargeUsd: "4",
      };
      expect(importInvoice("first", [segment], "2").status).toBe("recorded");
      expect(importInvoice("second", [other, adjacent], "7").status).toBe(
        "recorded",
      );
      expect(compare()).toMatchObject({
        coverage: { quarantinedSegments: 2, observedSegments: 1 },
        totals: { chargeUsd: null, knownChargeUsd: "4" },
      });

      // when: a later verified runner receipt collides with only the first claim
      recordExecutionUsage(workspace, {
        runId: "first",
        planRef: first,
        ...runner,
        chargeUsd: "3",
      });
      const before = workflow();
      const local = workspace.cli(["report", "first"]);
      expect(local.code, local.stderr).toBe(0);
      expect(local.data).toMatchObject({
        teamTotalUsd: null,
        planningSpendUsd: null,
        executionSpendUsd: "3",
        knownExecutionSpendUsd: "3",
      });

      // then: both claims remain quarantined in either selection order
      for (const reverse of [false, true]) {
        const inventory = compare(reverse);
        expect.soft(inventory).toMatchObject({
          kind: "reported",
          comparison: { status: "inconclusive" },
          coverage: {
            quarantinedSegments: 2,
            observedSegments: 2,
            missingRuns: 0,
          },
          totals: { chargeUsd: null, knownChargeUsd: "7", role: null },
          team: reverse
            ? [
                { allInUsd: null, planningUsd: null, executionUsd: "0" },
                { allInUsd: null, planningUsd: null, executionUsd: "3" },
              ]
            : [
                { allInUsd: null, planningUsd: null, executionUsd: "3" },
                { allInUsd: null, planningUsd: null, executionUsd: "0" },
              ],
        });
        expect(inventory.segments).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              usage: expect.objectContaining({ chargeUsd: "4", role: 60_000 }),
            }),
            expect.objectContaining({
              usage: expect.objectContaining({ chargeUsd: "3", input: 20 }),
            }),
          ]),
        );
      }
      expect(workflow()).toEqual(before);
    } finally {
      workspace.dispose();
    }
  },
  30_000,
);

it("preserves adjacent nonoverlapping segments from the same planner session", () => {
  // given: the same session has two separately scoped segments that share an endpoint
  const workspace = cliWorkspace();
  try {
    const { compare, importInvoice } = comparisonFixture(workspace);
    expect(importInvoice("first", [segment], "2").status).toBe("recorded");
    expect(importInvoice("second", [independent], "1").status).toBe("recorded");

    // when: selecting both original bindings
    const inventory = compare();

    // then: each charge and timed interval remains independently visible
    expect(inventory).toMatchObject({
      kind: "reported",
      coverage: { expectedSegments: 2, observedSegments: 2, missingRuns: 0 },
      totals: { chargeUsd: "3", knownChargeUsd: "3", role: 180_000 },
      segments: [
        { usage: { chargeUsd: "2", role: 120_000 } },
        { usage: { chargeUsd: "1", role: 60_000 } },
      ],
      team: [
        { allInUsd: "2", planningUsd: "2" },
        { allInUsd: "1", planningUsd: "1" },
      ],
    });
    expect(inventory.segments[0].sessionId).toBe(
      inventory.segments[1].sessionId,
    );
    expect(inventory.segments[0].identity.segmentId).not.toBe(
      inventory.segments[1].identity.segmentId,
    );
  } finally {
    workspace.dispose();
  }
}, 30_000);

it("keeps a shared segment's unobserved charge unknown without doubling its observed time", () => {
  // given: the selected export verifies the interval for both bindings and omits the charge
  const workspace = cliWorkspace();
  try {
    const { compare, importInvoice } = comparisonFixture(workspace);
    const unpriced = { ...segment, chargeUsd: null };
    expect(importInvoice("first", [unpriced], null).status).toBe("recorded");
    expect(importInvoice("second", [unpriced], null).status).toBe("recorded");

    // when: comparing the two imported observations
    const inventory = compare();

    // then: a verified interval carries no implied or duplicate cost
    expect(inventory).toMatchObject({
      kind: "reported",
      coverage: { expectedSegments: 1, observedSegments: 1, missingRuns: 0 },
      totals: { chargeUsd: null, knownChargeUsd: null, role: 120_000 },
      segments: [{ usage: { chargeUsd: null, role: 120_000 } }],
    });
    expect(inventory.coverage).not.toHaveProperty("quarantinedSegments");
    for (const result of [inventory, compare(true)]) {
      expect(result.team).toMatchObject([
        { allInUsd: null, planningUsd: null, executionUsd: "0" },
        { allInUsd: null, planningUsd: null, executionUsd: "0" },
      ]);
      for (const { runId } of result.team)
        expect(result.runs).toContainEqual(
          expect.objectContaining({
            key: runId,
            chargeUsd: null,
            knownChargeUsd: null,
          }),
        );
    }
  } finally {
    workspace.dispose();
  }
}, 30_000);

it("retains a priced adjacent segment as a known partial when shared pricing is unavailable", () => {
  // given: both runs observed the same unpriced interval and one also observed a priced interval
  const workspace = cliWorkspace();
  try {
    const { compare, importInvoice } = comparisonFixture(workspace);
    const unpriced = { ...segment, chargeUsd: null, pricingSource: null };
    expect(importInvoice("first", [unpriced], null).status).toBe("recorded");
    expect(importInvoice("second", [unpriced, independent], null).status).toBe(
      "recorded",
    );

    // when: comparing the two scopes in either order
    for (const reverse of [false, true]) {
      const inventory = compare(reverse);

      // then: the independent charge stays known and both full subtotals stay unknown
      expect(inventory).toMatchObject({
        kind: "reported",
        coverage: { expectedSegments: 2, observedSegments: 2, missingRuns: 0 },
        totals: { chargeUsd: null, knownChargeUsd: "1", role: 180_000 },
        team: [
          { allInUsd: null, planningUsd: null, executionUsd: "0" },
          { allInUsd: null, planningUsd: null, executionUsd: "0" },
        ],
      });
      const second = inventory.team[reverse ? 0 : 1].runId;
      expect(inventory.runs).toContainEqual(
        expect.objectContaining({
          key: second,
          chargeUsd: null,
          knownChargeUsd: "1",
          role: 60_000,
        }),
      );
      expect(inventory.coverage).not.toHaveProperty("quarantinedSegments");
    }
  } finally {
    workspace.dispose();
  }
}, 30_000);

it("preserves concurrent segments in different sessions with distinct identities", () => {
  // given: two source exports observed work at the same time in different sessions
  const workspace = cliWorkspace();
  try {
    const { compare, importInvoice } = comparisonFixture(workspace);
    const concurrent = {
      ...segment,
      sessionId: "another-session",
      segmentId: "another-segment",
      assignmentId: "another-assignment",
      attemptId: "another-attempt",
      chargeUsd: "3",
    };
    expect(importInvoice("first", [segment], "2").status).toBe("recorded");
    expect(
      importInvoice("second", [concurrent], "3", "other-meter").status,
    ).toBe("recorded");

    // when: comparing the distinct independent work
    const inventory = compare();

    // then: simultaneous but distinct sessions retain their amounts and role time
    expect(inventory).toMatchObject({
      kind: "reported",
      coverage: { expectedSegments: 2, observedSegments: 2, missingRuns: 0 },
      totals: { chargeUsd: "5", knownChargeUsd: "5", role: 240_000 },
    });
    expect(inventory.segments[0].sessionId).not.toBe(
      inventory.segments[1].sessionId,
    );
    expect(compare(true).totals).toEqual(inventory.totals);
  } finally {
    workspace.dispose();
  }
}, 30_000);
