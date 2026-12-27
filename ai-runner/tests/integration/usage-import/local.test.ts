import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  importLocalUsage,
  projectTeamUsage,
  projectTeamUsageWithRows,
  type ImportedUsage,
  type OperatorUsageBinding,
} from "../../../src/infrastructure/usage-import/local.js";

const plan = { runId: "r", planningRevision: "4", approvedRef: "approved" };
const planner = {
  ...plan,
  category: "planning" as const,
  sessionId: "planner-session",
  segmentId: "planner-segment",
  attemptId: "planner-attempt",
  source: "provider-source",
  start: Date.UTC(2026, 11, 25),
  end: Date.UTC(2026, 11, 25, 0, 1),
};
const execution = {
  ...plan,
  category: "execution" as const,
  sessionId: "runner-session",
  segmentId: "runner-segment",
  attemptId: "runner-attempt",
  source: "runner",
  start: planner.end,
  end: planner.end + 60000,
};
const executionEntry = {
  ...execution,
  chargeUsd: "3",
  runnerReceiptId: "runner-receipt",
};
const source = { kind: "provider-export", id: planner.source };
const row = {
  ...plan,
  sessionId: planner.sessionId,
  segmentId: planner.segmentId,
  attemptId: planner.attemptId,
  assignmentId: "planner-assignment",
  start: new Date(planner.start).toISOString(),
  end: new Date(planner.end).toISOString(),
  pricingSource: "provider-invoice",
  chargeUsd: "2.00",
  observedAt: new Date(execution.end).toISOString(),
};
const report = {
  plan,
  runId: plan.runId,
  verifiedPlans: [plan],
  actorRoster: {
    planning: "present",
    "plan-review": "absent",
    coordination: "absent",
    setup: "absent",
    manual: "absent",
  } as const,
  allIn: { start: planner.start, end: execution.end },
  approvalToAcceptance: { start: execution.start, end: execution.end },
  inventory: [planner, execution],
};
const trustedExecution = {
  assignmentIds: ["runner-assignment"],
  entries: [executionEntry],
  execution: (entry: typeof executionEntry) =>
    entry.runnerReceiptId === executionEntry.runnerReceiptId &&
    entry.chargeUsd === executionEntry.chargeUsd,
};

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "runner-usage-"));
  const file = join(directory, "selected.json");
  const records = new Map<string, ImportedUsage>();
  const store = {
    async append(batch: readonly ImportedUsage[]) {
      if (
        batch.some(
          (entry) =>
            records.has(entry.segmentId) &&
            JSON.stringify(records.get(entry.segmentId)) !==
              JSON.stringify(entry),
        )
      )
        return "conflict" as const;
      const duplicate = batch.every((entry) => records.has(entry.segmentId));
      for (const entry of batch) records.set(entry.segmentId, entry);
      return duplicate ? ("duplicate" as const) : ("recorded" as const);
    },
  };
  return {
    directory,
    file,
    records,
    store,
    async prepare(data: unknown, override: Partial<OperatorUsageBinding> = {}) {
      const bytes = JSON.stringify(data);
      await writeFile(file, bytes, { mode: 0o600 });
      const binding: OperatorUsageBinding = {
        ...report,
        source: {
          kind: "provider-export",
          id: planner.source,
          digest: createHash("sha256").update(bytes).digest("hex"),
        },
        segments: [
          {
            segmentId: planner.segmentId,
            assignmentId: row.assignmentId,
            pricingSource: row.pricingSource,
          },
        ],
        executionAssignments: [execution.attemptId],
        ...override,
      };
      return {
        binding,
        authorize: (operator: string) =>
          operator === "owner" ? binding : null,
      };
    },
  };
}

it("reads only selected authoritative bytes and reconciles USD 2 of planning with USD 3 of execution across repeats", async () => {
  const f = await fixture();
  try {
    // given: a selected private evidence file and independently supplied operator binding and execution receipt
    const { binding, authorize } = await f.prepare({
      version: 1,
      source,
      rows: [row, row],
      totalUsd: "2",
    });
    // when: a role is refused and only the owner imports and retries after a new call
    expect(
      await importLocalUsage(
        { file: "/missing", operator: "role" },
        authorize,
        f.store,
      ),
    ).toEqual({ kind: "rejected", reason: "unauthorized" });
    expect(
      await importLocalUsage(
        { file: f.file, operator: "owner" },
        authorize,
        f.store,
      ),
    ).toEqual({ kind: "imported", status: "recorded", segments: 1 });
    expect(
      await importLocalUsage(
        { file: f.file, operator: "owner" },
        authorize,
        f.store,
      ),
    ).toEqual({ kind: "imported", status: "duplicate", segments: 1 });
    // then: trusted execution remains independently billed and the external segment counts once
    expect(f.records.size).toBe(1);
    expect(
      projectTeamUsage(binding, [...f.records.values()], trustedExecution),
    ).toMatchObject({
      kind: "reported",
      allInUsd: "5",
      planningUsd: "2",
      executionUsd: "3",
    });
    expect(projectTeamUsage(binding, [], trustedExecution)).toMatchObject({
      kind: "reported",
      allInUsd: null,
      planningUsd: null,
      executionUsd: "3",
    });
    expect(
      projectTeamUsage(
        {
          ...binding,
          actorRoster: { ...binding.actorRoster, coordination: "unknown" },
        },
        [...f.records.values()],
        trustedExecution,
      ),
    ).toMatchObject({ allInUsd: null, executionUsd: "3" });
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

it("refuses tampering, role-authored and overlapping evidence, bad totals, and conflicting repeats", async () => {
  const f = await fixture();
  try {
    // given: an explicit import request and multiple forms of untrusted fixture data
    const command = { file: f.file, operator: "owner" };
    for (const data of [
      {
        version: 1,
        source: { ...source, kind: "role-report" },
        rows: [row],
        totalUsd: "2",
      },
      {
        version: 1,
        source,
        rows: [{ ...row, approvedRef: "wrong" }],
        totalUsd: "2",
      },
      {
        version: 1,
        source,
        rows: [{ ...row, sessionId: execution.sessionId }],
        totalUsd: "2",
      },
      {
        version: 1,
        source,
        rows: [{ ...row, rawSession: { token: "SECRET_BODY" } }],
        totalUsd: "2",
      },
      { version: 1, source, rows: [row], totalUsd: "3" },
      {
        version: 1,
        source,
        rows: [row, { ...row, chargeUsd: "4" }],
        totalUsd: "2",
      },
    ]) {
      const { authorize } = await f.prepare(data);
      // when and then: the import rejects these inputs before any storage effect
      expect(await importLocalUsage(command, authorize, f.store)).toMatchObject(
        { kind: "rejected" },
      );
      expect(f.records.size).toBe(0);
    }
    const { authorize } = await f.prepare({
      version: 1,
      source,
      rows: [row],
      totalUsd: "2",
    });
    await writeFile(f.file, "{}");
    expect(await importLocalUsage(command, authorize, f.store)).toEqual({
      kind: "rejected",
      reason: "digest-mismatch",
    });
    const verified = await f.prepare({
      version: 1,
      source,
      rows: [row],
      totalUsd: "2",
    });
    const alias = join(f.directory, "alias.json");
    await symlink(f.file, alias);
    expect(
      await importLocalUsage(
        { ...command, file: alias },
        verified.authorize,
        f.store,
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(
      await importLocalUsage(command, verified.authorize, f.store),
    ).toMatchObject({ kind: "imported" });
    const changed = await f.prepare({
      version: 1,
      source,
      rows: [{ ...row, chargeUsd: "4" }],
      totalUsd: "4",
    });
    expect(await importLocalUsage(command, changed.authorize, f.store)).toEqual(
      { kind: "rejected", reason: "conflict" },
    );
    expect(f.records.size).toBe(1);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

it("preserves execution-only charges when the pricing source cannot be independently verified", async () => {
  const f = await fixture();
  try {
    // given: trusted linked bytes with an unsupported pricing source
    const { binding, authorize } = await f.prepare({
      version: 1,
      source,
      rows: [{ ...row, pricingSource: "unverified-price" }],
      totalUsd: "2",
    });
    // when: the owner imports it and projects receipts
    expect(
      await importLocalUsage(
        { file: f.file, operator: "owner" },
        authorize,
        f.store,
      ),
    ).toMatchObject({ kind: "imported" });
    // then: the source total confers no authority to price the segment
    expect(
      projectTeamUsage(binding, [...f.records.values()], trustedExecution),
    ).toMatchObject({ allInUsd: null, planningUsd: null, executionUsd: "3" });
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

it("validates an external session against independently declared execution identifiers before storage", async () => {
  const f = await fixture();
  try {
    // given: trusted source bytes whose assignment is already reserved for execution
    const { authorize } = await f.prepare(
      { version: 1, source, rows: [row], totalUsd: "2" },
      { executionAssignments: [row.assignmentId] },
    );

    // when: an otherwise authorized owner selects those exact bytes
    const outcome = await importLocalUsage(
      { file: f.file, operator: "owner" },
      authorize,
      f.store,
    );

    // then: conflicting linkage is rejected before persistence
    expect(outcome).toEqual({ kind: "rejected", reason: "invalid-evidence" });
    expect(f.records.size).toBe(0);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

it("keeps the all-in total unknown for expected actors without a session identity", async () => {
  // given: runner receipts and a confirmed expectation of planning and plan review
  const team = {
    ...report,
    runId: plan.runId,
    verifiedPlans: [plan],
    inventory: [execution],
    actorRoster: {
      ...report.actorRoster,
      planning: "present",
      "plan-review": "present",
    } as const,
  };

  // when: observation has yet to supply any external session identity
  const projected = projectTeamUsage(team, [], trustedExecution);

  // then: execution is known while the missing actor cost is unavailable
  expect(projected).toMatchObject({
    kind: "reported",
    allInUsd: null,
    planningUsd: null,
    executionUsd: "3",
  });
  expect(
    projectTeamUsage(
      {
        ...team,
        actorRoster: { ...team.actorRoster, coordination: "present" },
      },
      [],
      trustedExecution,
    ),
  ).toMatchObject({
    kind: "reported",
    allInUsd: null,
    coordinationUsd: null,
    executionUsd: "3",
  });
});

it("joins a separately bound planning revision to the verified successor's execution", async () => {
  const f = await fixture();
  try {
    // given: a predecessor revision bound independently in the same run's verified history
    const predecessor = {
      ...plan,
      planningRevision: "1",
      approvedRef: "predecessor",
    };
    const previousPlanner = { ...planner, ...predecessor };
    const team = {
      ...report,
      runId: plan.runId,
      verifiedPlans: [predecessor, plan],
      inventory: [previousPlanner, execution],
    };
    const { authorize } = await f.prepare(
      { version: 1, source, rows: [{ ...row, ...predecessor }], totalUsd: "2" },
      { ...team, plan: predecessor },
    );

    // when: the operator imports that exact predecessor session and reports the verified run
    expect(
      await importLocalUsage(
        { file: f.file, operator: "owner" },
        authorize,
        f.store,
      ),
    ).toMatchObject({ kind: "imported" });

    // then: both revisions contribute once, contingent on the verified history
    expect(
      projectTeamUsage(team, [...f.records.values()], trustedExecution),
    ).toMatchObject({
      kind: "reported",
      allInUsd: "5",
      planningUsd: "2",
      executionUsd: "3",
    });
    expect(
      projectTeamUsage(
        { ...team, verifiedPlans: [plan] },
        [...f.records.values()],
        trustedExecution,
      ),
    ).toMatchObject({ kind: "rejected" });
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

it("requires explicit verified actor roster evidence before reporting an all-in total or an absence", () => {
  // given: an execution session and no trusted roster for external actors
  const { actorRoster: _unavailable, ...noRoster } = report;
  const runnersOnly = { ...noRoster, inventory: [execution] };

  // when and then: the independent execution subtotal is all that can be established
  expect(projectTeamUsage(runnersOnly, [], trustedExecution)).toMatchObject({
    kind: "reported",
    allInUsd: null,
    planningUsd: null,
    coordinationUsd: null,
    executionUsd: "3",
  });
  const actorRoster = { ...report.actorRoster, planning: "absent" as const };
  expect(
    projectTeamUsage({ ...runnersOnly, actorRoster }, [], trustedExecution),
  ).toMatchObject({
    kind: "reported",
    allInUsd: "3",
    planningUsd: "0",
    coordinationUsd: "0",
    executionUsd: "3",
  });
});

it("retains real execution charges when a later runner receipt collides with formerly imported planning identifiers", async () => {
  const f = await fixture();
  try {
    // given: the planner was legitimately imported before execution existed
    const { binding, authorize } = await f.prepare(
      { version: 1, source, rows: [row], totalUsd: "2" },
      { inventory: [planner] },
    );
    expect(
      await importLocalUsage(
        { file: f.file, operator: "owner" },
        authorize,
        f.store,
      ),
    ).toMatchObject({ kind: "imported" });

    // when: a later durable execution uses those same identifiers in an adjacent interval
    const overlapping = {
      ...executionEntry,
      sessionId: planner.sessionId,
      attemptId: planner.attemptId,
    };
    const {
      runnerReceiptId: _receipt,
      chargeUsd: _amount,
      ...declaration
    } = overlapping;
    const projected = projectTeamUsageWithRows(
      { ...binding, inventory: [planner, declaration] },
      [...f.records.values()],
      {
        assignmentIds: ["runner-assignment"],
        entries: [overlapping],
        execution: (entry) => isDeepStrictEqual(entry, overlapping),
      },
    );

    // then: only verified execution is billed and uncertainty stays visible
    expect(projected.external).toEqual([]);
    expect(projected.declaredExternal).toEqual([]);
    expect(projected.quarantinedExternal).toEqual([planner]);
    expect(projected.summary).toMatchObject({
      kind: "reported",
      allInUsd: null,
      planningUsd: null,
      executionUsd: "3",
    });
    expect(
      projectTeamUsage(
        { ...binding, inventory: [planner, execution] },
        [...f.records.values()],
        { ...trustedExecution, assignmentIds: [row.assignmentId] },
      ),
    ).toMatchObject({
      kind: "reported",
      allInUsd: null,
      planningUsd: null,
      executionUsd: "3",
    });
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

it("keeps externally priced planning out of the verified execution receipt channel", () => {
  // given: an expected planning session and a valid independently verified USD 3 runner receipt
  const planningFromExecution = {
    ...planner,
    chargeUsd: "2",
    runnerReceiptId: null,
  };
  const mixed = {
    ...trustedExecution,
    entries: [
      ...trustedExecution.entries,
      planningFromExecution,
      {
        ...executionEntry,
        runnerReceiptId: "unverified-receipt",
        chargeUsd: "9",
      },
    ],
  } as unknown as typeof trustedExecution;

  // when: the execution channel also supplies a fully shaped planning observation
  const reported = projectTeamUsage(report, [], mixed);

  // then: planning requires an operator-bound import and execution remains verifiable
  expect(reported).toMatchObject({
    kind: "reported",
    allInUsd: null,
    planningUsd: null,
    executionUsd: "3",
  });
});

it("keeps a partial execution charge when its verified receipt is missing from the expected inventory", () => {
  // given: receipt authority verifies a real USD 3 charge but the roster omits it
  const omitted = { ...report, inventory: [planner] };

  // when and then: the full amount is unknown, with USD 3 independently observed
  expect(projectTeamUsage(omitted, [], trustedExecution)).toMatchObject({
    kind: "reported",
    allInUsd: null,
    executionUsd: null,
    knownExecutionUsd: "3",
  });

  // and: a legitimately empty execution inventory can still report zero
  expect(
    projectTeamUsage(omitted, [], { ...trustedExecution, entries: [] }),
  ).toMatchObject({
    kind: "reported",
    executionUsd: "0",
    knownExecutionUsd: null,
  });
});

it("excludes a verified unstarted segment from billing while reserving its runner identities", async () => {
  const f = await fixture();
  try {
    // given: an invoice imported before the runner reserved its session and attempt
    const { binding, authorize } = await f.prepare(
      { version: 1, source, rows: [row], totalUsd: "2" },
      { inventory: [planner] },
    );
    expect(
      await importLocalUsage(
        { file: f.file, operator: "owner" },
        authorize,
        f.store,
      ),
    ).toMatchObject({ kind: "imported" });
    const absent = {
      ...execution,
      segmentId: "unstarted-segment",
      sessionId: planner.sessionId,
      attemptId: planner.attemptId,
    };
    const verified = {
      ...trustedExecution,
      verifiedUnstartedSegments: [absent.segmentId],
    };

    // when: the runner verifies that its overlapping reservation never launched
    const result = projectTeamUsageWithRows(
      { ...binding, inventory: [planner, execution, absent] },
      [...f.records.values()],
      verified,
    );

    // then: the priced runner session is covered and the overlap remains quarantined
    expect(result.summary).toMatchObject({
      kind: "reported",
      executionUsd: "3",
      knownExecutionUsd: "3",
      allInUsd: null,
      planningUsd: null,
    });
    expect(result.external).toEqual([]);
    expect(result.declaredExternal).toEqual([]);
    expect(result.quarantinedExternal).toEqual([planner]);

    // and: a disputed declaration must still have a valid interval
    const invalid = { ...planner, end: planner.start };
    const rejected = projectTeamUsageWithRows(
      { ...binding, inventory: [invalid, execution, absent] },
      [...f.records.values()].map((entry) => ({ ...entry, end: invalid.end })),
      verified,
    );
    expect(rejected.summary.kind).toBe("rejected");
    expect(rejected.quarantinedExternal).toEqual([]);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});
