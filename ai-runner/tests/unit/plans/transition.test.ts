import { expect, it } from "vitest";
import {
  transitionPlan,
  authorizeRecordedPlan,
  type PlanAuthorizationIntent,
  type PlanTransitionIntent,
} from "../../../src/domain/plans/transition.js";
import { fixture as approvedPlan } from "../delivery/fixtures.js";
import { planningQuestion } from "./fixtures.js";

it("rejects malformed approval before calling the store", async () => {
  // given: an approval without authority
  const request = {
    action: "approve",
    command: {},
    expectedStateVersion: 1,
    eventId: "event",
  };
  // when: the caller submits that approval
  const result = await transitionPlan(request, {
    async apply() {
      throw Error("malformed approval reached storage");
    },
  });
  // then: validation fails before any write
  expect(result).toEqual({ kind: "rejected", reason: "invalid-command" });
});

it("does not write when the supplied identity differs from the command operator", async () => {
  // given: a caller claiming another operator
  const request = {
    ...planningQuestion(),
    authority: { actor: "other", proofId: "session" },
  };
  // when: the caller tries to open a planning question
  const result = await transitionPlan(request, {
    async apply() {
      throw Error("unauthorized decision reached storage");
    },
  });
  // then: a valid command fails the independent authority check
  expect(result).toEqual({ kind: "rejected", reason: "invalid-decision" });
});

it("requests one state and event in a compare-and-set transition", async () => {
  // given: an initial run and a store accepting an atomic transition
  const request = { ...planningQuestion(), expectedStateVersion: 4 };
  const previous = structuredClone(request.command.state);
  const writes: PlanTransitionIntent[] = [];
  // when: the owner opens a planning question
  const result = await transitionPlan(request, {
    async apply(intent) {
      writes.push(intent);
      return {
        kind:
          JSON.stringify(intent.previousState) === JSON.stringify(previous)
            ? "recorded"
            : "conflict",
      };
    },
  });
  // then: prior state, new state, version and event are submitted together once
  expect(result).toEqual({ kind: "recorded", eventId: "event" });
  expect(writes).toMatchObject([
    {
      runId: "run",
      expectedStateVersion: 4,
      event: {
        id: "event",
        kind: "asked",
        actor: "owner",
        planRef: null,
        reviewReceiptId: null,
      },
      authority: { actor: "owner", proofId: "session" },
      state: { questions: [{ id: "q" }] },
    },
  ]);
  expect(writes[0]!.previousState).toEqual(previous);
});

it("rejects an invalid plan before consulting the trusted store", async () => {
  // given: a caller without an approved plan
  const request = {
    command: {},
    expectedStateVersion: 1,
    authority: { actor: "owner", proofId: "human" },
  };
  // when: the caller requests authorization
  const result = await authorizeRecordedPlan(request, {
    async verify() {
      throw Error("invalid plan reached verification");
    },
  });
  // then: the rejection identifies the invalid plan
  expect(result).toEqual({ kind: "rejected", reason: "invalid-plan" });
});

it.each([
  ["verified", { kind: "authorized" }],
  ["conflict", { kind: "rejected", reason: "state-conflict" }],
] as const)(
  "checks the approved revision once when the store returns %s",
  async (kind, expected) => {
    // given: an eligible plan with independent review and human approval
    const { state, digest, planRef, operator, authority } = approvedPlan();
    const command = {
      state,
      digest,
      planRef,
      operator,
      repository: state.repository,
      head: state.head,
    };
    const reads: PlanAuthorizationIntent[] = [];
    // when: the store compares that exact revision and its evidence
    const result = await authorizeRecordedPlan(
      { command, expectedStateVersion: 3, authority },
      {
        readCurrentApproval() {
          throw Error("version 1 reached JVM approval lookup");
        },
        async verify(intent) {
          reads.push(intent);
          return { kind };
        },
      },
    );
    // then: only verified evidence authorizes a launch
    expect(reads).toEqual([
      {
        state,
        planRef,
        repository: state.repository,
        head: state.head,
        authority,
        expectedStateVersion: 3,
        reviewReceiptId: "plan-review",
        approvalProofId: "approval",
      },
    ]);
    expect(result).toEqual(
      kind === "verified" ? { ...expected, planRef } : expected,
    );
  },
);

it("reports a safe reason for malformed and conflicted transitions", async () => {
  // given: a concurrent writer has changed the stored plan
  const writes: PlanTransitionIntent[] = [];
  const port = {
    async apply(intent: PlanTransitionIntent) {
      writes.push(intent);
      return { kind: "conflict" as const };
    },
  };
  // when: the caller submits an empty command, then a valid planning question
  const malformed = await transitionPlan({}, port);
  expect(writes).toEqual([]);
  const request = planningQuestion();
  const result = await transitionPlan(request, port);
  // then: only the valid command reached the conflicting store
  expect(malformed).toEqual({ kind: "rejected", reason: "invalid-command" });
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(writes).toHaveLength(1);
  expect(writes[0]!.previousState).toEqual(request.command.state);
});

it("rejects whitespace event and authority identifiers before calling the store", async () => {
  // given: an otherwise valid question and a store that must stay untouched
  const base = planningQuestion();
  const port = {
    async apply() {
      throw Error("malformed question reached storage");
    },
  };
  // when: one identifier contains only whitespace
  const missingEvent = await transitionPlan({ ...base, eventId: "  " }, port);
  const missingProof = await transitionPlan(
    { ...base, authority: { actor: "owner", proofId: "  " } },
    port,
  );
  // then: neither command requests storage
  expect(missingEvent).toEqual({ kind: "rejected", reason: "invalid-command" });
  expect(missingProof).toEqual({ kind: "rejected", reason: "invalid-command" });
});
