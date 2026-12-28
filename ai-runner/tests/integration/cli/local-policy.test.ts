import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, test, type TestContext } from "vitest";
import type {
  ApprovalChoice,
  ApprovalPresentation,
  Check,
  Files,
  Ports,
} from "../../../src/domain/local.js";
import { executeLocalExperiment } from "../../../src/infrastructure/config/local.js";
import { presentLocalApproval } from "../../../src/interfaces/cli/local.js";
import {
  cleanReview,
  exclusion,
  flatImplementation,
  lateFinding,
  ledger,
  localPolicyPlan,
  localPolicyRepository,
  optionalFinding,
  optionalResponse,
  policies,
  releaseFinding,
  retryTest,
  scriptedLocalRoles,
  walletImplementation,
  walletService,
  walletTest,
} from "../../fixtures/cli/local-policy.js";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";

const required = "Run the agreed offline retry probe in this checkout.";
const jdk = process.env.AI_RUNNER_LOCAL_JDK;
const javaTimeout = { timeout: 10_000 };
const baselines = new Map<string, { check: Check; files: Files }>();

beforeAll(() => {
  if (!jdk) return;
  for (const layout of ["flat", "wallet"] as const) {
    const fixture = localPolicyRepository(jdk, layout);
    try {
      const check = fixture.workspace.check();
      expect(check.passed).toBe(true);
      baselines.set(layout, { check, files: fixture.workspace.read() });
    } finally {
      fixture.dispose();
    }
  }
}, 20_000);
const analysis = { summary: "The checkout has Java CLI test mains." };
type Steps = Parameters<typeof scriptedLocalRoles>[0];
const ordinary = (presentation: ApprovalPresentation): ApprovalChoice => ({
  choice: "ordinary",
  planRef: presentation.planRef,
  baselineRef: presentation.baselineRef,
  exclusions: [],
  responses: [],
});
const demonstration = (presentation: ApprovalPresentation): ApprovalChoice => ({
  ...ordinary(presentation),
  choice: "demonstration",
  exclusions: presentation.releaseOnly,
});
const running = [
  "analyst",
  "planner",
  "planReviewer",
  "implementer",
  "codeReviewer",
];

test("keeps local commands and denials safe through the compiled CLI", (context) => {
  // Given a fresh built CLI, an isolated home and a disposable checkout
  const fixture = cliWorkspace();
  context.onTestFinished(fixture.dispose);
  const local = ["local", "--repo", fixture.repository, "--task", required];

  // When reading help and attempting unattended execution with and without credit consent
  expect(fixture.cli(["help"], undefined, false).stdout).toContain("local");
  const noConsent = fixture.cli(local);
  const unattended = fixture.cli([...local, "--accept-credit-risk"], "demo\n");

  // Then both are rejected before Git, report, or store writes
  expect(noConsent.stderr).toContain("--accept-credit-risk");
  expect(unattended.stderr).toContain("interactive terminal");
  expect([noConsent.code, unattended.code]).toEqual([1, 1]);
  expect(fixture.git("status", "--porcelain")).toBe("");
  expect(readdirSync(join(fixture.root, "home"))).toEqual([]);
});

test("presents a sanitized exact scope and decodes optional input in one prompt", async () => {
  // Given independently reviewed facts with a release-only condition and optional advice
  const plan = {
    ...localPolicyPlan("flat", true),
    goal: "Inspect the retry probe.\u001b[2J\u202e",
  };
  const display = {
    planRef: "reviewed-plan",
    baselineRef: "pinned-baseline",
    releaseOnly: [exclusion],
    demonstration: plan.demonstration,
    optionalComments: [
      {
        id: optionalFinding.id,
        duplicateKey: optionalFinding.duplicateKey,
        aliases: [optionalFinding.id],
        reports: [],
        priority: "nitpick",
        material: false,
        milestone: "plan",
        status: "open",
        pending: "Awaiting an author response.",
        awaitingAuthorResponse: true,
        responses: [],
        rechecks: [],
      },
    ],
  } as const;

  // When sending synthetic responses to the prompt's input boundary
  const prompt = async (input: string) => {
    const seen: string[] = [];
    const result = await presentLocalApproval(
      plan,
      display,
      "32a0f1",
      async (text) => {
        seen.push(text);
        return input;
      },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("pinned-baseline");
    expect(seen[0]).toContain(exclusion.reason);
    expect(seen[0]).toContain(plan.demonstration);
    expect(seen[0]).toContain(optionalFinding.id);
    expect(seen[0]).not.toContain("\u001b");
    expect(seen[0]).toContain("\\u{202e}");
    return result;
  };

  // Then only a distinct affirmative command selects the reviewed demonstration
  expect(await prompt("32a0f1-demo")).toEqual(demonstration(display));
  expect(
    await prompt(`32a0f1-demo ${JSON.stringify([optionalResponse])}`),
  ).toEqual({ ...demonstration(display), responses: [optionalResponse] });
  expect(await prompt("32a0f1")).not.toMatchObject({ choice: "demonstration" });
  expect(await prompt("32a0f1-demo {}")).toBe(false);
  expect(await prompt("32a0f1-demo [")).toBe(false);
  expect(await prompt("")).toBe(false);
});

function experiment(
  context: TestContext,
  plan = localPolicyPlan("flat"),
  layout: "flat" | "wallet" = "flat",
) {
  const fixture = localPolicyRepository(jdk!, layout);
  context.onTestFinished(fixture.dispose);
  const baseline = baselines.get(layout)!;
  // Share the real check of identical starter bytes across isolated runs.
  expect(fixture.workspace.read()).toEqual(baseline.files);
  const execution = {
    ...fixture.context,
    task: required,
    baseline: baseline.check,
  };
  const run = (
    steps: Steps,
    approve: Ports["approve"],
    workspace = fixture.workspace,
  ) => {
    const scripted = scriptedLocalRoles(steps);
    return {
      roles: scripted.roles,
      result: executeLocalExperiment(
        execution,
        workspace,
        {
          ask: scripted.ask,
          approve,
        },
        [],
      ),
    };
  };
  const planSteps = (review: object = cleanReview): Steps => [
    ["analyst", analysis],
    ["planner", { ...plan, ...policies }],
    ["planReviewer", review],
  ];
  const file = (name: string) => join(execution.directory, name);
  return { ...fixture, run, planSteps, file };
}

test.runIf(jdk)(
  "reports a real passing and independently reviewed flat retry probe with one save",
  javaTimeout,
  async (context) => {
    // Given a candidate containing a reachable save-count assertion and contrary author evidence
    const fixture = experiment(context);
    const change = flatImplementation();
    const saveFinding = {
      id: "save-count",
      duplicateKey: "once",
      location: retryTest,
      rule: "Keep retry evidence easy to inspect.",
      trigger: "Retry the same purchase after a lost response.",
      consequence: "A missed extra save is harder to diagnose.",
      evidence:
        "The candidate adds a retry guard before saving. Check the save count on this path.",
      issue: "Check that retry saved only once.",
      fix: "Add a one-save assertion if the retry probe lacks one.",
      verification: "Inspect the assertion and run the test main.",
      kind: "credible-risk",
      severity: "minor",
      priority: "should-fix",
      basis: "bounded-harm",
      support: null,
      milestone: "inspection",
      milestoneReason: "The clerk needs clear retry evidence.",
    };
    const authored = {
      ...change,
      criteria: [
        ...change.criteria,
        {
          id: "already-counted",
          priority: "should-fix",
          duplicateKey: "once",
          decision: "declined",
          location: retryTest,
          evidence: "LostResponseTest asserts that saveCount() == 1.",
          evidencePaths: [retryTest],
          verification: "Run the retry probe and inspect its assertion.",
        },
      ],
    };
    let approvals = 0;

    // When the real isolated check runs, the independent synthetic role confirms the assertion
    const { roles, result } = fixture.run(
      [
        ...fixture.planSteps({ ...cleanReview, findings: [optionalFinding] }),
        ["implementer", authored],
        [
          "codeReviewer",
          (request: { prompt: string }) => {
            expect(request.prompt).toContain(
              "Retry passed with one save and balance 7",
            );
            expect(request.prompt).toContain(
              "+    assert ledger.saveCount() == 1",
            );
            return {
              ...cleanReview,
              findings: [saveFinding],
              rechecks: [
                {
                  id: saveFinding.id,
                  decision: "resolved",
                  evidence: "The checked retry assertion confirms one save.",
                  verification:
                    "Inspected the supplied diff and passing check output.",
                },
              ],
              confirmations: [
                {
                  id: saveFinding.id,
                  authorAttemptId: "implementer.retry",
                  criterionId: "already-counted",
                  evidence:
                    "The checked LostResponseTest asserts one save and reports passing.",
                },
              ],
            };
          },
        ],
      ],
      async (_, presentation) => {
        approvals++;
        expect(presentation.optionalComments.map(({ id }) => id)).toEqual([
          optionalFinding.id,
        ]);
        return { ...ordinary(presentation), responses: [optionalResponse] };
      },
    );
    const report = await result;

    // Then the real Java result reaches inspection without another author or operator turn
    expect(approvals).toBe(1);
    expect(roles).toEqual(running);
    expect(report).toMatchObject({
      exit: 0,
      data: {
        approved: true,
        ready: true,
        changed: [ledger, retryTest],
        outcome: {
          kind: "ready",
          inspectionReady: true,
          demonstratedFlow: null,
          checks: [
            {
              passed: true,
              output: expect.stringContaining(
                "Retry passed with one save and balance 7",
              ),
            },
          ],
          planComments: [
            {
              id: optionalFinding.id,
              status: "deferred",
              responses: [{ author: "operator", response: optionalResponse }],
            },
          ],
          codeComments: [
            {
              id: "save-count",
              status: "resolved",
              responses: [
                {
                  response: {
                    id: "save-count",
                    decision: "declined",
                    evidence: "LostResponseTest asserts that saveCount() == 1.",
                    verification:
                      "Run the retry probe and inspect its assertion.",
                  },
                  criterion: {
                    independentEvidence:
                      "The checked LostResponseTest asserts one save and reports passing.",
                  },
                },
              ],
              rechecks: [
                {
                  result: { id: "save-count", decision: "resolved" },
                  subject: { phase: "code", round: 1, check: { passed: true } },
                },
              ],
            },
          ],
        },
        calls: [],
      },
    });
    expect(report.text).not.toContain("\u001b");
    expect(report.text).toContain("\\u{202e}");
    expect(
      JSON.parse(readFileSync(fixture.file("report.json"), "utf8")),
    ).toEqual(JSON.parse(JSON.stringify(report.data)));
    expect(readFileSync(fixture.file("changes.patch"), "utf8")).toBe(
      report.data.diff,
    );
    expect(statSync(fixture.file("report.json")).mode & 0o777).toBe(0o600);
    expect(
      readFileSync(join(fixture.context.repository, ".git/index")),
    ).toEqual(fixture.originalIndex);
    expect(fixture.git("diff", "--cached")).toBe("");
  },
);

test.runIf(jdk)(
  "keeps a failed flat retry assertion stopped despite a clean review",
  javaTimeout,
  async (context) => {
    // Given the same probe with a save-count expectation that must fail
    const fixture = experiment(context);

    // When the Java assertion fails and no later role provides a valid correction
    const { roles, result } = fixture.run(
      [
        ...fixture.planSteps(),
        ["implementer", flatImplementation(true)],
        ["codeReviewer", cleanReview],
        [
          "corrector",
          { ...policies, summary: "No correction available.", edits: [] },
        ],
      ],
      async () => true,
    );
    const report = await result;

    // Then independent review cannot hide the required check failure
    expect(roles).toEqual([...running, "corrector"]);
    expect(report).toMatchObject({
      exit: 1,
      data: {
        ready: false,
        outcome: {
          kind: "stopped",
          inspectionReady: false,
          lastVerifiedCandidateRef: null,
          summary:
            "The required check failed and the corrector supplied no edit.",
          checks: [
            {
              passed: false,
              output: expect.stringContaining(
                "AssertionError: unexpected save count",
              ),
            },
          ],
        },
      },
    });
    expect(report.text).toContain("FAIL");
    expect(report.data.outcome?.checks[0]?.output).not.toContain(
      "Retry passed with one save",
    );
  },
);

test.runIf(jdk)(
  "executes the real Wallet public and submission probes after a recorded demonstration selection",
  javaTimeout,
  async (context) => {
    const plan = localPolicyPlan("wallet", true);
    const fixture = experiment(context, plan, "wallet");
    const decisionPath = fixture.file("demonstration.json");
    const original = fixture.workspace.read()[walletService]!;
    let presented: ApprovalPresentation | undefined;
    let beforeWrite: unknown;

    // Given a clean Wallet starter and an exact demonstration choice from the simulated domain port
    const { roles, result } = fixture.run(
      [
        ...fixture.planSteps({ ...cleanReview, findings: [releaseFinding] }),
        [
          "implementer",
          () => {
            beforeWrite = JSON.parse(readFileSync(decisionPath, "utf8"));
            expect(fixture.workspace.read()[walletService]).toBe(original);
            expect(statSync(decisionPath).mode & 0o777).toBe(0o600);
            return walletImplementation(original);
          },
        ],
        ["codeReviewer", cleanReview],
      ],
      async (_, presentation) => {
        expect(existsSync(decisionPath)).toBe(false);
        presented = presentation;
        return demonstration(presentation);
      },
    );

    // When the selected scope is preserved and the real offline checks pass
    const report = await result;

    // Then the exact private decision precedes edits and inspection still lists the release gap
    expect(roles).toEqual(running);
    expect(beforeWrite).toEqual({
      choice: "demonstration",
      plan,
      planRef: presented?.planRef,
      baselineRef: presented?.baselineRef,
      scope: plan.demonstration,
      exclusions: [exclusion],
    });
    expect(report).toMatchObject({
      exit: 0,
      data: {
        ready: true,
        changed: [walletService, walletTest],
        outcome: {
          kind: "ready",
          inspectionReady: true,
          demonstrationDecision: beforeWrite,
          releaseRequirements: { status: "blocked", explicit: [exclusion] },
          checks: [
            {
              passed: true,
              output: expect.stringContaining(
                "Wallet opening retry preserved the original balance",
              ),
            },
          ],
        },
      },
    });
    expect(report.data.outcome?.checks[0]?.output).toContain("CHECKS 2 2");
    expect(report.data.outcome?.checks[0]?.output).toContain(
      "Running SubmissionTests",
    );
    expect(report.text).toContain(exclusion.rule);
    expect(report.text).toContain(plan.demonstration);
  },
);

test
  .runIf(jdk)
  .for([
    "declined",
    "ordinary on conditional plan",
    "changed release scope",
    "stale baseline",
    "bad optional evidence",
    "missing optional evidence",
    "foreign response",
    "decision write failure",
    "external change at approval",
  ] as const)(
  "leaves scoped files unchanged after %s",
  async (scenario, context) => {
    // Given a reviewed plan and a real private workspace
    const conditional = [
      "ordinary on conditional plan",
      "changed release scope",
      "stale baseline",
      "decision write failure",
    ].includes(scenario);
    const fixture = experiment(context, localPolicyPlan("flat", conditional));
    const decisionPath = fixture.file("demonstration.json");
    const collision = "The fixture reserves this report path.\n";
    const original = fixture.workspace.read()[ledger];
    const findings = [
      optionalFinding,
      ...(conditional ? [releaseFinding] : []),
    ];

    // When the selected approval is declined, mismatched, invalid or cannot be recorded
    const { roles, result } = fixture.run(
      fixture.planSteps({ ...cleanReview, findings }),
      async (_, presentation) => {
        switch (scenario) {
          case "declined":
            return false;
          case "ordinary on conditional plan":
            return ordinary(presentation);
          case "changed release scope":
            return {
              ...demonstration(presentation),
              exclusions: [{ ...exclusion, reason: "Changed approval scope." }],
            };
          case "stale baseline":
            return {
              ...demonstration(presentation),
              baselineRef: "different checkout",
            };
          case "bad optional evidence":
            return {
              ...ordinary(presentation),
              responses: [{ ...optionalResponse, risk: " " }],
            };
          case "missing optional evidence":
            return {
              ...ordinary(presentation),
              responses: [
                {
                  id: optionalResponse.id,
                  decision: "deferred",
                } as typeof optionalResponse,
              ],
            };
          case "foreign response":
            return {
              ...ordinary(presentation),
              responses: [{ ...optionalResponse, id: "unknown-comment" }],
            };
          case "decision write failure":
            writeFileSync(decisionPath, collision, { mode: 0o600 });
            return demonstration(presentation);
          case "external change at approval":
            writeFileSync(
              join(fixture.context.repository, "outside.txt"),
              "Other writer\n",
            );
            return ordinary(presentation);
        }
      },
    );
    const report = await result;

    // Then no implementation call or candidate edit is allowed
    expect(roles).toEqual(running.slice(0, 3));
    expect(report).toMatchObject({
      exit: 1,
      data: {
        ready: false,
        changed: [],
        outcome: {
          kind: "stopped",
          inspectionReady: false,
          demonstrationDecision: null,
        },
      },
    });
    expect(readFileSync(join(fixture.context.repository, ledger), "utf8")).toBe(
      original,
    );
    expect(existsSync(join(fixture.context.repository, retryTest))).toBe(false);
    expect(existsSync(decisionPath)).toBe(
      scenario === "decision write failure",
    );
    if (scenario === "decision write failure")
      expect(readFileSync(decisionPath, "utf8")).toBe(collision);
    const reasons = {
      declined: "The reviewed plan was declined.",
      "ordinary on conditional plan":
        "separate affirmative demonstration choice",
      "changed release scope": "does not match the reviewed release exclusions",
      "stale baseline": "does not match the reviewed plan and baseline",
      "bad optional evidence": "does not match the reviewed plan and baseline",
      "missing optional evidence":
        "does not match the reviewed plan and baseline",
      "foreign response": "invalid optional review responses",
      "decision write failure":
        "The demonstration decision could not be recorded.",
      "external change at approval":
        "Repository changed or could not be verified.",
    };
    expect(report.data.outcome?.summary).toContain(reasons[scenario]);
  },
);

test.runIf(jdk).for([false, true])(
  "stops on an unlisted late requirement after demonstration choice %s",
  javaTimeout,
  async (demo, context) => {
    // Given ordinary approval or an exact recorded demonstration for the one listed exclusion
    const fixture = experiment(context, localPolicyPlan("flat", demo));
    const question = {
      id: lateFinding.id,
      decision: "decision-requested",
      question: "Which old data needs migration?",
      impact: "The release scope could change.",
    };
    let approvals = 0;

    // When the candidate passes but an independent reviewer identifies a new requirement
    const { roles, result } = fixture.run(
      [
        ...fixture.planSteps(
          demo ? { ...cleanReview, findings: [releaseFinding] } : cleanReview,
        ),
        ["implementer", flatImplementation()],
        ["codeReviewer", { ...cleanReview, findings: [lateFinding] }],
        [
          "corrector",
          {
            ...policies,
            summary: "The owner must clarify migration.",
            edits: [],
            responses: [question],
          },
        ],
      ],
      async (_, presentation) => {
        approvals++;
        return demo ? demonstration(presentation) : ordinary(presentation);
      },
    );

    // Then the independent result remains visible and the new decision is never prompted for
    const report = await result;
    expect(approvals).toBe(1);
    expect(roles).toEqual([...running, "corrector"]);
    expect(report).toMatchObject({
      exit: 1,
      data: {
        ready: false,
        outcome: {
          kind: "stopped",
          checks: [{ passed: true }],
          releaseRequirements: { status: "blocked" },
          outstandingDecisions: [
            { id: lateFinding.id, responses: [{ response: question }] },
          ],
        },
      },
    });
    expect(report.text).toContain(question.question);
    expect(existsSync(fixture.file("demonstration.json"))).toBe(demo);
  },
);

test.runIf(jdk)(
  "withdraws nested and top-level readiness when final Git custody is lost",
  javaTimeout,
  async (context) => {
    // Given a passing candidate with independent review and a separate writer at final collection
    const fixture = experiment(context);
    const workspace = {
      ...fixture.workspace,
      changed: () => {
        writeFileSync(
          join(fixture.context.repository, ledger),
          "class RetryLedger {}\n",
        );
        return fixture.workspace.changed();
      },
    };

    // When the reporting adapter rechecks the exact working tree and index
    const { roles, result } = fixture.run(
      [
        ...fixture.planSteps(),
        ["implementer", flatImplementation()],
        ["codeReviewer", cleanReview],
      ],
      async () => true,
      workspace,
    );

    // Then the previous verified candidate remains historical and the unverified diff is absent
    const report = await result;
    expect(roles).toEqual(running);
    expect(report).toMatchObject({
      exit: 1,
      data: {
        ready: false,
        failure: expect.stringContaining("Repository changed"),
        diff: "",
        changed: [],
        outcome: {
          kind: "stopped",
          inspectionReady: false,
          currentCandidateRef: null,
          lastVerifiedCandidateRef: expect.any(String),
          demonstratedFlow: null,
          checks: [{ passed: true }],
        },
      },
    });
    expect(readFileSync(fixture.file("changes.patch"), "utf8")).toBe("");
    expect(
      JSON.parse(readFileSync(fixture.file("report.json"), "utf8")),
    ).toMatchObject({
      ready: false,
      outcome: { kind: "stopped", inspectionReady: false },
    });
  },
);
