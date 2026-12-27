import { expect, it, vi } from "vitest";
import { evaluatePlanAuthorization } from "../../../src/domain/plans/lifecycle.js";
import {
  authorizeRecordedPlan,
  type PlanAuthorizationIntent,
} from "../../../src/domain/plans/transition.js";
import {
  approvedJvmPlan,
  jvmDraftApprovalScenario,
  jvmPlanTime,
  savedJvmDraft,
} from "../../fixtures/jvm-approval.js";

const rejected = { kind: "rejected", reason: "invalid-plan" };

it("authorizes a JVM approval only from a separate current snapshot", () => {
  // given: an approved plan and a current observation from the trusted reader
  const { command, context, currentApproval } = approvedJvmPlan();
  const readCurrentApproval = vi.fn(context.readCurrentApproval);
  const { questions, ...state } = structuredClone(command.state);
  const reordered = { ...command, state: { questions, ...state } };

  // when: the same decision is evaluated without and with the trusted reader
  expect(evaluatePlanAuthorization(command)).toEqual(rejected);
  expect(evaluatePlanAuthorization({ ...command, ...context })).toEqual(
    rejected,
  );
  const result = evaluatePlanAuthorization(reordered, {
    ...context,
    readCurrentApproval,
  });

  // then: authorization carries the exact immutable version and state used for replay
  if (result.kind !== "eligible" || result.verifiedApproval === undefined) {
    throw Error("No verified JVM approval");
  }
  expect(result).toEqual({
    kind: "eligible",
    planRef: command.planRef,
    verifiedApproval: {
      state: currentApproval.state,
      stateVersion: context.expectedStateVersion,
    },
  });
  expect(readCurrentApproval).toHaveBeenCalledExactlyOnceWith(
    command.state.runId,
  );
  expect(Object.isFrozen(result.verifiedApproval.state.history[0])).toBe(true);
  expect(Object.isFrozen(currentApproval.state.history[0])).toBe(false);
  expect(
    evaluatePlanAuthorization(
      { ...command, ...context },
      { ...context, readCurrentApproval },
    ),
  ).toEqual(rejected);
  expect(readCurrentApproval).toHaveBeenCalledTimes(1);
});

it("requires a recorded approval and an independently supplied effect version", () => {
  // given: a reviewed JVM revision and a separate valid approval lookup
  const { command, context } = approvedJvmPlan();
  const reviewed = jvmDraftApprovalScenario().command.state;
  const readCurrentApproval = vi.fn(context.readCurrentApproval);

  // when: the state only has a review or the effect supplies no usable version
  const unapproved = evaluatePlanAuthorization(
    { ...command, state: reviewed },
    {
      ...context,
      readCurrentApproval,
    },
  );
  const unversioned = evaluatePlanAuthorization(command, {
    expectedStateVersion: Number.NaN,
    readCurrentApproval,
  });

  // then: the trusted lookup is only needed for a recorded approval at a known version
  expect(unapproved).toEqual(rejected);
  expect(unversioned).toEqual(rejected);
  expect(readCurrentApproval).not.toHaveBeenCalled();
});

it("requires a fresh read matching the effect version for each decision", () => {
  // given: the same approval survives an unrelated version advance
  const { command, context, currentApproval } = approvedJvmPlan();
  const refreshedVersion = context.expectedStateVersion + 1;
  const readCurrentApproval = vi
    .fn(context.readCurrentApproval)
    .mockReturnValueOnce(currentApproval)
    .mockReturnValue({
      ...currentApproval,
      facts: {
        ...currentApproval.facts,
        review: {
          ...currentApproval.facts.review,
          stateVersion: refreshedVersion,
        },
      },
    });

  // when: the decision sees the same version, then a later version, then refreshes
  expect(
    evaluatePlanAuthorization(command, { ...context, readCurrentApproval })
      .kind,
  ).toBe("eligible");
  expect(
    evaluatePlanAuthorization(command, { ...context, readCurrentApproval }),
  ).toEqual(rejected);
  expect(
    evaluatePlanAuthorization(command, {
      expectedStateVersion: refreshedVersion,
      readCurrentApproval,
    }),
  ).toMatchObject({
    kind: "eligible",
    verifiedApproval: { stateVersion: refreshedVersion },
  });

  // then: every evaluation fetched the current approval for the run
  expect(readCurrentApproval.mock.calls).toEqual(
    Array.from({ length: 3 }, () => [command.state.runId]),
  );
});

it("rejects a matching plan reference when the complete current state differs", () => {
  // given: an approved revision with a different approval time under the same plan reference
  const { command, context, currentApproval } = approvedJvmPlan();
  const active = command.state.history[0]!;
  const changed = {
    ...command.state,
    history: [
      { ...active, approval: { ...active.approval!, at: jvmPlanTime(8) } },
    ],
  };

  // when: the caller supplies the changed record but the reader observes the original state
  const readCurrentApproval = vi.fn(() => currentApproval);
  const result = evaluatePlanAuthorization(
    { ...command, state: changed },
    { ...context, readCurrentApproval },
  );

  // then: valid receipt, proof and reference cannot replace equality of current state
  expect(result).toEqual(rejected);
  expect(readCurrentApproval).toHaveBeenCalledExactlyOnceWith(
    command.state.runId,
  );
});

it("replays the draft review against the complete same-tick question history", () => {
  // given: a verified approval that covers one answered question
  const question = {
    id: "scope",
    generation: 1,
    askedAt: jvmPlanTime(1),
    consequence: "Health response",
    recommendation: "Keep current status",
    answer: {
      text: "Keep current status",
      kind: "clarification",
      at: jvmPlanTime(1),
    },
  } as const;
  const { command, context, currentApproval } = approvedJvmPlan({
    ...savedJvmDraft(),
    questions: [question],
  });
  expect(evaluatePlanAuthorization(command, context).kind).toBe("eligible");
  const changed = {
    ...command.state,
    questions: [
      {
        ...question,
        answer: { ...question.answer, text: "Change health status" },
      },
    ],
  };

  // when: the command and lookup agree on the changed answer under the same ref and timestamp
  const result = evaluatePlanAuthorization(
    { ...command, state: changed },
    {
      ...context,
      readCurrentApproval: () => ({ ...currentApproval, state: changed }),
    },
  );

  // then: re-verification of the original review scope rejects the changed answer
  expect(result).toEqual(rejected);
});

it("requires the observed baseline, independently verified settlement and human proof on replay", () => {
  // given: an approved plan with one fact missing or different per observation
  const { command, context, currentApproval } = approvedJvmPlan();
  const { facts } = currentApproval;
  const { review, authority } = facts;
  const changed = [
    null,
    {
      ...currentApproval,
      facts: { ...facts, authority: { ...authority, operator: "other-owner" } },
    },
    {
      ...currentApproval,
      facts: { ...facts, authority: { ...authority, proofId: "other-proof" } },
    },
    {
      ...currentApproval,
      facts: { ...facts, review: { ...review, baseline: "c".repeat(40) } },
    },
    {
      ...currentApproval,
      facts: {
        ...facts,
        review: { ...review, stateVersion: context.expectedStateVersion - 1 },
      },
    },
    {
      ...currentApproval,
      facts: {
        ...facts,
        review: {
          ...review,
          freshThread: { ...review.freshThread, threadId: "other-thread" },
        },
      },
    },
    {
      ...currentApproval,
      facts: {
        ...facts,
        review: {
          ...review,
          settlement: { ...review.settlement, receiptId: "unverified-receipt" },
        },
      },
    },
  ];

  // when: each observation is used to evaluate the plan
  // then: none can replay the original verified approval
  for (const observed of changed) {
    const readCurrentApproval = vi.fn(() => observed);
    expect(
      evaluatePlanAuthorization(command, { ...context, readCurrentApproval }),
    ).toEqual(rejected);
    expect(readCurrentApproval).toHaveBeenCalledExactlyOnceWith(
      command.state.runId,
    );
  }
});

it("checks current caller authority separately from the historical approval proof", async () => {
  // given: a valid historical approval and a current request from a different actor
  const { command, context, authority } = approvedJvmPlan();
  const verify = vi.fn(async () => ({ kind: "verified" as const }));

  // when: that actor tries to authorize the approved plan
  const result = await authorizeRecordedPlan(
    {
      command,
      expectedStateVersion: context.expectedStateVersion,
      authority: { ...authority, actor: "other-actor" },
    },
    { readCurrentApproval: context.readCurrentApproval, verify },
  );

  // then: the actor cannot pass the current authorization gate
  expect(result).toEqual({ kind: "rejected", reason: "invalid-authority" });
  expect(verify).not.toHaveBeenCalled();
});

it("uses the verified snapshot in the guard and rejects a version advance either side of the read", async () => {
  // given: the effect, application lookup and guard initially agree
  const { command, context, currentApproval, authority, receipt } =
    approvedJvmPlan();
  const request = {
    command,
    expectedStateVersion: context.expectedStateVersion,
    authority,
  };
  let storedVersion = context.expectedStateVersion;
  const observe = () => ({
    ...currentApproval,
    facts: {
      ...currentApproval.facts,
      review: { ...currentApproval.facts.review, stateVersion: storedVersion },
    },
  });
  const readCurrentApproval = vi.fn(observe);
  const verify = vi.fn(async (intent: PlanAuthorizationIntent) => ({
    kind:
      intent.expectedStateVersion === storedVersion
        ? ("verified" as const)
        : ("conflict" as const),
  }));
  const port = { readCurrentApproval, verify };

  // when: the store advances after the reader captures its snapshot
  readCurrentApproval.mockImplementationOnce(() => {
    const snapshot = observe();
    storedVersion++;
    return snapshot;
  });
  const afterRead = await authorizeRecordedPlan(request, port);
  const beforeRead = await authorizeRecordedPlan(request, port);
  const refreshed = await authorizeRecordedPlan(
    { ...request, expectedStateVersion: storedVersion },
    port,
  );

  // then: the guard rejects the first race and the read rejects the second without calling the guard
  expect(afterRead).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(beforeRead).toEqual(rejected);
  expect(refreshed).toEqual({ kind: "authorized", planRef: command.planRef });
  expect(readCurrentApproval).toHaveBeenCalledTimes(3);
  const intent = {
    state: currentApproval.state,
    expectedStateVersion: context.expectedStateVersion,
    planRef: command.planRef,
    repository: command.repository,
    head: command.head,
    authority,
    reviewReceiptId: receipt.id,
    approvalProofId: currentApproval.facts.authority.proofId,
  };
  expect(verify.mock.calls).toEqual([
    [intent],
    [{ ...intent, expectedStateVersion: storedVersion }],
  ]);
});
