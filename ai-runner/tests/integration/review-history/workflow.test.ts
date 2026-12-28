import { expect, test } from "vitest";
import {
  verifyAndCorrect,
  type Plan,
  type Request,
} from "../../../src/domain/local.js";
import type {
  HistoryCheckpoint,
  HistoryEvent,
} from "../../../src/domain/review/history/checkpoints.js";
import { verifyPolicyCandidate } from "../../../src/domain/review/history/policy-evidence.js";
import { policies } from "../../fixtures/cli/local-policy.js";
import { sha256 } from "../../../src/infrastructure/review-history/diff.js";
import {
  clean,
  codeProbe,
  passing,
} from "../../fixtures/review-history/code-probe.js";
import {
  historyFixture,
  javaImage,
  source,
} from "../../fixtures/review-history/workspace.js";

const requirement = "Keep the counter within its supported range.";
const production = "src/Counter.java";
const plan: Plan = {
  goal: requirement,
  objective: {
    user: "Counter operator",
    hypothesis: "Reject unsupported values.",
    observableSuccess: "Returns a supported counter.",
    failureCost: "Incorrect counter.",
    minimumEvidence: "Run CounterTest.",
    mandatoryConstraints: [],
    authorizedMilestone: "inspection",
  },
  releaseOnly: [],
  demonstration: null,
  acceptanceCriteria: ["Produce a positive value within the supported range."],
  solution: "Implement and check the agreed bound.",
  tasks: [
    {
      id: "counter",
      summary: "Enforce the bound.",
      files: [production],
      contextFiles: [],
      dependsOn: [],
    },
  ],
  tests: ["Run CounterTest."],
};
const finding = {
  id: "limit",
  duplicateKey: "limit",
  severity: "major",
  basis: "requirement",
  milestone: "inspection",
  milestoneReason: "Verify the bound before inspection.",
  kind: "observed-failure",
  support: null,
  rule: requirement,
  trigger: "Read the counter",
  consequence: "Value exceeds two.",
  evidence: "Counter returns three.",
  verification: "Run CounterTest.",
  priority: "must-fix",
  location: `${production}:2`,
  issue: "The counter value is too high for the agreed range.",
  fix: "Reduce the value to 2.",
};
const edit = {
  path: production,
  content: source.replace("return 1", "return 3"),
};
const fix = {
  path: production,
  content: source.replace("return 1", "return 2"),
};
const testSource = `class CounterTest {
  public static void main(String[] args) {
    assert new Counter().value() > 0 && new Counter().value() <= 2;
    System.out.println("Counter assertion passed");
  }
}
`;

function packetData(request: Request) {
  return JSON.parse(request.prompt.slice(request.prompt.indexOf("\n\n") + 2))
    .history as {
    threads: { id: string; response: unknown }[];
  };
}

function checkEvents(checkpoint: HistoryCheckpoint) {
  return checkpoint.records.filter(
    ({ event }) => event.kind === "check-completed",
  );
}

const jdk = process.env.AI_RUNNER_LOCAL_JDK;
test.runIf(jdk)(
  "checks a prepared correction with Git and JDK and rejects five mismatched final evidence inputs",
  async (context) => {
    // Given a currently reviewed plan and a prepared candidate with no approval event
    const fixture = historyFixture(context, "flat", {
      image: jdk!,
      testSource,
    });
    const probe = codeProbe(fixture, {
      image: jdk!,
      requirement,
      plan,
      edits: [edit],
      baselineCheck: () => passing,
      earlierPlan: { ...plan, solution: "Bound the counter." },
    });
    const requests: Request[] = [];
    const ports = {
      ...fixture.workspace,
      history: probe.history,
      ask: async (request: Request) => {
        requests.push(request);
        expect(Object.keys(request).sort()).toEqual([
          "attempt",
          "prompt",
          "role",
          "schema",
          "scopePaths",
          "startedAt",
          "taskId",
          "templateBytes",
        ]);
        expect(request.scopePaths).toEqual([production]);
        expect(request.attempt).toBe(request.taskId === "candidate-2" ? 2 : 1);
        expect(request.templateBytes).toBe(
          Buffer.byteLength(request.prompt.split("\n\n")[0]!),
        );
        if (request.taskId === "candidate-1")
          return { ...clean, findings: [finding] };
        if (request.role === "corrector")
          return {
            ...policies,
            summary: "Reduced the bound.",
            edits: [fix],
            responses: [
              {
                id: "limit",
                decision: "fixed",
                evidence: "Counter returns two.",
                verification: "Run CounterTest.",
              },
            ],
          };
        const { threads } = packetData(request);
        expect(threads).toMatchObject([
          { response: { id: "limit", decision: "fixed" } },
        ]);
        return {
          ...clean,
          rechecks: [
            {
              id: threads[0]!.id,
              decision: "resolved",
              evidence: "The counter now returns the maximum supported value.",
              verification: "  int value() { return 2; }",
            },
          ],
        };
      },
    };

    // When the real code review operation observes and verifies the correction
    const outcome = await verifyAndCorrect({ ...probe.command, ports });
    const read = probe.read();
    expect(read.kind).toBe("verified");
    if (read.kind !== "verified") throw Error(read.reason);
    const { checkpoint } = read;
    const current = fixture.workspace.historyObservation();
    const digest = fixture.git("diff", "--no-ext-diff", "HEAD");

    // Then the exact checked candidate and its rechecks produce consistent evidence
    expect(outcome, outcome.summary).toMatchObject({
      kind: "ready",
      checks: [{ passed: false }, { passed: true }],
    });
    expect(outcome.checks.map(({ output }) => output)).toEqual([
      expect.stringContaining("AssertionError"),
      expect.stringContaining("Counter assertion passed"),
    ]);
    expect(checkEvents(checkpoint)).toHaveLength(3);
    expect(
      checkpoint.records.some(
        ({ event }) =>
          event.kind === "approval-intent" ||
          event.kind === "approval-observed",
      ),
    ).toBe(false);
    const attempts = checkpoint.records.flatMap(({ event }) =>
      event.kind === "attempt-started" && event.phase === "code" ? [event] : [],
    );
    expect(attempts.map(({ role, round }) => [role, round])).toEqual([
      ["codeReviewer", 1],
      ["corrector", 2],
      ["codeReviewer", 2],
    ]);
    expect(attempts[1]?.candidateRef).toBe(attempts[0]?.candidateRef);
    expect(attempts.map(({ utc }) => utc)).toEqual(
      requests.map(({ startedAt }) => startedAt),
    );
    expect(fixture.git("diff", "--cached", "--name-only")).toBe("");
    const evidence = { checkpoint, current, planRef: probe.command.planRef };
    expect(verifyPolicyCandidate(evidence, sha256)).toEqual({
      kind: "verified",
    });

    // When one independent association is removed or substituted at a time
    const altered = (
      change: (event: HistoryEvent) => HistoryEvent,
    ): HistoryCheckpoint => ({
      ...checkpoint,
      records: checkpoint.records.map((record) => ({
        ...record,
        event: change(record.event),
      })),
    });
    const candidateOne = attempts[0]!.candidateRef!;
    const differentReview = altered((event) =>
      event.kind === "policy-review" &&
      event.phase === "code" &&
      event.round === 2
        ? { ...event, candidateRef: candidateOne }
        : event,
    );
    const staleCheck = altered((event) =>
      event.kind === "check-completed" &&
      event.phase === "code" &&
      event.round === 2
        ? { ...event, candidateRef: candidateOne }
        : event,
    );
    const omittedObligation = altered((event) =>
      event.kind === "policy-review" &&
      event.phase === "code" &&
      event.round === 2
        ? {
            ...event,
            evaluation: {
              ...event.evaluation,
              review: { ...event.evaluation.review, rechecks: [] },
            },
          }
        : event,
    );

    // Then each altered observation refuses specifically and produces no additional effects
    for (const [invalid, reason] of [
      [
        { ...evidence, planRef: `sha256:${"f".repeat(64)}` },
        "foreign-plan-reference",
      ],
      [{ ...evidence, planRef: probe.drafts[0]!.ref }, "stale-plan-reference"],
      [
        { ...evidence, checkpoint: differentReview },
        "final-review-candidate-mismatch",
      ],
      [{ ...evidence, checkpoint: staleCheck }, "stale-final-check"],
      [
        { ...evidence, checkpoint: omittedObligation },
        "incomplete-review-obligations",
      ],
    ] as const)
      expect(verifyPolicyCandidate(invalid, sha256)).toEqual({
        kind: "refused",
        reason,
      });
    expect(probe.read()).toEqual(read);
    expect(requests).toHaveLength(3);
    expect(fixture.git("diff", "--no-ext-diff", "HEAD")).toBe(digest);
  },
  9_500,
);

test("refuses a branch movement during independent review on the real Git checkout", async (context) => {
  // Given an independent review of a checked candidate
  const fixture = historyFixture(context);
  const probe = codeProbe(fixture, {
    image: javaImage,
    requirement,
    plan,
    edits: [edit],
    baselineCheck: () => passing,
  });
  const ports = {
    ...fixture.workspace,
    history: probe.history,
    check: () => passing,
    ask: async () => {
      fixture.git("branch", "drifted", "HEAD");
      fixture.git("symbolic-ref", "HEAD", "refs/heads/drifted");
      return clean;
    },
  };

  // When the branch changes while the reviewer is responding
  const outcome = await verifyAndCorrect({ ...probe.command, ports });

  // Then checkout drift is explicit and the review is never recorded
  expect(outcome, outcome.summary).toMatchObject({
    kind: "stopped",
    summary: "checkout-pin-mismatch",
    codeReviews: [],
  });
  const read = probe.read();
  expect(
    read.kind === "verified" &&
      read.checkpoint.records.some(
        ({ event }) => event.kind === "workspace-refused",
      ),
  ).toBe(true);
});

test("keeps an omitted Wallet submission test available for a checked correction", async (context) => {
  // Given a prepared source edit and a plan that also permits a new test main
  const fixture = historyFixture(context, "nested");
  const submission = "src/test/java/SubmissionTests.java";
  const task = { ...plan.tasks[0]!, files: [fixture.production, submission] };
  const prepared = codeProbe(fixture, {
    image: javaImage,
    requirement,
    plan: { ...plan, tasks: [task] },
    edits: [{ ...fix, path: fixture.production }],
    baselineCheck: () => passing,
  });
  const missing = { passed: false, output: "Missing SubmissionTests.java" };
  const requests: Request[] = [];
  const ports = {
    ...fixture.workspace,
    history: prepared.history,
    check: () => (fixture.workspace.read()[submission] ? passing : missing),
    ask: async (request: Request) => {
      requests.push(request);
      if (request.role === "corrector")
        return {
          ...policies,
          summary: "Add the missing test.",
          edits: [{ path: submission, content: "class SubmissionTests {}" }],
        };
      return request.taskId === "candidate-1"
        ? clean
        : { ...clean, rechecks: [] };
    },
  };

  // When the checker reports a missing test on the first candidate
  const outcome = await verifyAndCorrect({ ...prepared.command, ports });

  // Then the reviewer sees the failure, the corrector sees a missing editable file, and both run again
  expect(outcome, outcome.summary).toMatchObject({
    kind: "ready",
    checks: [missing, passing],
  });
  expect(requests.map(({ role }) => role)).toEqual([
    "codeReviewer",
    "corrector",
    "codeReviewer",
  ]);
  expect(requests[0]!.prompt).toContain(missing.output);
  expect(requests[1]!.prompt).toContain(JSON.stringify(submission) + ": null");
  expect(requests[2]!.prompt).toContain("class SubmissionTests {}");
  expect(requests[2]!.prompt).toContain("newFileDirectories");
  expect(requests[2]!.prompt).toContain("uncommitted");
  expect(fixture.workspace.changed()).toContain(submission);
});

test("keeps all replies when an owner decision withholds the entire proposed correction", async (context) => {
  // Given two material issues on the same candidate
  const fixture = historyFixture(context);
  const probe = codeProbe(fixture, {
    image: javaImage,
    requirement,
    plan,
    edits: [edit],
    baselineCheck: () => passing,
  });
  const before = fixture.workspace.read();
  const responses = [
    {
      id: "limit",
      decision: "fixed",
      evidence: "Proposed a smaller value.",
      verification: "Run CounterTest.",
    },
    {
      id: "range",
      decision: "decision-requested",
      question: "Which range applies?",
      impact: "The new bound may exclude valid values.",
    },
  ];
  const ports = {
    ...fixture.workspace,
    history: probe.history,
    check: () => passing,
    ask: async (request: Request) =>
      request.role === "corrector"
        ? {
            ...policies,
            edits: [fix],
            responses,
            summary: "Wait for the operator before changing the bound.",
          }
        : {
            ...clean,
            findings: [
              finding,
              {
                ...finding,
                id: "range",
                duplicateKey: "range",
                issue: "The maximum needs an owner decision.",
              },
            ],
          },
  };
  // When the corrector marks one item fixed but asks about the other
  const result = await verifyAndCorrect({ ...probe.command, ports });
  // Then neither proposed edit nor claimed fix is accepted
  expect(result, result.summary).toMatchObject({
    kind: "stopped",
    budget: { reasons: expect.arrayContaining(["owner-choice"]) },
    corrections: [{ files: [] }],
  });
  expect(fixture.workspace.read()).toEqual(before);
  expect(result.codeComments.some((c) => c.status === "resolved")).toBe(false);
  const saved = probe.read();
  if (saved.kind !== "verified") throw Error(saved.reason);
  expect(saved.checkpoint.records.map((r) => r.event)).toContainEqual(
    expect.objectContaining({
      kind: "policy-responses",
      withheldPaths: [production],
      responses,
    }),
  );
  expect(
    saved.checkpoint.records.some((r) => r.event.kind === "edit-intent"),
  ).toBe(false);
});

test.for([
  { location: `${production}#value`, projection: "targeted" },
  { location: "Counter value method", projection: "full" },
])(
  "retains cited files for an unedited response at $location",
  async ({ location, projection }, context) => {
    // Given a disputed report and evidence in a separate file
    const fixture = historyFixture(context);
    const probe = codeProbe(fixture, {
      image: javaImage,
      requirement,
      plan,
      edits: [edit],
      baselineCheck: () => passing,
    });
    const requests: Request[] = [];
    const ports = {
      ...fixture.workspace,
      history: probe.history,
      check: () => passing,
      ask: async (request: Request) => {
        requests.push(request);
        if (request.role === "corrector")
          return {
            ...policies,
            edits: [],
            responses: [
              {
                id: "limit",
                decision: "declined",
                evidence: "README.md describes the demonstration.",
                verification: "Inspect the example and value method.",
              },
            ],
            summary: "Keep the example.",
          };
        if (request.taskId === "candidate-1")
          return { ...clean, findings: [{ ...finding, location }] };
        return {
          ...clean,
          rechecks: [
            {
              id: "limit",
              decision: "resolved",
              evidence: "The value matches the documented example.",
              verification: "Compared the supplied method and example.",
            },
          ],
        };
      },
    };
    // When the original check is reused for the unchanged candidate
    const result = await verifyAndCorrect({ ...probe.command, ports });
    // Then the reviewer can inspect the complete method and the cited file
    expect(result, result.summary).toMatchObject({
      kind: "ready",
      checks: [passing],
    });
    const prompt = requests.at(-1)!.prompt;
    const body = JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2));
    expect(body.history).toMatchObject({ projection, delta: { noEdit: true } });
    expect(body.repositoryFiles).toMatchObject({
      [production]: edit.content,
      "README.md": "Counter demonstration\n",
    });
  },
);
