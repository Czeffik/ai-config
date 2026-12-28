import { describe, expect, it } from "vitest";
import { deliverLocal } from "../../../../src/domain/local.js";
import {
  lastHistoryEvent,
  latestHistorySnapshot,
} from "../../../../src/domain/review/history/checkpoints.js";
import {
  openLocalHistory,
  planningBaseline,
} from "../../../../src/domain/review/history/workflow.js";
import {
  analysis,
  blockingReview,
  cleanReview,
  draft,
  fixedMissingOrder,
  passing,
  plan,
  requirement,
  resolvedMissingOrder,
  source,
} from "../../local-fixture.js";
import { finding, reply, report } from "../../local-review-fixture.js";
import { localHistoryFixture } from "./local-policy-fixture.js";

const planCalls = [
  "analyst",
  "planner",
  "planReviewer",
  "planner",
  "planReviewer",
];
const revised = { ...plan, solution: "Use an index and check missing orders." };
const revision = [
  analysis,
  draft(plan),
  blockingReview,
  draft(revised, { responses: [fixedMissingOrder] }),
];

describe("local review evidence", () => {
  it.each(["history-missing", "stale-cursor"] as const)(
    "refuses %s before starting a role",
    async (reason) => {
      // given: the store cannot provide evidence for the expected cursor
      const fixture = localHistoryFixture([]);
      const history = fixture.ports.history;
      const ports = {
        ...fixture.ports,
        history: {
          ...history,
          store: {
            ...history.store,
            read: () => ({ kind: "refused", reason }) as const,
          },
        },
      };

      // when: delivery opens its review history
      const result = await deliverLocal(requirement, ports);

      // then: the checkpoint failure appears without a role start or approval
      expect(result).toMatchObject({
        kind: "stopped",
        summary: expect.stringContaining(reason),
      });
      expect(fixture.effects).toEqual([]);
    },
  );

  it("keeps a recognizable credential from the baseline check out of history", async () => {
    // given: the baseline check returns output that cannot be recorded
    const output = "password=private-local-example";
    const fixture = localHistoryFixture([], {
      baselineCheck: { passed: false, output },
    });

    // when: delivery checks the baseline
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the refusal carries no credential and prevents any role start
    expect(result).toMatchObject({
      kind: "stopped",
      summary: expect.stringContaining("unsafe-evidence"),
    });
    expect(
      JSON.stringify({ result, history: fixture.checkpoint() }),
    ).not.toContain(output);
    expect(fixture.effects).toEqual([]);
  });

  it("withholds approval when the independent review omits a material recheck", async () => {
    // given: the planner claims a correction and the reviewer submits no recheck
    const fixture = localHistoryFixture([...revision, cleanReview]);

    // when: delivery evaluates the follow-up
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the material finding remains open and no approval is sought
    expect(result).toMatchObject({
      kind: "stopped",
      planComments: [
        {
          id: fixedMissingOrder.id,
          material: true,
          status: "open",
          rechecks: [],
        },
      ],
      budget: {
        reasons: expect.arrayContaining(["unchanged-finding", "plan-limit"]),
      },
    });
    expect(fixture.effects).toEqual(planCalls);
    const checkpoint = fixture.checkpoint();
    expect(
      checkpoint.records.filter(({ event }) => event.kind === "policy-review"),
    ).toHaveLength(2);
    expect(
      lastHistoryEvent(checkpoint, "approval-intent", "plan"),
    ).toBeUndefined();
  });

  it("records the refusal against the exact revised plan and retains unknown role usage", async () => {
    // given: independent review accepts the planner's correction
    const fixture = localHistoryFixture([...revision, resolvedMissingOrder]);

    // when: the approval port declines the revised plan
    const result = await deliverLocal(requirement, fixture.ports);

    // then: approval and review refer to the same snapshot with no implementation
    expect(result).toMatchObject({
      kind: "stopped",
      plan: revised,
      summary: "The reviewed plan was declined.",
    });
    expect(fixture.effects).toEqual([...planCalls, "approve"]);
    expect(fixture.plans).toEqual([revised]);
    const [planRef] = fixture.approvalRefs;
    expect(planRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    const checkpoint = fixture.checkpoint();
    expect(
      checkpoint.snapshots.find(({ ref }) => ref === planRef)?.plan,
    ).toEqual(revised);
    expect(
      lastHistoryEvent(checkpoint, "policy-review", "plan")?.event,
    ).toMatchObject({
      candidateRef: planRef,
      attemptId: "planReviewer.plan-2",
      evaluation: { review: resolvedMissingOrder },
    });
    expect(
      lastHistoryEvent(checkpoint, "approval-observed", "plan")?.event,
    ).toMatchObject({
      planRef,
      decision: "declined",
    });

    // and: reservation and settlement share attempt IDs while usage remains unknown
    const events = checkpoint.records.map(({ event }) => event);
    const started = events.filter((event) => event.kind === "attempt-started");
    const completed = events.filter(
      (event) => event.kind === "attempt-completed",
    );
    expect(started.map(({ attemptId, role }) => ({ attemptId, role }))).toEqual(
      result.attempts.map(({ attemptId, role }) => ({ attemptId, role })),
    );
    expect(completed).toMatchObject(
      result.attempts.map(({ attemptId }) => ({
        attemptId,
        status: "completed",
        usageKnown: false,
      })),
    );
  });

  it("records a declined advisory response without replacing the unchanged plan snapshot", async () => {
    // given: an advisory improvement and a planner who contests it without a revision
    const response = reply(finding.id, "declined");
    const fixture = localHistoryFixture([
      analysis,
      draft(plan),
      report([finding]),
      draft(plan, { responses: [response] }),
    ]);

    // when: delivery retains the reviewed candidate and presents it for approval
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the response belongs to the original snapshot and the plan is declined
    expect(result.summary).toBe("The reviewed plan was declined.");
    expect(fixture.effects).toEqual([...planCalls.slice(0, -1), "approve"]);
    const checkpoint = fixture.checkpoint();
    const [planRef] = fixture.approvalRefs;
    expect(
      lastHistoryEvent(checkpoint, "policy-review", "plan")?.event,
    ).toMatchObject({
      candidateRef: planRef,
    });
    expect(
      lastHistoryEvent(checkpoint, "policy-responses", "plan")?.event,
    ).toMatchObject({
      candidateRef: planRef,
      attemptId: "planner.plan-2",
      responses: [response],
    });
    const revisions = checkpoint.records.filter(
      ({ event }) =>
        event.kind === "snapshot" && event.candidateRef === planRef,
    );
    expect(revisions).toHaveLength(1);
  });

  it("retains the Wallet layout and declared contracts across planning rounds", async () => {
    // given: a Wallet plan that needs to specify the payment limit
    const wallet = "src/main/java/desk/domain/Wallet.java";
    const submission = "src/test/java/SubmissionTests.java";
    const publicChecks = "src/test/java/PublicChecks.java";
    const cli = "src/main/java/desk/interfaces/Cli.java";
    const files = {
      [wallet]: "record Wallet(int balance) {}",
      "src/main/java/desk/Main.java": "class Main {}",
      [cli]: "class Cli {}",
      [publicChecks]: "class PublicChecks {}",
      "README.md": "Prepaid desk operator instructions",
      "TASK.md": "Charge and refund prepaid purchases",
    };
    const task = "Charge a Wallet within its payment limit.";
    const candidate = {
      ...plan,
      goal: task,
      solution: "Check the payment amount.",
      tasks: [
        {
          id: "wallet",
          summary: "Check Wallet payments",
          files: [wallet, submission, "README.md"],
          contextFiles: [cli, publicChecks, "TASK.md"],
          dependsOn: [],
        },
      ],
      acceptanceCriteria: ["Reject charges over the payment limit."],
      tests: ["Run PublicChecks and SubmissionTests."],
    };
    const finding = {
      ...blockingReview.findings[0],
      id: "payment-limit",
      duplicateKey: "payment-limit",
      location: "plan.json",
      issue: "The solution omits the payment limit.",
      rule: candidate.acceptanceCriteria[0],
      trigger: "The operator enters a charge above the limit.",
      consequence: "The purchase can exceed the allowed amount.",
      evidence: candidate.solution,
      fix: "Include the payment limit in the solution.",
      verification: "Inspect the revised solution.",
      milestoneReason: "The operator must be able to enforce the limit.",
    };
    const revised = { ...candidate, solution: "Check the payment limit." };
    const response = {
      id: finding.id,
      decision: "fixed",
      evidence: revised.solution,
      verification: finding.verification,
    };
    const fixture = localHistoryFixture(
      [
        analysis,
        draft(candidate),
        report([finding]),
        draft(revised, { responses: [response] }),
        report([], { rechecks: [{ ...response, decision: "resolved" }] }),
      ],
      { files },
    );

    // when: the planner and reviewer inspect the proposed revision
    const result = await deliverLocal(task, fixture.ports);

    // then: both follow-up prompts preserve the same paths and repository contracts
    expect(result.summary).toBe("The reviewed plan was declined.");
    expect(fixture.effects).toEqual([...planCalls, "approve"]);
    for (const { prompt, role } of fixture.requests.slice(3)) {
      const data = JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2));
      expect(data).toMatchObject({
        paths: expect.arrayContaining(Object.keys(files)),
        layout: {
          newFileDirectories: expect.arrayContaining([
            "src/main/java/desk/domain",
          ]),
        },
        delivery: expect.stringContaining("uncommitted"),
        repositoryFiles: {
          [cli]: files[cli],
          [publicChecks]: files[publicChecks],
          "TASK.md": files["TASK.md"],
        },
        history: {
          projection: role === "planner" ? "full" : "targeted",
          reason: expect.any(String),
          threads: [expect.objectContaining({ id: finding.id })],
        },
      });
    }
  });

  it("checks the latest observation when an edit returns to a stored snapshot", () => {
    // given: three ordered edits in a code scope with a fixed comparison base
    const fixture = localHistoryFixture([]);
    const ports = fixture.ports.history;
    const history = openLocalHistory(ports);
    const baseline = planningBaseline(history, ports, requirement, "Run Java");
    history.at({ phase: "code", round: 1 });
    const initial = history.capture({
      ...baseline,
      scope: {
        ...baseline.scope,
        artifact: "code",
        milestone: "aggregate:first,second,third",
      },
      approvedPlanRef: baseline.ref,
    });
    history.save(initial);
    const input = {
      ...initial,
      baselineRef: initial.ref,
    };
    const setLookup = (candidate: typeof initial, value: number) => {
      const edits = [
        {
          path: source,
          content: `class Orders { int lookup() { return ${value}; } }`,
        },
      ];
      return history.apply(
        candidate,
        input,
        edits,
        () => fixture.ports.apply(edits),
        `Set lookup result to ${value}.`,
      );
    };
    const first = setLookup(initial, 1);
    const second = setLookup(first, 2);
    const third = setLookup(second, 1);

    // when: delivery selects the latest chronological snapshot for checking
    const candidate = latestHistorySnapshot(fixture.checkpoint(), "code")!;
    history.check(candidate, () => passing);

    // then: the last edit and check refer to the stored first version
    const checkpoint = fixture.checkpoint();
    expect(candidate.ref).toBe(third.ref);
    expect(first.ref).toBe(third.ref);
    expect(second.ref).not.toBe(third.ref);
    expect(
      checkpoint.snapshots.filter(({ ref }) => ref === candidate.ref),
    ).toHaveLength(1);
    expect(
      lastHistoryEvent(checkpoint, "edit-observed", "code")?.event,
    ).toMatchObject({
      candidateRef: candidate.ref,
      summary: "Set lookup result to 1.",
    });
    expect(
      lastHistoryEvent(checkpoint, "check-completed", "code")?.event,
    ).toMatchObject({
      candidateRef: candidate.ref,
      ...passing,
    });
    expect(candidate.scope.milestone).toBe("aggregate:first,second,third");
  });
});

it("charges only the approval interaction to the human wait", async () => {
  // Given a journal that takes time to publish an approval intent and result
  const fixture = localHistoryFixture([analysis, draft(plan), cleanReview]);
  let now = 0;
  const { history } = fixture.ports;
  const ports = {
    ...fixture.ports,
    history: {
      ...history,
      store: {
        ...history.store,
        append(...args: Parameters<typeof history.store.append>) {
          if (args[1].kind.startsWith("approval-")) now += 1000;
          return history.store.append(...args);
        },
      },
    },
    approve: async () => {
      now += 3000;
      return false;
    },
  };
  // When the operator declines after three seconds
  const outcome = await deliverLocal(requirement, ports, {
    nowMs: () => now,
    startedAtMs: 0,
  });
  // Then the two seconds spent in journal writes only affect total time
  expect(now).toBe(5000);
  expect(outcome.budget?.approvalWaitSeconds).toBe(3);
});
