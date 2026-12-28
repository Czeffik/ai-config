import { describe, expect, it } from "vitest";
import {
  buildHistoryPacket,
  type HistoryPacketInput,
} from "../../../../src/domain/review/history/packets.js";
import { recordReview } from "../../../../src/domain/review/history/rounds.js";
import { ports } from "./packet-fixture.js";
import { file, pin, snapshot } from "./snapshot-fixture.js";
import { scope } from "./wallet-fixture.js";

const source = "src/Counter.java";
const test = "test/CounterTest.java";
const files = [
  file(source, "class Counter {}"),
  file(test, "class CounterTest {}"),
];
const planScope = {
  ...scope,
  artifact: "plan" as const,
  milestone: "planning",
  criteria: ["Checks zero."],
};
const priorPlan = {
  goal: "Reject zero.",
  acceptanceCriteria: planScope.criteria,
  tasks: [
    {
      id: "counter",
      files: [source],
      contextFiles: [],
      dependsOn: [],
      summary: "Edit source.",
    },
  ],
  solution: "Check zero.",
  tests: ["Exercise zero."],
};

function reviewedDraft() {
  const baseline = snapshot({ scope: planScope, files, approvedPlanRef: null });
  const first = snapshot({
    scope: planScope,
    files,
    approvedPlanRef: null,
    baselineRef: baseline.ref,
    plan: priorPlan,
  });
  const input: HistoryPacketInput = {
    baseline,
    current: first,
    previous: null,
    check: null,
    rounds: [],
    role: "planReviewer",
    authority: {
      scope: planScope,
      pin,
      baselineRef: baseline.ref,
      previousRef: null,
      approvedPlanRef: null,
      recipe: baseline.recipe,
      editablePaths: [source, test],
      contractPaths: [],
      checkPaths: [],
    },
    instructions: "Review the proposed plan independently.",
    schema: { type: "object" },
  };
  const initial = buildHistoryPacket(input, ports);
  if (initial.kind !== "packet" || !initial.prepared)
    throw Error("Missing first draft packet.");
  const rejected = recordReview(initial.prepared, {
    candidateRef: first.ref,
    attempt: { id: "plan-review-1", role: "planReviewer", usageKnown: null },
    findings: [
      {
        priority: "must-fix",
        location: "acceptanceCriteria",
        issue: "Positive examples are missing.",
        fix: "Check one.",
      },
    ],
    rechecks: [],
  });
  if (rejected.kind !== "recorded") throw Error(rejected.reason);
  return { input, first, rejected };
}

describe("plan revision evidence", () => {
  it.each([
    {
      criteria: ["Checks zero and one."],
      context: [],
      reason: "changed-criteria",
    },
    {
      criteria: planScope.criteria,
      context: [test],
      reason: "changed-plan-scope",
    },
  ])(
    "widens a reviewed plan revision on $reason",
    ({ criteria, context, reason }) => {
      // given: the saved rejected draft and a new approved-scope proposal
      const { input, first, rejected } = reviewedDraft();
      const revised = {
        ...priorPlan,
        acceptanceCriteria: criteria,
        tasks: [{ ...priorPlan.tasks[0]!, contextFiles: context }],
        solution: "Check zero and one.",
      };
      const scope = { ...planScope, criteria };
      const second = snapshot({
        ...first,
        scope,
        parentRef: first.ref,
        plan: revised,
      });

      // when: the planner requests revision and the next reviewer verifies a changed draft
      const planner = buildHistoryPacket(
        { ...input, role: "planner", rounds: [rejected.round] },
        ports,
      );
      const review = buildHistoryPacket(
        {
          ...input,
          authority: { ...input.authority, scope, previousRef: first.ref },
          current: second,
          previous: first,
          rounds: [rejected.round],
        },
        ports,
      );

      // then: the full prior draft and original objection remain available
      expect(planner).toMatchObject({
        kind: "packet",
        projection: "full",
        prompt: expect.stringContaining("Positive examples are missing."),
      });
      expect(review).toMatchObject({
        kind: "packet",
        projection: "full",
        reason,
      });
      if (review.kind !== "packet" || !review.prepared)
        throw Error("Missing follow-up review.");
      expect(review.prompt).toContain("Exercise zero.");
      expect(review.prompt).toContain("Check zero and one.");
      const contents: unknown = JSON.parse(
        review.prompt
          .split("\n<history-data>\n")[1]
          ?.split("\n</history-data>")[0] ?? "",
      );
      expect(contents).toMatchObject({
        plan: {
          path: "plan.json",
          content: review.prepared.packet.files["plan.json"],
        },
      });
      expect(review.prompt).toContain(
        "complete current lines with their original indentation",
      );
      expect(review.prepared.packet.delta[0]).toMatchObject({
        path: "plan.json",
        before: expect.stringContaining("Check zero."),
        after: expect.stringContaining("Check zero and one."),
      });
      const recorded = recordReview(review.prepared, {
        candidateRef: second.ref,
        attempt: {
          id: "plan-review-2",
          role: "planReviewer",
          usageKnown: null,
        },
        findings: [],
        rechecks: [
          {
            id: rejected.round.findings[0]!.id,
            decision: "resolved",
            reason: "The revised solution now checks one.",
            evidence: {
              path: "plan.json",
              excerpt: '  "solution": "Check zero and one.",',
            },
          },
        ],
      });
      expect(recorded).toMatchObject({ kind: "recorded", blocking: [] });
    },
  );
});
