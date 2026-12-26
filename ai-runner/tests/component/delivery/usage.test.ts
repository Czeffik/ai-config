import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { withLocalRun } from "../../../src/infrastructure/processes/local-supervisor.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";

beforeAll(buildCli, 25_000);

it("imports private usage once and refuses foreign source, run and plan identities while stopped", () => {
  // given: an approved but unstarted run, a trusted selection and a synthetic provider export
  const fixture = cliWorkspace();
  try {
    const ref = approve(fixture, "task", fixture.draft());
    const source = { kind: "provider-export", id: "planner-meter" };
    const start = "2026-01-01T10:00:00Z";
    const end = "2026-01-01T10:02:00Z";
    const segment = {
      sessionId: "external-plan",
      segmentId: "external-segment",
      assignmentId: "external-assignment",
      attemptId: "external-attempt",
      start,
      end,
      pricingSource: "fixture-invoice",
    };
    const file = join(fixture.root, "charges.json");
    const binding = join(fixture.root, "binding.json");
    const importAttempt = (changes: Record<string, string> = {}) => {
      const row = {
        ...segment,
        runId: "task",
        approvedRef: ref,
        planningRevision: "1",
        chargeUsd: "2",
        observedAt: end,
        ...changes,
      };
      const raw = JSON.stringify({
        version: 1,
        source,
        rows: [row],
        totalUsd: "2",
      });
      writeFileSync(file, raw, { mode: 0o600 });
      const digest = createHash("sha256").update(raw).digest("hex");
      writeFileSync(
        binding,
        JSON.stringify({
          version: 1,
          runId: "task",
          planRef: ref,
          source: { ...source, digest },
          roster: {
            planning: "present",
            "plan-review": "absent",
            coordination: "absent",
            manual: "absent",
            setup: "absent",
          },
          segments: [{ ...segment, category: "planning" }],
        }),
        { mode: 0o600 },
      );
      return fixture.cli([
        "import-usage",
        "task",
        "--ref",
        ref,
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
    };
    const original = fixture.cli(["status", "task"]).data;
    const refs = fixture.git("show-ref");
    // when: altered evidence and an exact replay pass through the same admission route
    for (const invalid of [
      { runId: "other" },
      { approvedRef: "other" },
      { planningRevision: "2" },
    ])
      expect(importAttempt(invalid).stderr).toContain("[untrusted-evidence]");
    expect(fixture.cli(["report", "task"]).data.teamTotalUsd).toBeNull();
    expect(importAttempt().data).toMatchObject({
      kind: "imported",
      status: "recorded",
      segments: 1,
    });
    expect(importAttempt().data).toMatchObject({
      kind: "imported",
      status: "duplicate",
      segments: 1,
    });
    // then: exercise the private report without changing any workflow permission
    expect(fixture.cli(["report", "task"]).data).toMatchObject({
      planningSpendUsd: "2",
      executionSpendUsd: "0",
    });
    expect(fixture.cli(["status", "task"]).data).toEqual(original);
    expect(fixture.git("show-ref")).toBe(refs);
    const destination = join(fixture.root, "report.json");
    expect(
      fixture.cli(["export", "task", "--to", destination, "--authorize"]).code,
    ).toBe(0);
    expect(statSync(destination).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(destination, "utf8"))).toMatchObject({
      kind: "reported",
    });
  } finally {
    fixture.dispose();
  }
}, 30_000);

type InvoiceTiming = "before" | "replanned" | "draft" | "reviewed" | "after";

async function assertRevisionCoverage(timing: InvoiceTiming) {
  const fixture = cliWorkspace();
  try {
    const first = approve(fixture, "task", fixture.draft());
    const ingest = (
      ref: string,
      revision: string,
      category: "planning" | "plan-review",
      chargeUsd: string,
      roster: Record<string, string>,
      expectedCode = 0,
      rowRevision = revision,
    ) => {
      const identity = `${revision}-${category}`;
      const source = { kind: "provider-export", id: `invoice-${identity}` };
      const segment = {
        sessionId: `session-${identity}`,
        segmentId: `segment-${identity}`,
        assignmentId: `assignment-${identity}`,
        attemptId: `attempt-${identity}`,
        start: `2026-01-0${revision}T10:00:00Z`,
        end: `2026-01-0${revision}T10:02:00Z`,
        pricingSource: "fixture-invoice",
      };
      const file = join(fixture.root, "charges.json");
      const binding = join(fixture.root, "binding.json");
      const bill = JSON.stringify({
        version: 1,
        source,
        totalUsd: chargeUsd,
        rows: [
          {
            ...segment,
            runId: "task",
            approvedRef: ref,
            planningRevision: rowRevision,
            chargeUsd,
            observedAt: segment.end,
          },
        ],
      });
      const digest = createHash("sha256").update(bill).digest("hex");
      writeFileSync(file, bill, { mode: 0o600 });
      writeFileSync(
        binding,
        JSON.stringify({
          version: 1,
          runId: "task",
          planRef: ref,
          source: { ...source, digest },
          roster: {
            coordination: "absent",
            manual: "absent",
            setup: "absent",
            ...roster,
          },
          segments: [{ ...segment, category }],
        }),
        { mode: 0o600 },
      );
      const result = fixture.cli([
        "import-usage",
        "task",
        "--ref",
        ref,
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
      expect(result.code, result.stderr).toBe(expectedCode);
      return expectedCode === 0 ? result.data.status : result.stderr;
    };
    const report = () => fixture.cli(["report", "task"]).data;
    const historicalPlanning = () =>
      ingest(first, "1", "planning", "2", {
        planning: "present",
        "plan-review": "absent",
      });
    const checkPendingInvoice = (wrongRef: string, planStatus: string) => {
      const current = fixture.cli(["status", "task"]).data;
      expect(current).toMatchObject({
        phase: "planning",
        planStatus,
        sessionsStarted: 0,
      });
      const refs = fixture.git("show-ref");
      using db = openStorage(fixture.store, "read-only");
      const workflow = db.read((tx) => currentRun(tx, "task"));
      expect(report().teamTotalUsd).toBeNull();
      expect(historicalPlanning()).toBe("recorded");
      expect(ingest(wrongRef, "2", "planning", "2", {}, 1)).toContain(
        "[untrusted-evidence]",
      );
      expect(historicalPlanning()).toBe("duplicate");
      expect(report()).toMatchObject({
        teamTotalUsd: "2",
        planningSpendUsd: "2",
        executionSpendUsd: "0",
      });
      expect(db.read((tx) => currentRun(tx, "task"))).toEqual(workflow);
      expect(fixture.cli(["status", "task"]).data).toEqual(current);
      expect(fixture.git("show-ref")).toBe(refs);
    };
    if (timing === "before") {
      expect(historicalPlanning()).toBe("recorded");
      expect(report().teamTotalUsd).toBe("2");
      expect(ingest(first, "1", "plan-review", "1", {}, 1)).toContain(
        "[untrusted-evidence]",
      );
      expect(report().teamTotalUsd).toBe("2");
    }
    expect(
      fixture.cli([
        "replan",
        "task",
        "--ref",
        first,
        "--reason",
        "Update the requirement",
        "--authorize",
      ]).code,
    ).toBe(0);
    if (timing === "replanned")
      checkPendingInvoice("unapproved-plan", "invalidated");
    const draft = JSON.parse(fixture.draft());
    draft.plan.goal = "A replacement approved requirement";
    const saved = fixture.cli(
      ["save-plan", "task", "--ref", first, "--authorize"],
      JSON.stringify(draft),
    );
    expect(saved.code, saved.stderr).toBe(0);
    const second = saved.data.planRef as string;
    if (timing === "draft") checkPendingInvoice(second, "draft");
    const review = await withLocalRun(fixture.store, "task", (ports) =>
      ports.recordPlanReview({
        id: "replacement-review",
        runId: "task",
        planRef: second,
        author: fixture.operator,
        reviewer: "fixture-replacement-reviewer",
        passed: true,
      }),
    );
    expect(review).toEqual({ kind: "completed", value: "recorded" });
    expect(
      fixture.cli([
        "plan-review",
        "task",
        "--ref",
        second,
        "--receipt",
        "replacement-review",
        "--authorize",
      ]).code,
    ).toBe(0);
    if (timing === "reviewed") checkPendingInvoice(second, "reviewed");
    expect(
      fixture.cli(["approve", "task", "--ref", second, "--authorize"]).code,
    ).toBe(0);
    const status = fixture.cli(["status", "task"]).data;
    const refs = fixture.git("show-ref");
    expect(report().teamTotalUsd).toBeNull();

    const revisedReview = () =>
      ingest(second, "2", "plan-review", "1", {
        planning: "unknown",
        "plan-review": "present",
      });
    const revisedPlanning = () =>
      ingest(second, "2", "planning", "3", { planning: "present" });
    expect(revisedReview()).toBe("recorded");
    expect(report()).toMatchObject({
      teamTotalUsd: null,
      planningSpendUsd: null,
    });
    expect(revisedPlanning()).toBe("recorded");
    if (timing === "after") {
      expect(report().teamTotalUsd).toBeNull();
      expect(ingest(first, "1", "planning", "2", {}, 1, "2")).toContain(
        "[untrusted-evidence]",
      );
      expect(ingest("unapproved-plan", "1", "planning", "2", {}, 1)).toContain(
        "[untrusted-evidence]",
      );
      using db = openStorage(fixture.store, "existing");
      const prior = db.read((tx) => currentRun(tx, "task")!.state.history[0]!);
      const reviewId = prior.review!.receiptId;
      const review = db.read((tx) =>
        tx.get<object>("plan-review", [reviewId]),
      )!;
      db.write((tx) =>
        tx.put("plan-review", [reviewId], { ...review, planRef: second }),
      );
      expect(ingest(first, "1", "planning", "2", {}, 1)).toContain(
        "[untrusted-evidence]",
      );
      db.write((tx) => tx.put("plan-review", [reviewId], review));
      const approvalKey = ["task", prior.approval!.proofId];
      const approval = db.read((tx) =>
        tx.get<object>("plan-approval", approvalKey),
      )!;
      expect(db.write((tx) => tx.delete("plan-approval", approvalKey))).toBe(
        "recorded",
      );
      expect(ingest(first, "1", "planning", "2", {}, 1)).toContain(
        "[untrusted-evidence]",
      );
      expect(
        db.write((tx) => tx.insert("plan-approval", approvalKey, approval)),
      ).toBe("recorded");
      expect(historicalPlanning()).toBe("recorded");
    }
    expect(historicalPlanning()).toBe("duplicate");
    expect(report()).toMatchObject({
      teamTotalUsd: "6",
      planningSpendUsd: "6",
    });
    expect(revisedReview()).toBe("duplicate");
    expect(revisedPlanning()).toBe("duplicate");
    expect(report()).toMatchObject({
      teamTotalUsd: "6",
      planningSpendUsd: "6",
    });
    expect(fixture.cli(["status", "task"]).data).toEqual(status);
    expect(fixture.git("show-ref")).toBe(refs);
  } finally {
    fixture.dispose();
  }
}

it.each<InvoiceTiming>(["before", "replanned", "draft", "reviewed", "after"])(
  "requires planning coverage for each approved revision with historical usage imported at %s",
  assertRevisionCoverage,
  30_000,
);

it.each([
  ["0.5", "0.5", "exact receipt"],
  ["0.5000", "0.5", "exact receipt"],
  ["0.0000", "0", "exact receipt"],
  ["12345678.000000000001", "12345678.000000000001", "exact receipt"],
  ["0.5000", null, "different attempt"],
  ["0.5000", null, "different receipt"],
])(
  "reports an exact amount for SQLite charge %s as %s (%s)",
  (chargeUsd, expected, mismatch) => {
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      const assignment = {
        id: "billing-assignment",
        runId: "task",
        planRef: ref,
        repository: fixture.repository,
        attemptId: "billing-attempt",
        sessionId: "billing-session",
        role: "implementer",
        scope: { kind: "card", cardId: "card-1" },
        generation: 1,
        requested: { model: "fixture-code", effort: "low" },
      };
      const seg = "segment:billing-session";
      const evidence = {
        identity: {
          runId: assignment.runId,
          approvedRef: ref,
          scope: "card",
          scopeId: "card-1",
          role: assignment.role,
          assignmentId: assignment.id,
          attemptId:
            mismatch === "different attempt"
              ? "foreign-attempt"
              : assignment.attemptId,
          segmentId: seg,
        },
        mode: "cumulative",
        epoch: assignment.sessionId,
        receiptId: "execution-billing-receipt",
        sequence: 0,
        input: 20,
        cachedInput: 0,
        output: 4,
        reasoning: null,
        context: null,
        chargeUsd,
      };
      const recordedEvidence =
        mismatch === "different receipt"
          ? { ...evidence, chargeUsd: "0.5001" }
          : evidence;
      using db = openStorage(fixture.store, "existing");
      expect(
        db.write((tx) => {
          tx.insert("model-assignment", [assignment.attemptId], assignment);
          tx.insert("usage-inventory", [assignment.attemptId], {
            id: "billing-inventory",
            assignment,
            phase: "closed",
            segments: [
              {
                id: seg,
                sessionId: assignment.sessionId,
                evidenceId: evidence.receiptId,
                state: "observed",
              },
            ],
            observations: [evidence],
          });
          tx.insert(
            "usage-observation",
            [evidence.receiptId],
            recordedEvidence,
          );
          const run = currentRun(tx, "task")!;
          tx.put("run", ["task"], {
            ...run,
            spentUsd: chargeUsd,
            sessionsStarted: 1,
          });
        }),
      ).toBe("recorded");
      const report = fixture.cli(["report", "task"]);
      expect(report.code, report.stderr).toBe(0);
      expect(report.data).toMatchObject({
        executionSpendUsd: expected,
        knownExecutionSpendUsd: expected,
      });
      expect(
        db.read((tx) => tx.get("usage-observation", [evidence.receiptId])),
      ).toEqual(recordedEvidence);
    } finally {
      fixture.dispose();
    }
  },
  15_000,
);
