import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  transitionPlan,
  type PlanTransitionIntent,
  authorizeRecordedPlan,
  type PlanAuthorizationIntent,
} from "../../../src/domain/plans/transition.js";
import { validProfile } from "../../fixtures.js";
import {
  savePlan,
  reviewPlan,
  approvePlan,
  evaluatePlanAuthorization,
  replan,
  askQuestion,
  answerQuestion,
} from "../../../src/domain/plans/lifecycle.js";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const initial = () => ({
  runId: "run-1",
  repository: "/fixture/repo",
  head: "a".repeat(40),
  owner: "operator-1",
  revision: 0,
  history: [],
  questions: [],
});
const draft = () => ({
  author: "author",
  goal: "Deliver",
  constraints: [],
  acceptance: ["done"],
  cards: [
    { id: "card-1", outcome: "done", dependsOn: [], allowedFiles: ["src/**"] },
  ],
});
function saved() {
  const profile = validProfile();
  const result = savePlan({
    digest,
    state: initial(),
    operator: "operator-1",
    at: "2026-01-01T00:00:00Z",
    profile,
    plan: draft(),
  });
  if (result.kind !== "saved") throw new Error("fixture failed");
  return result.state;
}
describe("plan authorization", () => {
  it("requires independent review and human approval of the current bound reference", () => {
    // given: a saved plan
    const state = saved();
    const ref = state.history[0]!.ref;
    const base = {
      digest,
      state,
      planRef: ref,
      operator: "operator-1",
      at: "2026-01-01T00:01:00Z",
    };
    // when: approval or review is attempted without required evidence
    // then: unauthorized, stale and non-independent operations are rejected
    expect(approvePlan(base).kind).toBe("rejected");
    expect(
      reviewPlan({
        reviewReceiptId: "receipt",
        ...base,
        author: "author",
        reviewer: "author",
        findings: [],
      }).kind,
    ).toBe("rejected");
    expect(
      reviewPlan({
        reviewReceiptId: "receipt",
        ...base,
        planRef: "stale",
        author: "author",
        reviewer: "reviewer",
        findings: [],
      }).kind,
    ).toBe("rejected");
    expect(
      reviewPlan({
        reviewReceiptId: "receipt",
        ...base,
        author: "author",
        reviewer: "reviewer",
        findings: ["should-fix"],
      }).kind,
    ).toBe("rejected");
    const reviewed = reviewPlan({
      reviewReceiptId: "receipt",
      ...base,
      author: "author",
      reviewer: "reviewer",
      findings: ["nice-to-have"],
    });
    expect(reviewed.kind).toBe("reviewed");
    if (reviewed.kind !== "reviewed") return;
    expect(
      approvePlan({
        approvalProofId: "attestation",
        ...base,
        state: reviewed.state,
        operator: "other",
      }).kind,
    ).toBe("rejected");
    const approved = approvePlan({
      approvalProofId: "attestation",
      ...base,
      state: reviewed.state,
    });
    expect(approved.kind).toBe("approved");
    if (approved.kind !== "approved") return;
    expect(
      evaluatePlanAuthorization({
        digest,
        state: approved.state,
        planRef: ref,
        repository: state.repository,
        head: state.head,
        operator: "operator-1",
      }).kind,
    ).toBe("eligible");
    expect(
      evaluatePlanAuthorization({
        digest,
        state: approved.state,
        planRef: ref,
        repository: state.repository,
        head: "b".repeat(40),
        operator: "operator-1",
      }).kind,
    ).toBe("rejected");
  });
  it("invalidates an approved revision while preserving history", () => {
    // given: an approved revision
    const state = saved();
    const ref = state.history[0]!.ref;
    const base = {
      digest,
      state,
      planRef: ref,
      operator: "operator-1",
      at: "2026-01-01T00:01:00Z",
    };
    const reviewed = reviewPlan({
      reviewReceiptId: "receipt",
      ...base,
      author: "author",
      reviewer: "reviewer",
      findings: [],
    });
    if (reviewed.kind !== "reviewed") throw new Error("fixture failed");
    const approved = approvePlan({
      approvalProofId: "attestation",
      ...base,
      state: reviewed.state,
    });
    if (approved.kind !== "approved") throw new Error("fixture failed");
    // when: a requirement changes
    const changed = replan({
      ...base,
      state: approved.state,
      reason: "requirement changed",
    });
    // then: the prior snapshot remains inspectable but cannot authorize work
    expect(changed.kind).toBe("replanned");
    if (changed.kind !== "replanned") return;
    expect(changed.state.history).toHaveLength(1);
    expect(
      evaluatePlanAuthorization({
        digest,
        state: changed.state,
        planRef: ref,
        repository: state.repository,
        head: state.head,
        operator: "operator-1",
      }).kind,
    ).toBe("rejected");
  });
});

describe("planning questions", () => {
  it("blocks review until the current generation receives an owner answer", () => {
    // given: a saved draft and an unresolved question
    const state = saved();
    const planRef = state.history[0]!.ref;
    const base = {
      digest,
      state,
      operator: "operator-1",
      at: "2026-01-01T00:01:00Z",
    };
    const asked = askQuestion({
      ...base,
      questionId: "q",
      consequence: "scope",
      recommendation: "choose A",
    });
    if (asked.kind !== "asked") throw new Error("fixture failed");
    // when: review or stale answer is attempted
    // then: review is blocked until the question generation is answered
    expect(
      reviewPlan({
        reviewReceiptId: "receipt",
        ...base,
        state: asked.state,
        planRef,
        author: "author",
        reviewer: "reviewer",
        findings: [],
      }).kind,
    ).toBe("rejected");
    expect(
      answerQuestion({
        ...base,
        state: asked.state,
        questionId: "q",
        generation: 2,
        answer: "A",
        answerKind: "clarification",
      }).kind,
    ).toBe("rejected");
    const answered = answerQuestion({
      ...base,
      state: asked.state,
      questionId: "q",
      generation: 1,
      answer: "A",
      answerKind: "clarification",
    });
    if (answered.kind !== "answered") throw new Error("fixture failed");
    expect(
      reviewPlan({
        reviewReceiptId: "receipt",
        ...base,
        state: answered.state,
        planRef,
        author: "author",
        reviewer: "reviewer",
        findings: [],
      }).kind,
    ).toBe("reviewed");
  });
});

it("invalidates a draft when a planning answer changes requirements", () => {
  // given: a saved draft with an open question
  const state = saved();
  const planRef = state.history[0]!.ref;
  const base = {
    digest,
    state,
    operator: "operator-1",
    at: "2026-01-01T00:01:00Z",
  };
  const asked = askQuestion({
    ...base,
    questionId: "q",
    consequence: "scope",
    recommendation: "A",
  });
  if (asked.kind !== "asked") throw new Error("fixture failed");
  // when: the owner changes a requirement
  const answered = answerQuestion({
    ...base,
    state: asked.state,
    questionId: "q",
    generation: 1,
    answer: "B",
    answerKind: "requirement-change",
  });
  // then: the old snapshot remains but cannot be reviewed
  expect(answered.kind).toBe("answered");
  if (answered.kind !== "answered") return;
  expect(answered.state.history[0]!.status).toBe("invalidated");
  expect(
    reviewPlan({
      reviewReceiptId: "receipt",
      ...base,
      state: answered.state,
      planRef,
      author: "author",
      reviewer: "reviewer",
      findings: [],
    }).kind,
  ).toBe("rejected");
});

it("rejects corrupted stored approval whose reviewer is the plan author", () => {
  // given: a previously approved revision and corrupted review identity
  const state = saved();
  const planRef = state.history[0]!.ref;
  const base = {
    digest,
    state,
    operator: "operator-1",
    at: "2026-01-01T00:01:00Z",
  };
  const reviewed = reviewPlan({
    reviewReceiptId: "receipt",
    ...base,
    planRef,
    author: "author",
    reviewer: "reviewer",
    findings: [],
  });
  if (reviewed.kind !== "reviewed") throw new Error("fixture failed");
  const approved = approvePlan({
    approvalProofId: "attestation",
    ...base,
    state: reviewed.state,
    planRef,
  });
  if (approved.kind !== "approved") throw new Error("fixture failed");
  const prior = approved.state.history[0]!;
  const corrupted = {
    ...approved.state,
    history: [{ ...prior, review: { ...prior.review!, reviewer: "author" } }],
  };
  // when: authorization is requested
  // then: a malformed stored state cannot authorize a launch
  expect(
    evaluatePlanAuthorization({
      digest,
      state: corrupted,
      operator: "operator-1",
      planRef,
      repository: state.repository,
      head: state.head,
    }).kind,
  ).toBe("rejected");
});

it("rejects stale head and changed ownership during review and approval", () => {
  const state = saved();
  const planRef = state.history[0]!.ref;
  const base = {
    digest,
    state,
    operator: "operator-1",
    at: "2026-01-01T00:01:00Z",
    planRef,
  };
  expect(
    reviewPlan({
      reviewReceiptId: "receipt",
      ...base,
      state: { ...state, head: "b".repeat(40) },
      author: "author",
      reviewer: "reviewer",
      findings: [],
    }).kind,
  ).toBe("rejected");
  const reviewed = reviewPlan({
    reviewReceiptId: "receipt",
    ...base,
    author: "author",
    reviewer: "reviewer",
    findings: [],
  });
  if (reviewed.kind !== "reviewed") throw new Error("fixture failed");
  expect(
    approvePlan({
      approvalProofId: "attestation",
      ...base,
      state: { ...reviewed.state, head: "b".repeat(40) },
    }).kind,
  ).toBe("rejected");
  expect(
    approvePlan({
      approvalProofId: "attestation",
      ...base,
      operator: "other",
      state: { ...reviewed.state, owner: "other" },
    }).kind,
  ).toBe("rejected");
});
it("rejects blank requirements and duplicate scope patterns", () => {
  const profile = validProfile();
  profile.allowedFiles.push("tests/**");
  profile.cards[0]!.allowedFiles.push("tests/**");
  const base = {
    digest,
    state: initial(),
    operator: "operator-1",
    at: "2026-01-01T00:00:00Z",
    profile,
  };
  for (const plan of [
    { ...draft(), goal: "  " },
    { ...draft(), acceptance: ["  "] },
    { ...draft(), cards: [{ ...draft().cards[0]!, outcome: "  " }] },
    {
      ...draft(),
      cards: [{ ...draft().cards[0]!, allowedFiles: ["src/**", "src/**"] }],
    },
  ])
    expect(savePlan({ ...base, plan }).kind).toBe("rejected");
});
it("preserves conflict metadata and rejects foreign conflicts", () => {
  const profile = validProfile();
  const base = {
    digest,
    state: initial(),
    operator: "operator-1",
    at: "2026-01-01T00:00:00Z",
    profile,
  };
  const card = {
    ...draft().cards[0]!,
    definesContract: true,
    editConflicts: [],
  };
  expect(savePlan({ ...base, plan: { ...draft(), cards: [card] } }).kind).toBe(
    "saved",
  );
  expect(
    savePlan({
      ...base,
      plan: { ...draft(), cards: [{ ...card, editConflicts: ["other"] }] },
    }).kind,
  ).toBe("rejected");
});
it("preserves replan reason and rejects an older replacement", () => {
  const state = saved();
  const planRef = state.history[0]!.ref;
  const replanned = replan({
    digest,
    state,
    operator: "operator-1",
    at: "2026-01-02T00:00:00Z",
    planRef,
    reason: "changed",
  });
  if (replanned.kind !== "replanned") throw new Error("fixture failed");
  expect(replanned.state.history[0]).toMatchObject({
    invalidation: { reason: "changed", at: "2026-01-02T00:00:00Z" },
  });
  expect(
    savePlan({
      digest,
      state: replanned.state,
      operator: "operator-1",
      at: "2026-01-01T00:00:00Z",
      profile: validProfile(),
      plan: draft(),
    }).kind,
  ).toBe("rejected");
});
it("requires durable review and human approval evidence identifiers", () => {
  const state = saved();
  const planRef = state.history[0]!.ref;
  const base = {
    digest,
    state,
    operator: "operator-1",
    at: "2026-01-01T00:01:00Z",
    planRef,
  };
  expect(
    reviewPlan({
      ...base,
      author: "author",
      reviewer: "reviewer",
      findings: [],
    }).kind,
  ).toBe("rejected");
  const reviewed = reviewPlan({
    ...base,
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "receipt",
  });
  if (reviewed.kind !== "reviewed") throw new Error("fixture failed");
  expect(reviewed.state.history[0]!.review).toMatchObject({
    receiptId: "receipt",
  });
  expect(approvePlan({ ...base, state: reviewed.state }).kind).toBe("rejected");
  const approved = approvePlan({
    ...base,
    state: reviewed.state,
    approvalProofId: "attestation",
  });
  if (approved.kind !== "approved") throw new Error("fixture failed");
  expect(approved.state.history[0]!.approval).toMatchObject({
    proofId: "attestation",
  });
});
it("requires trusted state and both evidence bindings before launch authorization", async () => {
  const state = saved();
  const planRef = state.history[0]!.ref;
  const base = {
    digest,
    state,
    operator: "operator-1",
    at: "2026-01-01T00:01:00Z",
    planRef,
  };
  const reviewed = reviewPlan({
    ...base,
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "receipt",
  });
  if (reviewed.kind !== "reviewed") throw new Error("fixture failed");
  const approved = approvePlan({
    ...base,
    state: reviewed.state,
    approvalProofId: "attestation",
  });
  if (approved.kind !== "approved") throw new Error("fixture failed");
  const trusted = approved.state;
  const port = {
    verify: async (intent: PlanAuthorizationIntent) => ({
      kind:
        JSON.stringify(intent.state) === JSON.stringify(trusted) &&
        intent.reviewReceiptId === "receipt" &&
        intent.approvalProofId === "attestation"
          ? ("verified" as const)
          : ("conflict" as const),
    }),
  };
  const command = {
    digest,
    state: trusted,
    operator: "operator-1",
    planRef,
    repository: state.repository,
    head: state.head,
  };
  const authority = { actor: "operator-1", proofId: "current-session" };
  expect(
    (
      await authorizeRecordedPlan(
        { command, expectedStateVersion: 3, authority },
        port,
      )
    ).kind,
  ).toBe("authorized");
  const forged = {
    ...trusted,
    history: trusted.history.map((v) => ({
      ...v,
      review: v.review && { ...v.review, receiptId: "forged" },
    })),
  };
  expect(
    (
      await authorizeRecordedPlan(
        {
          command: { ...command, state: forged },
          expectedStateVersion: 3,
          authority,
        },
        port,
      )
    ).kind,
  ).toBe("rejected");
});
it("rejects forged prior state, absent evidence and replay through the atomic store", async () => {
  const draftState = saved();
  const planRef = draftState.history[0]!.ref;
  let stored = draftState;
  let revision = 1;
  const events = new Set<string>();
  const port = {
    apply: async (intent: PlanTransitionIntent) => {
      if (
        JSON.stringify(intent.previousState) !== JSON.stringify(stored) ||
        intent.expectedStateVersion !== revision ||
        events.has(intent.event.id) ||
        (intent.action === "review" &&
          intent.reviewReceiptId !== "trusted-review") ||
        (intent.action === "approve" &&
          intent.authority.proofId !== "human-approval")
      )
        return { kind: "conflict" as const };
      stored = intent.state;
      revision++;
      events.add(intent.event.id);
      return { kind: "recorded" as const };
    },
  };
  const base = {
    digest,
    state: draftState,
    operator: "operator-1",
    at: "2026-01-01T00:01:00Z",
    planRef,
  };
  const fake = reviewPlan({
    ...base,
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "invented",
  });
  if (fake.kind !== "reviewed") throw new Error("fixture failed");
  const approval = {
    action: "approve",
    command: { ...base, state: fake.state, approvalProofId: "human-approval" },
    expectedStateVersion: 1,
    eventId: "approve",
    authority: { actor: "operator-1", proofId: "human-approval" },
  };
  expect((await transitionPlan(approval, port)).kind).toBe("rejected");
  const review = {
    action: "review",
    command: {
      ...base,
      author: "author",
      reviewer: "reviewer",
      findings: [],
      reviewReceiptId: "trusted-review",
    },
    expectedStateVersion: 1,
    eventId: "review",
    authority: { actor: "operator-1", proofId: "session" },
    reviewReceiptId: "trusted-review",
  };
  expect(
    (await transitionPlan({ ...review, reviewReceiptId: "missing" }, port))
      .kind,
  ).toBe("rejected");
  expect((await transitionPlan(review, port)).kind).toBe("recorded");
  const legitimate = {
    ...approval,
    command: { ...base, state: stored, approvalProofId: "human-approval" },
    expectedStateVersion: 2,
  };
  expect(
    (
      await transitionPlan(
        {
          ...legitimate,
          authority: { actor: "operator-1", proofId: "forged" },
        },
        port,
      )
    ).kind,
  ).toBe("rejected");
  expect((await transitionPlan(legitimate, port)).kind).toBe("recorded");
  expect((await transitionPlan(legitimate, port)).kind).toBe("rejected");
});
it("rejects malformed history without throwing", () => {
  const state = saved();
  const first = state.history[0]!;
  const malformed = {
    ...state,
    revision: 2,
    history: [first, { ...first, revision: 2 }],
  };
  expect(
    savePlan({
      digest,
      state: malformed,
      operator: "operator-1",
      at: "2026-01-03T00:00:00Z",
      profile: validProfile(),
      plan: draft(),
    }).kind,
  ).toBe("rejected");
});
it("rejects earlier questions and timestamps with unsupported precision", () => {
  const state = saved();
  const base = {
    digest,
    state,
    operator: "operator-1",
    questionId: "q",
    consequence: "scope",
    recommendation: "A",
  };
  expect(askQuestion({ ...base, at: "2025-12-31T23:59:59Z" }).kind).toBe(
    "rejected",
  );
  expect(askQuestion({ ...base, at: "2026-01-01T00:00:00.0001Z" }).kind).toBe(
    "rejected",
  );
});
it("rejects explicit undefined metadata and deeply nested unknown profiles", () => {
  const base = {
    digest,
    state: initial(),
    operator: "operator-1",
    at: "2026-01-01T00:00:00Z",
    profile: validProfile(),
  };
  expect(
    savePlan({
      ...base,
      plan: {
        ...draft(),
        cards: [{ ...draft().cards[0]!, definesContract: undefined }],
      },
    }).kind,
  ).toBe("rejected");
  let deep: unknown = null;
  for (let i = 0; i < 5000; i++) deep = { child: deep };
  expect(
    savePlan({
      ...base,
      profile: { ...base.profile, unknown: deep },
      plan: draft(),
    }).kind,
  ).toBe("rejected");
});
it("rejects an old requirement answer and accepts a later replacement", () => {
  const state = saved();
  const base = {
    digest,
    state,
    operator: "operator-1",
    at: "2026-01-01T00:01:00Z",
  };
  const asked = askQuestion({
    ...base,
    questionId: "q",
    consequence: "scope",
    recommendation: "A",
  });
  if (asked.kind !== "asked") throw new Error("fixture failed");
  const answer = {
    ...base,
    state: asked.state,
    questionId: "q",
    generation: 1,
    answer: "change",
    answerKind: "requirement-change",
  };
  expect(answerQuestion({ ...answer, at: "2025-12-31T23:59:59Z" }).kind).toBe(
    "rejected",
  );
  const changed = answerQuestion({ ...answer, at: "2026-01-01T00:02:00Z" });
  if (changed.kind !== "answered") throw new Error("fixture failed");
  expect(
    savePlan({
      digest,
      state: changed.state,
      operator: "operator-1",
      at: "2026-01-01T00:03:00Z",
      profile: validProfile(),
      plan: draft(),
    }).kind,
  ).toBe("saved");
});
