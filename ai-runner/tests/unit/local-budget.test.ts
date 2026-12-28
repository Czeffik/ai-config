import { describe, expect, it } from "vitest";
import {
  previewLocalBudget,
  reconcileLocalAttempts,
} from "../../src/domain/local-budget.js";
import { deliverLocal, type Ports } from "../../src/domain/local.js";
import {
  analysis,
  author,
  cleanReview,
  draft,
  failing,
  existingTest,
  implementation,
  localFixture,
  plan,
  requirement,
  source,
  tests,
} from "./local-fixture.js";
import {
  finding,
  integrity,
  reply,
  report,
  reviewed,
  walletSource,
  walletStarter,
  walletTest,
} from "./local-review-fixture.js";

const oneTask = {
  ...plan,
  tasks: [{ ...plan.tasks[0]!, files: [source, ...plan.tasks[1]!.files] }],
};
const change = {
  ...implementation,
  edits: [...implementation.edits, ...tests.edits],
};
const initial = [analysis, draft(oneTask), cleanReview, change, cleanReview];
const corrected = (responses: readonly object[]) => ({
  ...author,
  summary: "Revise current evidence.",
  edits: [
    { path: source, content: "class Orders { int lookup() { return 7; } }" },
  ],
  responses,
});
const cleanEffects = [
  "analyst",
  "planner",
  "planReviewer",
  "approve",
  "implementer",
  "apply",
  "check",
  "codeReviewer",
];

function runBudget(
  steps: readonly unknown[],
  limits?: unknown,
  setup?: Parameters<typeof localFixture>[1],
) {
  const fixture = localFixture(steps, setup);
  return {
    ...fixture,
    result: deliverLocal(requirement, fixture.ports, { limits }),
  };
}

describe("local budget limits", () => {
  it("reports the default ceiling and next role without dispatch", () => {
    // given: implicit local limits and an empty invocation
    // when: requesting a budget preview
    // then: the derived ceiling and eligible analyst are visible
    expect(previewLocalBudget()).toMatchObject({
      maximumCalls: 14,
      starts: 0,
      nextRole: "analyst",
      elapsedSeconds: null,
      origins: {
        planRevisions: "default",
        codeCorrections: "default",
        maxCalls: "derived",
        maxElapsedSeconds: "absent",
      },
    });
  });

  it("caps the independent maxima and does not expand the structural bound", () => {
    // given: the independently configurable plan and code allowances
    // when: previewing explicit and derived ceilings
    // then: a higher call setting never enlarges the structural bound
    expect(
      previewLocalBudget({ planRevisions: 3, codeCorrections: 4, maxCalls: 22 })
        ?.maximumCalls,
    ).toBe(22);
    expect(previewLocalBudget({ maxCalls: 22 })?.maximumCalls).toBe(14);
    expect(
      previewLocalBudget({ planRevisions: 3, codeCorrections: 0 })
        ?.maximumCalls,
    ).toBe(14);
    expect(
      previewLocalBudget({ planRevisions: 0, codeCorrections: 4 })
        ?.maximumCalls,
    ).toBe(16);
    expect(
      previewLocalBudget({ maxElapsedSeconds: Number.MAX_SAFE_INTEGER }),
    ).not.toBeNull();
  });

  it.each([
    null,
    [],
    new Date(0),
    Object.create({ maxCalls: 9 }),
    { maxCalls: undefined },
    { [Symbol("unknown")]: 0 },
    false,
    "0",
    { other: 1 },
    { planRevisions: "1" },
    { planRevisions: true },
    { planRevisions: null },
    { planRevisions: 4 },
    { codeCorrections: 5 },
    { codeCorrections: -1 },
    { maxCalls: 23 },
    { maxCalls: 0.1 },
    { maxElapsedSeconds: Infinity },
    { maxElapsedSeconds: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects %j before repository effects", async (limits) => {
    // given: an invalid limits input and a repository that must stay unread
    const fixture = localFixture([]);
    // when: invoking delivery with the invalid limits
    const result = await deliverLocal(
      requirement,
      {
        ...fixture.ports,
        read: () => {
          throw Error("Read is forbidden");
        },
      },
      { limits },
    );
    // then: validation fails before any repository or role effect
    expect(result.kind).toBe("stopped");
    expect(result.summary).toContain("limits");
    expect(previewLocalBudget(limits)).toBeNull();
    expect(fixture.effects).toEqual([]);
  });

  it("can finish both initial checks and reviews with all revision allowances at zero", async () => {
    // given: a clean one-task plan with no revision or correction allowance
    // when: delivering the initial candidate
    const fixture = runBudget(initial, {
      planRevisions: 0,
      codeCorrections: 0,
    });
    // then: both independent reviews fit in five starts
    expect(await fixture.result).toMatchObject({
      kind: "ready",
      budget: {
        starts: 5,
        maximumCalls: 5,
        planRevisions: 0,
        codeCorrections: 0,
      },
    });
    expect(fixture.effects).toEqual(cleanEffects);
  });

  it.each([0, 1, 2])(
    "keeps all starts available when %i cannot fund initial planning",
    async (maxCalls) => {
      // given: a cap below the three initial planning starts
      // when: starting delivery
      const fixture = runBudget(initial, { maxCalls });
      // then: admission leaves the full cap unspent
      expect(await fixture.result).toMatchObject({
        kind: "stopped",
        budget: { starts: 0, reasons: ["call-limit"] },
      });
      expect(fixture.effects).toEqual([]);
    },
  );

  it.each([4, 5])(
    "funds the initial implementation and code review together at cap %i",
    async (maxCalls) => {
      // given: a cap with or without room for the first implementation and review
      // when: starting one-task delivery
      const fixture = runBudget(initial, { maxCalls });
      // then: the initial pair is funded together
      expect(await fixture.result).toMatchObject({
        kind: maxCalls === 5 ? "ready" : "stopped",
        budget: { starts: maxCalls === 5 ? 5 : 3 },
      });
      expect(fixture.effects).toEqual(
        maxCalls === 5 ? cleanEffects : cleanEffects.slice(0, 3),
      );
    },
  );

  it.each([7, 8])(
    "funds four initial tasks and code review together at cap %i",
    async (maxCalls) => {
      // given: four tasks and a cap near the implementation boundary
      const tasks = [
        source,
        "src/Query.java",
        "src/Result.java",
        "test/QueryTest.java",
      ].map((path, index) => ({
        id: `step-${index}`,
        summary: `Write ${path}`,
        files: [path],
        contextFiles: [],
        dependsOn: [],
      }));
      const edits = tasks.map(({ files: [path] }) => ({
        ...author,
        summary: "Implement task.",
        edits: [
          {
            path,
            content: `class ${path!.split("/")[1]!.slice(0, -5)} { int result = 1; }`,
          },
        ],
      }));
      // when: starting delivery with the reviewed tasks
      const fixture = runBudget(
        [
          analysis,
          draft({ ...plan, tasks }),
          cleanReview,
          ...edits,
          cleanReview,
        ],
        { maxCalls },
      );
      const result = await fixture.result;
      // then: either all four edits and review fit or no edit occurs
      expect(result).toMatchObject({
        kind: maxCalls === 8 ? "ready" : "stopped",
        budget: { starts: maxCalls === 8 ? 8 : 3, maximumCalls: maxCalls },
      });
      expect(fixture.batches).toHaveLength(maxCalls === 8 ? 4 : 0);
    },
  );

  it.each([6, 7])(
    "requires two calls before correction at cap %i",
    async (maxCalls) => {
      // given: an independently identified code blocker and a cap near the correction boundary
      // when: delivering the candidate and considering a correction
      const fixture = runBudget(
        [
          ...initial.slice(0, -1),
          report([integrity]),
          corrected([reply(integrity.id)]),
          report([], { rechecks: [reviewed(integrity.id)] }),
        ],
        { maxCalls },
      );
      const result = await fixture.result;
      // then: a spare single call cannot start the correction
      expect(result).toMatchObject({
        kind: maxCalls === 7 ? "ready" : "stopped",
        budget: { starts: maxCalls === 7 ? 7 : 5 },
      });
      if (maxCalls === 6)
        expect(result.budget?.reasons).toContain("call-limit");
      expect(fixture.effects).toEqual(
        maxCalls === 7
          ? [...cleanEffects, "corrector", "apply", "check", "codeReviewer"]
          : cleanEffects,
      );
    },
  );

  it.each([4, 5])(
    "requires two calls before the planner revises at cap %i",
    async (maxCalls) => {
      // given: an independently identified plan blocker and a cap near the revision boundary
      const missingCase = { ...integrity, milestone: "plan" };
      // when: reviewing the plan and considering a revision
      const fixture = runBudget(
        [
          analysis,
          draft(oneTask),
          report([missingCase]),
          draft(
            { ...oneTask, solution: "Handle a failed staged write." },
            { responses: [reply(missingCase.id)] },
          ),
          report([], { rechecks: [reviewed(missingCase.id)] }),
        ],
        { maxCalls },
      );
      // then: a spare single call cannot start the revision
      expect(await fixture.result).toMatchObject({
        kind: "stopped",
        budget: {
          starts: maxCalls === 5 ? 5 : 3,
          reasons: expect.arrayContaining(["call-limit"]),
        },
      });
      expect(fixture.effects).toEqual(
        maxCalls === 5
          ? ["analyst", "planner", "planReviewer", "planner", "planReviewer"]
          : cleanEffects.slice(0, 3),
      );
    },
  );
});

describe("elapsed time and attempt accounting", () => {
  it("spends no start when the initial invocation has already reached its deadline", async () => {
    // given: an invocation clock already at the deadline
    const fixture = localFixture(initial);
    // when: starting delivery with the observed elapsed time
    const result = await deliverLocal(requirement, fixture.ports, {
      limits: { maxElapsedSeconds: 1 },
      nowMs: () => 1_000,
      startedAtMs: 0,
    });
    // then: admission denies even the analyst
    expect(result.budget).toMatchObject({
      starts: 0,
      reasons: ["elapsed-limit"],
      elapsedSeconds: 1,
    });
    expect(fixture.effects).toEqual([]);
  });

  it("counts approval wait and stops before implementation exactly at the deadline", async () => {
    // given: an approval wait ending exactly at the launch deadline
    const fixture = localFixture(initial);
    let now = 0;
    // when: delivering the reviewed plan
    const result = await deliverLocal(
      requirement,
      {
        ...fixture.ports,
        approve: async (candidate) => {
          now = 1_000;
          return fixture.ports.approve(candidate);
        },
      },
      { limits: { maxElapsedSeconds: 1 }, nowMs: () => now },
    );
    // then: elapsed and approval wait both reflect the wait before implementation
    expect(result.budget).toMatchObject({
      starts: 3,
      reasons: expect.arrayContaining(["elapsed-limit"]),
      elapsedSeconds: 1,
      approvalWaitSeconds: 1,
    });
    expect(fixture.effects).toEqual(cleanEffects.slice(0, 4));
  });

  it.each([1_000, 1_001])(
    "cancels a reservation when preparation reaches %i ms",
    async (nowAfterPreparation) => {
      // given: a provisional role just inside the deadline
      const fixture = localFixture(initial);
      let now = 999;
      const launchRole: NonNullable<Ports["launchRole"]> = async (
        request,
        boundary,
      ) => {
        expect(boundary.budget.starts).toBe(0);
        expect(boundary.budget.reservation?.attemptId).toBe(
          "analyst.repository",
        );
        now = nowAfterPreparation;
        expect(boundary.admit()).toMatchObject({ kind: "denied" });
        expect(boundary.admit()).toMatchObject({ kind: "denied" });
        expect(request.role).toBe("analyst");
        return { kind: "not-started" };
      };
      // when: advancing the clock during preparation and trying admission
      const result = await deliverLocal(
        requirement,
        { ...fixture.ports, launchRole },
        { limits: { maxElapsedSeconds: 1 }, nowMs: () => now, startedAtMs: 0 },
      );
      // then: the expiry leaves no counted start or role execution
      expect(result.budget).toMatchObject({
        starts: 0,
        reasons: ["elapsed-limit"],
        reservation: null,
      });
      expect(result.attempts).toMatchObject([
        {
          attemptId: "analyst.repository",
          status: "not-started",
          usageKnown: null,
        },
      ]);
      expect(fixture.effects).toEqual([]);
    },
  );

  it("records proven pre-launch failure separately from an uncertain dispatch", async () => {
    // given: one known pre-launch failure and one possible dispatch
    const fixture = localFixture(initial);
    // when: delivering through each failure port
    const cancelled = await deliverLocal(requirement, {
      ...fixture.ports,
      launchRole: async () => ({ kind: "not-started" }),
    });
    const uncertain = await deliverLocal(requirement, {
      ...fixture.ports,
      launchRole: async (_request, boundary) => {
        expect(boundary.admit().kind).toBe("admitted");
        expect(boundary.admit().kind).toBe("denied");
        throw Error("Lost process outcome");
      },
    });
    // then: only the possible dispatch consumes a start
    expect(cancelled.budget).toMatchObject({
      starts: 0,
      reasons: ["pre-launch-failure"],
    });
    expect(uncertain.budget).toMatchObject({
      starts: 1,
      reasons: ["technical-uncertainty", "missing-usage"],
    });
    expect(uncertain.attempts).toMatchObject([
      { status: "failed", usageKnown: false },
    ]);
    expect(fixture.effects).toEqual([]);
  });

  it("counts no start after an admitted dispatch with proof that no process ran", async () => {
    // given: an adapter that can prove the admitted process never ran
    const fixture = localFixture(initial);
    // when: attempting dispatch and returning the proof
    const result = await deliverLocal(requirement, {
      ...fixture.ports,
      launchRole: async (_request, boundary) => {
        expect(boundary.admit().kind).toBe("admitted");
        return { kind: "not-started" };
      },
    });
    // then: the cancelled reservation contributes zero starts
    expect(result.budget).toMatchObject({
      starts: 0,
      reasons: ["pre-launch-failure"],
    });
    expect(result.attempts).toMatchObject([
      { status: "not-started", usageKnown: null },
    ]);
    expect(fixture.effects).toEqual([]);
  });

  it("completes local verification after the last edit even if review admission expires", async () => {
    // given: an applied edit whose check finishes at the deadline
    const fixture = localFixture(initial);
    let now = 0;
    // when: checking before the first code review
    const result = await deliverLocal(
      requirement,
      {
        ...fixture.ports,
        check: () => {
          now = 1_000;
          return fixture.ports.check();
        },
      },
      { nowMs: () => now, limits: { maxElapsedSeconds: 1 } },
    );
    // then: the check is preserved and the independent review is outstanding
    expect(result).toMatchObject({
      kind: "stopped",
      currentCandidateRef: expect.any(String),
      lastVerifiedCandidateRef: null,
      budget: {
        starts: 4,
        outstandingRole: "codeReviewer",
        reasons: expect.arrayContaining(["elapsed-limit"]),
      },
    });
    expect(result.checks).toHaveLength(1);
    expect(fixture.effects).toEqual(cleanEffects.slice(0, -1));
  });

  it("keeps a completed in-flight review even if the deadline passes", async () => {
    // given: a code review admitted before the deadline and completed after it
    const fixture = localFixture(initial);
    let now = 0;
    // when: waiting for the admitted review
    const result = await deliverLocal(
      requirement,
      {
        ...fixture.ports,
        ask: async (request) => {
          if (request.role === "codeReviewer") now = 1_000;
          return fixture.ports.ask(request);
        },
      },
      { nowMs: () => now, limits: { maxElapsedSeconds: 1 } },
    );
    // then: completed review evidence still establishes readiness
    expect(result).toMatchObject({
      kind: "ready",
      budget: { starts: 5, elapsedSeconds: 1 },
    });
    expect(fixture.effects).toEqual(cleanEffects);
  });

  it("keeps known usage subtotals and never restores capacity for missing observations", async () => {
    // given: four role observations with counters and one with missing usage
    const fixture = localFixture(initial);
    // when: accounting for completed launches
    const result = await deliverLocal(requirement, {
      ...fixture.ports,
      launchRole: async (request, boundary) => {
        expect(boundary.admit().kind).toBe("admitted");
        return {
          kind: "completed",
          output: await fixture.ports.ask(request),
          usage:
            request.role === "planner"
              ? null
              : { inputTokens: 10, outputTokens: 5 },
        };
      },
    });
    // then: known subtotals survive without restoring a start
    expect(result).toMatchObject({
      kind: "ready",
      budget: {
        starts: 5,
        reasons: ["missing-usage"],
        usage: {
          known: { inputTokens: 40, outputTokens: 20 },
          total: { inputTokens: null, outputTokens: null },
        },
      },
    });
  });

  it("deduplicates replay and keeps a distinct retry start after an uncertain launch", () => {
    // given: a failed attempt, a replay and a distinct invocation
    const original = {
      runId: "run-1",
      attemptId: "a1",
      role: "planner",
      status: "failed",
      usageKnown: false,
    } as const;
    const originalRun = { ...original, status: "completed" as const };
    const retry = { ...originalRun, runId: "run-2" };
    // when: reconciling identical and conflicting observations
    // then: the replay counts once and conflicting status is refused
    expect(
      reconcileLocalAttempts([original, { ...original }, retry]),
    ).toMatchObject({ kind: "accepted", starts: 2 });
    expect(reconcileLocalAttempts([original, originalRun])).toEqual({
      kind: "conflict",
    });
    expect(reconcileLocalAttempts([{ ...original, attemptId: "" }])).toEqual({
      kind: "conflict",
    });
  });
});

describe("bounded reviews preserve independent progress and all stop facts", () => {
  it.each(["plan", "code"] as const)(
    "stops on an unchanged %s obligation even with a new blocker and headroom",
    async (phase) => {
      // given: a repeated material obligation alongside a new blocker
      const first = {
        ...integrity,
        milestone: phase === "plan" ? "plan" : "inspection",
      };
      const repeated = {
        ...first,
        issue: "Staging can leave the journal changed.",
        fix: "Do not publish partial results.",
      };
      const added = {
        ...first,
        id: "refund",
        duplicateKey: "refund",
        issue: "Refund exceeds original debit.",
      };
      const recheck = report([repeated, added], {
        rechecks: [reviewed(first.id, "open")],
      });
      const steps =
        phase === "plan"
          ? [
              analysis,
              draft(oneTask),
              report([first]),
              draft(
                { ...oneTask, solution: "Document a different class name." },
                { responses: [reply(first.id)] },
              ),
              recheck,
            ]
          : [
              ...initial.slice(0, -1),
              report([first]),
              corrected([reply(first.id)]),
              recheck,
            ];
      // when: reviewing the changed plan or candidate
      const fixture = runBudget(steps, {
        planRevisions: 3,
        codeCorrections: 4,
      });
      // then: both obligations are reported and only the funded pair runs
      expect(await fixture.result).toMatchObject({
        kind: "stopped",
        budget: {
          starts: phase === "plan" ? 5 : 7,
          reasons: expect.arrayContaining(["unchanged-finding", "new-blocker"]),
          unchanged: [first.id],
          newBlockers: [added.id],
        },
      });
      expect(fixture.requests.at(-1)?.role).toBe(
        phase === "plan" ? "planReviewer" : "codeReviewer",
      );
    },
  );

  it("retains the unresolved required check and avoids an unchanged correction loop", async () => {
    // given: the same failing assertion on two checked candidates
    // when: reviewing the candidate after one correction
    const fixture = runBudget(
      [...initial, corrected([]), cleanReview],
      { codeCorrections: 4 },
      { checks: [failing, failing] },
    );
    // then: the unchanged failure prevents another correction
    expect(await fixture.result).toMatchObject({
      kind: "stopped",
      budget: {
        starts: 7,
        reasons: expect.arrayContaining(["check-failure", "unchanged-finding"]),
        outstandingCheck: { output: failing.output },
      },
    });
    expect(fixture.effects).toEqual([
      ...cleanEffects,
      "corrector",
      "apply",
      "check",
      "codeReviewer",
    ]);
  });

  it("spends only the author start for a valid nonmaterial zero-edit response", async () => {
    // given: a passing reviewed candidate with a nonmaterial open comment
    const response = {
      ...author,
      summary: "Evidence already captured.",
      edits: [],
      responses: [reply(finding.id, "declined")],
    };
    // when: returning exact contrary evidence without editing
    const fixture = runBudget(
      [...initial.slice(0, -1), report([finding]), response],
      { maxCalls: 7 },
    );
    // then: the correction uses only the author slot
    expect(await fixture.result).toMatchObject({
      kind: "ready",
      budget: { starts: 6, reservation: null, codeCorrections: 1 },
    });
    expect(fixture.effects).toEqual([...cleanEffects, "corrector"]);
  });

  it("gives an owner decision precedence over an exhausted code allowance", async () => {
    // given: a material owner question at an exhausted call and phase ceiling
    // when: considering the next correction
    const fixture = runBudget(
      [
        ...initial.slice(0, -1),
        report([{ ...integrity, kind: "question", evidence: null }]),
      ],
      { codeCorrections: 0, maxCalls: 5 },
    );
    // then: owner choice controls the stop alongside the exhausted limits
    expect(await fixture.result).toMatchObject({
      kind: "stopped",
      budget: {
        reasons: ["owner-choice", "code-limit", "call-limit", "missing-usage"],
      },
    });
    expect(fixture.effects).toEqual(cleanEffects);
  });

  it.each([1, 2])(
    "retains a new Wallet blocker and offers independent recheck with %i plan revisions",
    async (planRevisions) => {
      // given: a Wallet plan with a resolved replay gap and a newly reported opening credit risk
      const files = walletStarter();
      const wallet = {
        ...oneTask,
        tasks: [
          {
            ...oneTask.tasks[0]!,
            files: [walletSource, walletTest],
            contextFiles: ["TASK.md"],
          },
        ],
      };
      const replay = {
        ...integrity,
        id: "replay",
        duplicateKey: "reuse-request",
        milestone: "plan",
        location: walletTest,
      };
      const refund = {
        ...integrity,
        id: "refund",
        duplicateKey: "opening-credit",
        milestone: "plan",
        location: walletSource,
      };
      const revised = {
        ...wallet,
        tests: [
          ...wallet.tests,
          "Verify retry after a lost response saves only once.",
        ],
      };
      const final = {
        ...revised,
        tests: [
          ...revised.tests,
          "Reject an impossible implied opening credit before issuing a refund.",
        ],
      };
      const fixture = localFixture(
        [
          analysis,
          draft(wallet),
          report([replay]),
          draft(revised, { responses: [reply(replay.id)] }),
          report([refund], { rechecks: [reviewed(replay.id)] }),
          draft(final, { responses: [reply(refund.id)] }),
          report([], { rechecks: [reviewed(replay.id), reviewed(refund.id)] }),
        ],
        { files, approve: false },
      );
      // when: reviewing up to the supplied plan revision allowance
      const result = await deliverLocal(files["TASK.md"]!, fixture.ports, {
        limits: planRevisions === 1 ? undefined : { planRevisions },
      });
      // then: a funded additional pair can resolve the risk before approval
      expect(result.kind).toBe("stopped");
      expect(result.budget?.starts).toBe(planRevisions === 1 ? 5 : 7);
      if (planRevisions === 1)
        expect(result.budget).toMatchObject({
          newBlockers: [refund.id],
          reasons: ["plan-limit", "new-blocker", "missing-usage"],
        });
      else expect(fixture.effects.at(-1)).toBe("approve");
      expect(fixture.batches).toEqual([]);
    },
  );
});

it("fails closed when a positive deadline has no clock observation", async () => {
  // given: a positive deadline without a monotonic clock
  // when: starting delivery and separately requesting a preview
  const fixture = runBudget(initial, { maxElapsedSeconds: 1 });
  // then: delivery refuses admission while preview leaves elapsed time unknown
  expect(await fixture.result).toMatchObject({
    kind: "stopped",
    budget: { starts: 0, reasons: ["invalid-clock"] },
  });
  expect(fixture.effects).toEqual([]);
  expect(previewLocalBudget({ maxElapsedSeconds: 1 })).toMatchObject({
    nextRole: "analyst",
    elapsedSeconds: null,
  });
  expect(previewLocalBudget({ maxElapsedSeconds: 0 })).toMatchObject({
    nextRole: null,
    reasons: ["elapsed-limit"],
  });
});

it("keeps implementation and review funded when optional plan work would use its slots", async () => {
  // given: one bounded plan response that would strand the funded implementation
  // when: reviewing and delivering the approved task under the call cap
  const fixture = runBudget(
    [
      analysis,
      draft(oneTask),
      report([{ ...finding, milestone: "plan" }]),
      change,
      cleanReview,
    ],
    { maxCalls: 5 },
  );
  // then: the optional comment survives and required work fits
  expect(await fixture.result).toMatchObject({
    kind: "ready",
    budget: { starts: 5, planRevisions: 0 },
    planComments: [{ id: finding.id, status: "open" }],
  });
  expect(fixture.effects).toEqual(cleanEffects);
});

it("retains the checked correction and last independently reviewed candidate when recheck is denied", async () => {
  // given: a checked correction with no time left for its independent recheck
  const fixture = localFixture([
    ...initial.slice(0, -1),
    report([finding]),
    corrected([reply(finding.id)]),
  ]);
  let now = 0;
  let checks = 0;
  // when: advancing the clock during the correction check
  const result = await deliverLocal(
    requirement,
    {
      ...fixture.ports,
      check: () => {
        if (++checks === 2) now = 1_000;
        return fixture.ports.check();
      },
    },
    { nowMs: () => now, limits: { maxElapsedSeconds: 1 } },
  );
  // then: the current and last verified candidate references stay distinct
  expect(result.kind).toBe("stopped");
  expect(result.budget).toMatchObject({
    starts: 6,
    outstandingRole: "codeReviewer",
    reasons: expect.arrayContaining(["elapsed-limit"]),
  });
  expect(result.history.at(-1)?.subject.candidateRef).toBe(
    result.lastVerifiedCandidateRef,
  );
  expect(result.currentCandidateRef).toMatch(/^candidate:/);
  expect(result.currentCandidateRef).not.toBe(result.lastVerifiedCandidateRef);
  expect(result.checks).toHaveLength(2);
  expect(fixture.effects).toEqual([
    ...cleanEffects,
    "corrector",
    "apply",
    "check",
  ]);
});

it("checks the partial candidate after admission denies a remaining implementation task", async () => {
  // given: an applied first task and an expired deadline before the next task
  const fixture = localFixture([
    analysis,
    draft(plan),
    cleanReview,
    implementation,
  ]);
  let now = 0;
  // when: attempting to continue implementation
  const result = await deliverLocal(
    requirement,
    {
      ...fixture.ports,
      apply: (edits) => {
        fixture.ports.apply(edits);
        now = 1_000;
      },
    },
    { nowMs: () => now, limits: { maxElapsedSeconds: 1 } },
  );
  // then: the partial candidate is checked without another role start
  expect(result).toMatchObject({
    kind: "stopped",
    currentCandidateRef: expect.stringMatching(/^candidate:/),
    lastVerifiedCandidateRef: null,
    budget: {
      starts: 4,
      plannedTasks: 2,
      outstandingRole: "implementer",
      reasons: expect.arrayContaining(["elapsed-limit"]),
    },
  });
  expect(result.checks).toHaveLength(1);
  expect(fixture.effects).toEqual([...cleanEffects.slice(0, 6), "check"]);
});

it("allows only independently grounded partial improvement on a named supported plan environment", async () => {
  // given: a supported environment gap and a newly supplied test criterion
  const portable = {
    ...finding,
    milestone: "plan",
    priority: "must-fix",
    basis: "portability",
    support: {
      environment: "JDK 21 on the supported Linux image",
      gap: "No interrupted storage coverage.",
    },
  };
  const supported = {
    ...oneTask,
    acceptanceCriteria: [...oneTask.acceptanceCriteria, portable.rule],
  };
  const partialTest =
    "Exercise failure before publishing on the supported Linux image.";
  const revised = { ...supported, tests: [...supported.tests, partialTest] };
  const final = {
    ...revised,
    tests: [
      ...revised.tests,
      "Exercise a denied atomic replacement on the supported Linux image.",
    ],
  };
  // when: independently verifying the exact partial plan improvement
  const fixture = runBudget(
    [
      analysis,
      draft(supported),
      report([portable]),
      draft(revised, { responses: [reply(portable.id)] }),
      report([portable], {
        rechecks: [
          { ...reviewed(portable.id, "open"), verification: partialTest },
        ],
      }),
      draft(final, { responses: [reply(portable.id)] }),
      report([], { rechecks: [reviewed(portable.id)] }),
      change,
      cleanReview,
    ],
    { planRevisions: 2 },
  );
  // then: the funded second plan revision can close the gap
  expect(await fixture.result).toMatchObject({
    kind: "ready",
    budget: { starts: 9, planRevisions: 2 },
  });
  expect(fixture.effects).toEqual([
    ...cleanEffects.slice(0, 3),
    "planner",
    "planReviewer",
    "planner",
    "planReviewer",
    ...cleanEffects.slice(3),
  ]);
});

it("reaches the last allowed launch with three plan revisions, four corrections and four tasks", async () => {
  // given: four implementation tasks and material blockers across the allowed rounds
  const taskPaths = [
    source,
    "src/Query.java",
    "src/Result.java",
    "test/QueryTest.java",
  ];
  const tasks = taskPaths.map((path, index) => ({
    id: `step-${index}`,
    summary: `Write ${path}`,
    files: [path],
    contextFiles: [],
    dependsOn: [],
  }));
  const definition = { ...oneTask, tasks };
  const caseFinding = (phase: "plan" | "inspection", index: number) => ({
    ...integrity,
    id: `${phase}-${index}`,
    duplicateKey: `${phase}-${index}`,
    milestone: phase,
  });
  const corrections = (phase: "plan" | "inspection", count: number) =>
    Array.from({ length: count }, (_, index) => {
      const resolved = Array.from({ length: index + 1 }, (_, earlier) =>
        reviewed(caseFinding(phase, earlier).id),
      );
      const responses = [reply(caseFinding(phase, index).id)];
      const revise =
        phase === "plan"
          ? draft(
              { ...definition, solution: `Plan repair ${index}.` },
              { responses },
            )
          : {
              ...corrected(responses),
              edits: [
                {
                  path: source,
                  content: `class Orders { int lookup() { return ${index + 2}; } }`,
                },
              ],
            };
      return [
        revise,
        report(index + 1 === count ? [] : [caseFinding(phase, index + 1)], {
          rechecks: resolved,
        }),
      ];
    }).flat();
  const edits = taskPaths.map((path) => ({
    ...author,
    summary: "Implement task.",
    edits: [
      {
        path,
        content: `class ${path.split("/")[1]!.slice(0, -5)} { int result = 1; }`,
      },
    ],
  }));
  // when: delivering with the maximum effective envelope
  const fixture = runBudget(
    [
      analysis,
      draft(definition),
      report([caseFinding("plan", 0)]),
      ...corrections("plan", 3),
      ...edits,
      report([caseFinding("inspection", 0)]),
      ...corrections("inspection", 4),
    ],
    { planRevisions: 3, codeCorrections: 4, maxCalls: 22 },
  );
  // then: the final independent recheck is the 22nd launch
  expect(await fixture.result).toMatchObject({
    kind: "ready",
    budget: {
      starts: 22,
      maximumCalls: 22,
      remainingCalls: 0,
      planRevisions: 3,
      codeCorrections: 4,
      plannedTasks: 4,
    },
  });
  expect(fixture.requests.at(-1)).toMatchObject({
    role: "codeReviewer",
    taskId: "candidate-5",
  });
});

it("clears current custody when the workspace drifts during denied review preparation", async () => {
  // given: a workspace that changes during preparation for a deadline-denied review
  const fixture = localFixture(initial);
  let now = 0;
  const launchRole: NonNullable<Ports["launchRole"]> = async (
    request,
    boundary,
  ) => {
    if (request.role === "codeReviewer") {
      fixture.ports.apply([
        { path: source, content: "class Orders { int outsideChange = 1; }" },
      ]);
      now = 1_000;
      expect(boundary.admit().kind).toBe("denied");
      return { kind: "not-started" };
    }
    expect(boundary.admit().kind).toBe("admitted");
    return { kind: "completed", output: await fixture.ports.ask(request) };
  };
  // when: attempting the independent review at the deadline
  const result = await deliverLocal(
    requirement,
    { ...fixture.ports, launchRole },
    { nowMs: () => now, limits: { maxElapsedSeconds: 1 } },
  );
  // then: custody clears and the checked evidence survives
  expect(result).toMatchObject({
    kind: "stopped",
    currentCandidateRef: null,
    lastVerifiedCandidateRef: null,
    budget: {
      starts: 4,
      outstandingRole: "codeReviewer",
      reasons: expect.arrayContaining(["elapsed-limit"]),
    },
  });
  expect(result.checks).toHaveLength(1);
  expect(fixture.requests.at(-1)?.role).toBe("implementer");
});

describe("independent failure evidence and cancelled optional work", () => {
  it.each([false, true])(
    "distinguishes changing check output from a different Java diagnostic (%s)",
    async (newFailure) => {
      // Given one observed Java failure and a correction that either exposes another or changes stdout
      const original = {
        passed: false,
        output:
          'Run 1\nException in thread "main" java.lang.AssertionError: unexpected save count\n\tat OrdersTest.retry(OrdersTest.java:12)',
      };
      const next = {
        passed: false,
        output: newFailure
          ? 'Run 2\nException in thread "main" java.lang.AssertionError: wrong refund amount\n\tat OrdersTest.refund(OrdersTest.java:24)'
          : 'Run 2\nException in thread "main" java.lang.AssertionError: unexpected save count\n\tat OrdersTest.retry(OrdersTest.java:14)',
      };
      const secondCorrection = {
        ...corrected([]),
        edits: [
          {
            path: source,
            content: "class Orders { int lookup() { return 8; } }",
          },
        ],
      };
      const fixture = runBudget(
        [...initial, corrected([]), cleanReview, secondCorrection, cleanReview],
        { codeCorrections: 4 },
        { checks: [original, next] },
      );

      // When the independent recheck observes the corrected candidate
      const result = await fixture.result;

      // Then only a different concrete diagnostic permits a subsequent pair
      expect(result).toMatchObject({
        kind: newFailure ? "ready" : "stopped",
        budget: { starts: newFailure ? 9 : 7 },
      });
      if (!newFailure)
        expect(result.budget).toMatchObject({
          reasons: expect.arrayContaining([
            "unchanged-finding",
            "check-failure",
          ]),
          outstandingCheck: next,
        });
      expect(
        fixture.effects.filter((effect) => effect === "corrector"),
      ).toHaveLength(newFailure ? 2 : 1);
    },
  );

  it.each([
    "next assertion",
    "same assertion with a shifted line and changing message",
  ] as const)(
    "uses stable assertion sites in the same Java test main (%s)",
    async (scenario) => {
      // Given two assertions in the same test main and an initial failure on the first
      const anotherAssertion = scenario === "next assertion";
      const testMain = [
        "class OrdersTest { public static void main(String[] args) {",
        '  assert new Orders().lookup() == 7 : "invalid lookup " + new Orders().lookup();',
        '  assert new Orders().refund() >= 0 : "negative refund";',
        "} }",
      ].join("\n");
      const initialChange = {
        ...change,
        edits: [
          {
            path: source,
            content:
              "class Orders { int lookup() { return 1; } int refund() { return -1; } }",
          },
          { path: existingTest, content: testMain },
        ],
      };
      const revision = {
        ...corrected([]),
        edits: [
          {
            path: source,
            content: `class Orders { int lookup() { return ${anotherAssertion ? 7 : 3}; } int refund() { return -1; } }`,
          },
          ...(anotherAssertion
            ? []
            : [
                {
                  path: existingTest,
                  content: `// Shift both assertion lines.\n${testMain}`,
                },
              ]),
        ],
      };
      const finalCorrection = {
        ...corrected([]),
        edits: [
          {
            path: source,
            content:
              "class Orders { int lookup() { return 7; } int refund() { return 0; } }",
          },
        ],
      };
      const failedAt = (line: number, message: string) => ({
        passed: false,
        output: `Exception in thread "main" java.lang.AssertionError: ${message}\n\tat OrdersTest.main(OrdersTest.java:${line})`,
      });

      // When the correction either exposes the second assertion or leaves the first failing
      const fixture = runBudget(
        [
          ...initial.slice(0, 3),
          initialChange,
          cleanReview,
          revision,
          cleanReview,
          finalCorrection,
          cleanReview,
        ],
        { codeCorrections: 2, maxCalls: 9 },
        {
          checks: [
            failedAt(2, "invalid lookup 1"),
            failedAt(
              3,
              anotherAssertion ? "negative refund" : "invalid lookup 3",
            ),
          ],
        },
      );
      const result = await fixture.result;

      // Then only the independently observed failure at a new assertion funds the last pair
      expect(result).toMatchObject({
        kind: anotherAssertion ? "ready" : "stopped",
        budget: { starts: anotherAssertion ? 9 : 7 },
      });
      if (!anotherAssertion)
        expect(result.budget?.reasons).toContain("unchanged-finding");
      expect(
        fixture.effects.filter((effect) => effect === "corrector"),
      ).toHaveLength(anotherAssertion ? 2 : 1);
    },
  );

  it("retains every next-pair barrier when a corrector leaves the failing check unchanged", async () => {
    // Given an initially funded correction and recheck with a failing Java assertion
    const fixture = localFixture(
      [
        ...initial,
        { ...author, summary: "No correction available.", edits: [] },
      ],
      { checks: [failing] },
    );
    let now = 0;

    // When the zero-edit corrector returns exactly at the launch deadline
    const result = await deliverLocal(
      requirement,
      {
        ...fixture.ports,
        ask: async (request) => {
          if (request.role === "corrector") now = 1_000;
          return fixture.ports.ask(request);
        },
      },
      {
        nowMs: () => now,
        limits: { maxCalls: 7, codeCorrections: 1, maxElapsedSeconds: 1 },
      },
    );

    // Then the exact failed check and every concurrent reason remain visible without another start
    expect(result).toMatchObject({
      kind: "stopped",
      summary: "The required check failed and the corrector supplied no edit.",
      budget: {
        starts: 6,
        reasons: [
          "unchanged-finding",
          "elapsed-limit",
          "code-limit",
          "call-limit",
          "check-failure",
          "missing-usage",
        ],
        outstandingCheck: failing,
      },
    });
    expect(fixture.effects).toEqual([...cleanEffects, "corrector"]);
  });

  it.each(["plan", "code"] as const)(
    "keeps owner choice first after a %s author uses the last available revision",
    async (phase) => {
      // Given a mandatory finding and a funded pair with one author start remaining in the phase
      const material = {
        ...integrity,
        milestone: phase === "plan" ? "plan" : "inspection",
      };
      const responses = [
        {
          id: material.id,
          decision: "decision-requested",
          question: "Can a declined debit change the journal?",
          impact: "The acceptance criteria depend on this choice.",
        },
      ];
      const steps =
        phase === "plan"
          ? [
              analysis,
              draft(oneTask),
              report([material]),
              draft(oneTask, { responses }),
            ]
          : [
              ...initial.slice(0, -1),
              report([material]),
              {
                ...author,
                summary: "Please resolve the decision.",
                edits: [],
                responses,
              },
            ];
      const fixture = localFixture(steps);
      let now = 0;
      const role = phase === "plan" ? "planner" : "corrector";
      const limit = phase === "plan" ? 5 : 7;

      // When the author requests an owner decision at the deadline and leaves one call slot
      const result = await deliverLocal(
        requirement,
        {
          ...fixture.ports,
          ask: async (request) => {
            if (request.role === role && request.taskId !== "plan-1")
              now = 1_000;
            return fixture.ports.ask(request);
          },
        },
        {
          nowMs: () => now,
          limits: {
            maxCalls: limit,
            planRevisions: 1,
            codeCorrections: 1,
            maxElapsedSeconds: 1,
          },
        },
      );

      // Then owner choice controls the stop, and elapsed, phase and call barriers are also present
      expect(result).toMatchObject({
        kind: "stopped",
        budget: {
          starts: limit - 1,
          reasons: [
            "owner-choice",
            "elapsed-limit",
            `${phase}-limit`,
            "call-limit",
            "missing-usage",
          ],
        },
      });
      expect(fixture.requests.at(-1)?.role).toBe(role);
    },
  );

  it.each(["deadline", "drift", "uncertain"] as const)(
    "retains readiness for optional code work only on a clean pre-launch deadline (%s)",
    async (incident) => {
      // Given a passing candidate with independent review and one optional standing comment
      const fixture = localFixture([
        ...initial.slice(0, -1),
        report([finding]),
      ]);
      let now = 0;
      const launchRole: NonNullable<Ports["launchRole"]> = async (
        request,
        boundary,
      ) => {
        if (request.role !== "corrector") {
          expect(boundary.admit().kind).toBe("admitted");
          return {
            kind: "completed",
            output: await fixture.ports.ask(request),
          };
        }
        if (incident === "uncertain")
          expect(boundary.admit().kind).toBe("admitted");
        if (incident === "drift")
          fixture.ports.apply([
            { path: source, content: "class Orders { int changed = 1; }" },
          ]);
        now = 1_000;
        if (incident === "uncertain") throw Error("No outcome after dispatch");
        expect(boundary.admit().kind).toBe("denied");
        return { kind: "not-started" };
      };

      // When the optional corrector cannot report a successful start
      const result = await deliverLocal(
        requirement,
        { ...fixture.ports, launchRole },
        { nowMs: () => now, limits: { maxElapsedSeconds: 1 } },
      );

      // Then only proven expiry with the verified candidate intact keeps the result ready
      expect(result).toMatchObject({
        kind: incident === "deadline" ? "ready" : "stopped",
        codeComments: [{ id: finding.id, status: "open" }],
        budget: {
          starts: incident === "uncertain" ? 6 : 5,
          reasons: expect.arrayContaining(["elapsed-limit"]),
        },
      });
      expect(result.corrections).toHaveLength(0);
      if (incident === "deadline") {
        expect(result.budget).toMatchObject({
          outstandingRole: null,
          nextAuthorization: null,
        });
        expect(result.currentCandidateRef).toBe(
          result.lastVerifiedCandidateRef,
        );
        expect(result.attempts.at(-1)).toMatchObject({ status: "not-started" });
      }
      if (incident === "drift") expect(result.currentCandidateRef).toBeNull();
      if (incident === "uncertain")
        expect(result.budget?.reasons).toContain("technical-uncertainty");
    },
  );
});

describe("supplied attempt observations", () => {
  const known = {
    runId: "run-1",
    attemptId: "a1",
    role: "planner",
    status: "completed",
    usageKnown: true,
  } as const;

  it.each([
    [null],
    [known, { ...known, attemptId: "a1 " }],
    [known, { ...known, runId: " run-1" }],
    [
      { ...known, usage: { inputTokens: -1 } },
      { ...known, usage: { inputTokens: -2 } },
    ],
    [{ ...known, usage: { inputTokens: 10, outputTokens: null } }],
    [
      {
        ...known,
        usageKnown: false,
        usage: { inputTokens: 10, outputTokens: 20 },
      },
    ],
    [
      {
        ...known,
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          cachedInputTokens: Infinity,
        },
      },
    ],
    [
      {
        ...known,
        usage: { inputTokens: 10, outputTokens: 20, unknownTokens: 0 },
      },
    ],
  ])(
    "rejects malformed or contradictory observations %j",
    (...observations) => {
      // Given one or more malformed or contradictory attempt records
      // When reconciling the supplied records
      const result = reconcileLocalAttempts(observations);

      // Then reconciliation refuses them before canonicalizing IDs or counters
      expect(result).toEqual({ kind: "conflict" });
    },
  );

  it("accepts usage flags alone and keeps zero, partial and complete observations distinct", () => {
    // Given valid projections and attempts with actual counters
    const partial = {
      ...known,
      attemptId: "a2",
      usageKnown: false,
      usage: { inputTokens: 0, outputTokens: null },
    };
    const complete = {
      ...known,
      attemptId: "a3",
      usage: { inputTokens: 10, outputTokens: 20 },
    };

    // When reconciling them, including an exact replay of the full observation
    const result = reconcileLocalAttempts([
      known,
      partial,
      complete,
      { ...complete },
    ]);

    // Then each distinct attempt is counted and its reported counters survive
    expect(result).toMatchObject({
      kind: "accepted",
      starts: 3,
      attempts: [
        { attemptId: "a1", usageKnown: true },
        { attemptId: "a2", usage: { inputTokens: 0, outputTokens: null } },
        { attemptId: "a3", usage: { inputTokens: 10, outputTokens: 20 } },
      ],
    });
  });
});
