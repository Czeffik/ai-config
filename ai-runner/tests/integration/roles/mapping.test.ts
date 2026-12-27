import { aroundEach, expect, it } from "vitest";
import {
  prepareRoleRequest,
  mapRoleResult,
} from "../../../src/interfaces/roles/index.js";
import { authorAdmission, findings } from "../../fixtures/roles/assignments.js";
import { reviewerAdmission } from "../../fixtures/roles/reviews.js";
import { runProtocol, settled } from "../../fixtures/roles/protocol.js";
import { freshReviewLedger } from "../../fixtures/roles/sqlite-review.js";
import { withRoleWorkspace } from "../../fixtures/roles/workspace.js";

aroundEach(withRoleWorkspace);

it("maps an approved card and its limits to the restricted F4 role request", async () => {
  // given: an independently reserved implementer
  const admission = await authorAdmission();
  // when: mapping and streaming that one assignment
  const prepared = prepareRoleRequest(admission);
  expect(prepared.kind).toBe("prepared");
  if (prepared.kind !== "prepared") return;
  const observed = await runProtocol(prepared, { kind: "completed" });
  // then: only the assigned card and approved limits reach the role
  expect(observed.prompt).toMatchObject({
    role: "implementer",
    files: ["src/**"],
    task: { card: { id: "card-1" }, prerequisites: [] },
  });
  expect(prepared.request.profile).toMatchObject({
    id: "profile-1",
    timeoutMs: 30_000,
    maxOutputBytes: 1024,
  });
  expect(mapRoleResult(prepared, settled(prepared, observed))).toMatchObject({
    kind: "eligible",
    intent: { state: "candidate-pending" },
  });
});

it.each(["must-fix", "should-fix"] as const)(
  "a checked card review with a %s finding requires correction",
  async (priority) => {
    // given: an independent reviewer of the checked candidate
    const admission = await reviewerAdmission("card");
    const prepared = prepareRoleRequest(admission);
    expect(prepared.kind).toBe("prepared");
    if (prepared.kind !== "prepared") return;
    // when: the locked SDK streams a finding
    const observed = await runProtocol(prepared, {
      kind: "review",
      findings: [findings[priority]],
    });
    // then: the domain gates this result
    using ledger = await freshReviewLedger(admission, prepared);
    const current = ledger.current(settled(prepared, observed));
    const mapped = mapRoleResult(prepared, current);
    if (mapped.kind !== "review-observed") throw Error(JSON.stringify(mapped));
    expect(await ledger.record(current, mapped.observation)).toMatchObject({
      phase: "fixing",
      completion: { state: "correction-required" },
    });
  },
);

it("covers every approved stage card and pauses on a stage finding", async () => {
  // given: checked stage tree and independent stage reviewer
  const admission = await reviewerAdmission("stage");
  const prepared = prepareRoleRequest(admission);
  expect(prepared.kind).toBe("prepared");
  if (prepared.kind !== "prepared") return;
  // when: the review reports a Should fix against the stage
  const observed = await runProtocol(prepared, {
    kind: "review",
    findings: [{ ...findings["should-fix"], scope: "stage" }],
  });
  // then: the entire stage was covered and needs an owner decision
  expect(observed.prompt).toMatchObject({
    role: "reviewer",
    files: [],
    task: {
      instruction: expect.stringContaining("structured review findings"),
      review: {
        tree: admission.launch.assignment.input,
        checkReceipts: [{ scope: "stage", passed: true }],
        coverage: ["A", "B", "C"].map((cardId) => ({
          cardId,
          checkReceiptIds: [expect.any(String)],
          reviewReceiptId: expect.any(String),
        })),
      },
    },
  });
  using ledger = await freshReviewLedger(admission, prepared);
  const current = ledger.current(settled(prepared, observed));
  const mapped = mapRoleResult(prepared, current);
  if (mapped.kind !== "review-observed") throw Error(JSON.stringify(mapped));
  expect(await ledger.record(current, mapped.observation)).toMatchObject({
    phase: "paused",
    completion: { state: "paused", evidence: { review: { kind: "blocked" } } },
  });
});

it.each([
  { name: "zero findings", entries: [] },
  { name: "advisory finding", entries: [findings["nice-to-have"]] },
])("preserves a passing review with $name", async ({ entries }) => {
  // given: the independently checked card
  const admission = await reviewerAdmission("card");
  const prepared = prepareRoleRequest(admission);
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  // when: the review returns no blocking finding
  const observed = await runProtocol(prepared, {
    kind: "review",
    findings: entries,
  });
  // then: preserve valid advice or the valid empty findings list
  using ledger = await freshReviewLedger(admission, prepared);
  const current = ledger.current(settled(prepared, observed));
  const mapped = mapRoleResult(prepared, current);
  if (mapped.kind !== "review-observed") throw Error(JSON.stringify(mapped));
  expect(await ledger.record(current, mapped.observation)).toMatchObject({
    phase: "reviewed",
    completion: {
      state: "review-evidence",
      evidence: { review: { kind: "passed", findings: expect.any(Array) } },
    },
  });
});

it("fails closed on a changed checked tree, fake reviewer, and a stale role response", async () => {
  // given: a genuine reserved card review
  const admission = await reviewerAdmission("card");
  const prepared = prepareRoleRequest(admission);
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  // when: a different projected tree or role identity is proposed
  expect(
    prepareRoleRequest({
      ...admission,
      projection: { ...admission.projection, object: "a".repeat(40) },
    }),
  ).toMatchObject({ kind: "rejected", reason: "projection-mismatch" });
  expect(
    prepareRoleRequest({
      ...admission,
      launch: {
        ...admission.launch,
        assignment: {
          ...admission.launch.assignment,
          actor: "fake-reviewer",
        },
      },
    }),
  ).toMatchObject({ kind: "rejected", reason: "launch-unverified" });
  // and: valid SDK output is offered with mismatched assignment data or missing current checks
  const observed = await runProtocol(prepared, {
    kind: "review",
    findings: [],
  });
  const result = settled(prepared, observed);
  expect(
    mapRoleResult(prepared, {
      ...result,
      command: {
        ...result.command,
        expectedVersion: result.command.expectedVersion + 1,
      },
    }),
  ).toMatchObject({ kind: "rejected", reason: "stale-role-response" });
  expect(
    mapRoleResult(prepared, {
      ...result,
      ordinaryCheck: { ...result.ordinaryCheck!, gate: null },
    }),
  ).toMatchObject({ kind: "paused", reason: "checked-candidate-stale" });
  // then: submitted role authority needs an independently bound thread and validated wire
  expect(
    mapRoleResult(prepared, {
      ...result,
      sdk: {
        ...result.sdk,
        output: { kind: "review", reviewer: "fake", findings: [] },
      },
    }),
  ).toMatchObject({ kind: "rejected", reason: "review-output-unverified" });
  expect(
    mapRoleResult(prepared, {
      ...result,
      binding: { ...result.binding!, assignmentId: "old-review-assignment" },
    }),
  ).toMatchObject({ kind: "rejected", reason: "role-thread-unverified" });
});

it.each(["implementer", "correction"] as const)(
  "rejects reuse of any prior %s thread when binding an SDK reviewer",
  async (role) => {
    // given: an independent reviewer and an earlier writer on the run
    const admission = await reviewerAdmission("card");
    const writer = {
      ...admission.priorThreads![0]!,
      role,
      attemptId: "earlier-writer",
      planRef: "previous-plan-revision",
      sessionId: "old-session",
      threadId: "old-thread",
      reservationId: "old-launch",
      assignmentId: "old-assignment",
    };
    const priorThreads = [...admission.priorThreads!, writer];
    // when: trying to reuse its session or bind the SDK thread to it
    expect(
      prepareRoleRequest({
        ...admission,
        priorThreads: [
          ...admission.priorThreads!,
          {
            ...writer,
            sessionId: admission.launch.assignment.sessionId,
          },
        ],
      }),
    ).toMatchObject({ kind: "rejected", reason: "role-session-reused" });
    const prepared = prepareRoleRequest({ ...admission, priorThreads });
    if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
    const observed = await runProtocol(
      prepared,
      { kind: "review", findings: [] },
      writer.threadId,
    );
    // then: the actual adapter could not bind a reviewer response
    expect(observed.sdk.kind).not.toBe("completed");
    expect(observed.binding).toBeNull();
  },
);

it("provides the recorded prerequisites for the selected dependent card", async () => {
  // given: A and unrelated C were independently integrated before B is assigned
  const prepared = prepareRoleRequest(await authorAdmission(true));
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  // when: the dependent implementation runs through the SDK protocol
  const observation = await runProtocol(prepared, { kind: "completed" });
  // then: it sees its own approved card and only its recorded prerequisite
  expect(observation.prompt).toMatchObject({
    task: {
      card: { id: "B", dependsOn: ["A"] },
      prerequisites: [
        {
          cardId: "A",
          integrationReceiptId: "commit-A",
          checkReceipts: [{ id: "receipt-A", passed: true }],
          review: { id: "review-A" },
        },
      ],
    },
  });
});

it("preserves uncertainty after an unverified process exit", async () => {
  // given: a reserved implementer and an independently unverified process exit
  const prepared = prepareRoleRequest(await authorAdmission());
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  const observed = await runProtocol(prepared, { kind: "completed" });
  // when: the same accepted-looking text arrives without a stopped process
  const result = mapRoleResult(prepared, {
    ...settled(prepared, observed),
    sdk: {
      ...observed.sdk,
      kind: "unknown",
      exit: "unknown",
      reason: "unverified-process-exit",
    },
  });
  // then: the domain receives uncertainty and issues no candidate
  expect(result).toMatchObject({
    kind: "eligible",
    intent: { state: "uncertain", effect: "uncertain" },
  });
});

it("projects only trusted clarifications that affect the assigned card", async () => {
  // given: card B with one answered blocker and an unrelated clarification for A
  const admission = await authorAdmission(true);
  const { runId, planRef, repository } = admission.launch.assignment;
  const scope = { runId, planRef };
  const reports = ["A", "B"].map((cardId) => ({
    ...scope,
    questionId: `question-${cardId}`,
    generation: 1,
    questionText: `How should ${cardId} handle deductions?`,
    attemptId: `old-${cardId}`,
    output: `Prior output for ${cardId}`,
    affectedIds: [cardId],
  }));
  const answers = reports.map(({ questionId, generation }, i) => ({
    ...scope,
    questionId,
    generation,
    kind: "clarification",
    answer: i ? "Use the settlement currency." : "Use the original currency.",
  }));
  const cardContext = {
    owner: { ...scope, repository },
    version: admission.facts.stateVersion,
    reports,
    answers,
  };
  // when: mapping that exact assignment and streaming a turn
  const prepared = prepareRoleRequest({ ...admission, cardContext });
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  const result = await runProtocol(prepared, { kind: "completed" });
  // then: only the applicable decision and its bound prior output reach the worker
  expect(result.prompt).toMatchObject({
    task: {
      decisions: [
        {
          id: "question-B",
          generation: 1,
          answer: "Use the settlement currency.",
          attempt: "old-B",
          output: "Prior output for B",
        },
      ],
    },
  });
  expect(JSON.stringify(result.prompt)).not.toContain("Prior output for A");
  expect(
    prepareRoleRequest({
      ...admission,
      cardContext: {
        ...cardContext,
        version: cardContext.version - 1,
      },
    }),
  ).toMatchObject({ kind: "paused", reason: "card-context-unavailable" });
});
