import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { decideEffect } from "../../../src/domain/coordination/effects.js";
import {
  answerAndReplan,
  type ExecutionAnswerIntent,
} from "../../../src/domain/delivery/answers.js";
import { decideSyncPreview } from "../../../src/domain/conflicts/sync.js";
import {
  prepareConflictRole,
  decodeConflictRoleResult,
  conflictRoleOutputSchema,
  type ConflictDecisionSubject,
} from "../../../src/interfaces/conflict-role/index.js";
import { conflictStartFixture } from "./fixtures.js";

// Each invocation creates its own spies. Clearing all mocks when a sibling
// starts would erase calls that this test still needs to verify after an await.
vi.setConfig({ clearMocks: false });

const noDecisions = async (subject: ConflictDecisionSubject) => ({
  kind: "verified" as const,
  subject,
  clarifications: [],
});

function wireResult(result: unknown) {
  return JSON.stringify({ result });
}

async function invocation() {
  const fixture = conflictStartFixture();
  const { command, state, source, approval } = fixture;
  const decision = decideEffect(command, state, source);
  expect(decision.kind).toBe("eligible");
  const load = vi.fn((path: string) =>
    readFile(new URL(`../../../../${path}`, import.meta.url), "utf8"),
  );
  const history = [
    { commit: approval.packet.mainTip, summary: "Retain the main-side audit" },
  ];
  const prepared = await prepareConflictRole(
    decision,
    history,
    load,
    noDecisions,
  );
  if (prepared.kind !== "prepared") throw Error(prepared.reason);
  const current = {
    slot: { reservation: state.reservation, state: "executing" as const },
    sync: approval.binding,
    packet: approval.packet,
    conflictChain: state.conflictChain,
    source,
  };
  const result = {
    version: 1,
    source: "resolve-conflict",
    binding: prepared.request.input.binding,
    kind: "proposal",
    compatibility: "compatible",
    mainCommits: [history[0]!.commit],
    rationale: "Retain both the main audit and the accepted task result.",
    edits: [
      { path: "src/current.ts", operation: "replace", content: "keep both\n" },
    ],
  };
  return { ...fixture, request: prepared.request, load, current, result };
}

it("loads the explicit procedure using the real F8a start decision and approved context", async () => {
  // given: an authorized F8a start for the completed card chain
  const { approval, state, request, load } = await invocation();
  // when: mapping its packet with the trusted main-side history
  // then: load the single procedure and use the exact approved settings and subject
  expect(load).toHaveBeenCalledExactlyOnceWith(
    "skills/resolve-conflict/SKILL.md",
  );
  expect(request.settings).toEqual(approval.settings);
  expect(request.input).toMatchObject({
    binding: {
      planRef: approval.packet.planRef,
      base: approval.packet.base,
      taskHead: approval.packet.taskHead,
      mainTip: approval.packet.mainTip,
      previewId: approval.previewId,
      assignmentId: approval.assignmentId,
      attemptId: approval.attemptId,
    },
    intent: approval.packet.intent,
    affectedCards: [
      {
        id: "card-1",
        outcome: "Keep the audit key stable",
        files: ["src/current.ts"],
      },
    ],
    clarifications: [],
    limits: { conflictAttempts: 2, outputBytes: 1024, timeoutSeconds: 30 },
    approvedScope: approval.packet.scope,
    hunks: approval.packet.hunks,
    files: ["src/current.ts"],
    mainHistory: [
      {
        commit: approval.packet.mainTip,
        summary: "Retain the main-side audit",
      },
    ],
    checks: [{ recipeId: "card-check" }, { recipeId: "stage-check" }],
    constraints: ["Preserve the audited behavior"],
    acceptance: state.conflictChain.state.history.at(-1)!.plan.acceptance,
  });
  expect(request.outputSchema).toBe(conflictRoleOutputSchema);
  expect(Object.isFrozen(conflictRoleOutputSchema)).toBe(true);
  expect(request.outputSchema).toMatchObject({
    additionalProperties: false,
    type: "object",
    required: ["result"],
    properties: {
      result: {
        oneOf: [
          { properties: { kind: { const: "proposal" } } },
          { properties: { kind: { const: "question" } } },
        ],
      },
    },
  });
  expect(request.prompt).toContain("# Resolve a content conflict");
  expect(request.prompt).toContain(JSON.stringify(request.input));
  expect(Object.isFrozen(request.input.hunks)).toBe(true);
  expect(request).toMatchObject({
    access: "read-only",
    outputBytes: 1024,
    timeoutSeconds: 30,
  });
});

it("skips a clean preview and rejects a stale or uncertain effect before loading the procedure", async () => {
  // given: frozen clean, stale and uncertain decision vectors against one approved subject
  const { command, state, source, prior, request, clean, approval } =
    conflictStartFixture();
  const load = vi.fn(async () => "unreachable");
  const skipped = decideSyncPreview(
    request,
    {
      ...prior,
      preview: { ...prior.preview, kind: "clean", tree: clean.tree },
    },
    source,
  );
  expect(skipped.kind).toBe("prepare-checks");
  const stale = decideEffect(
    command,
    { ...state, sync: { ...approval.binding, mainTip: "8".repeat(40) } },
    source,
  );
  const exhausted = decideSyncPreview(
    request,
    { ...prior, conflictsStarted: 2 },
    source,
  );
  expect(exhausted).toMatchObject({ kind: "paused", reason: "conflict-limit" });
  const uncertain = decideEffect(
    command,
    {
      ...state,
      state: "uncertain",
      slot: { ...state.slot, state: "uncertain" },
    },
    source,
  );
  // when: a non-start decision reaches the mapping boundary
  // then: it produces no instruction and reads no procedure
  for (const decision of [skipped, stale, uncertain, exhausted]) {
    await expect(
      prepareConflictRole(decision, [], load, noDecisions),
    ).resolves.toMatchObject({ kind: "skipped" });
  }
  expect(load).not.toHaveBeenCalled();
});

it("rejects unknown history or procedure sources without starting the role", async () => {
  // given: the authorized conflict and an unknown main-side commit
  const { command, state, source, approval } = conflictStartFixture();
  const decision = decideEffect(command, state, source);
  const load = vi.fn(async () => "---\nname: unrelated-skill\n---\nBody");
  // when: the history cannot be bound to the packet or the procedure has the wrong identity
  await expect(
    prepareConflictRole(
      decision,
      [{ commit: "8".repeat(40), summary: "Unknown commit" }],
      load,
      noDecisions,
    ),
  ).resolves.toMatchObject({
    kind: "rejected",
    reason: "main-history-unverified",
  });
  expect(load).not.toHaveBeenCalled();
  await expect(
    prepareConflictRole(
      decision,
      [{ commit: approval.packet.mainTip, summary: "Pinned main" }],
      load,
      noDecisions,
    ),
  ).resolves.toMatchObject({
    kind: "rejected",
    reason: "procedure-unavailable",
  });
});

it("maps a justified proposal for the exact conflict as untrusted candidate input", async () => {
  // given: a compatible proposal for the authorized conflicting path
  const { request, current, result } = await invocation();
  // when: decoding model text against independent current facts
  const decoded = decodeConflictRoleResult(
    request,
    current,
    wireResult(result),
  );
  // then: the proposal retains content and rationale without manufacturing Git authority
  expect(decoded).toEqual({ kind: "proposal", proposal: result });
  expect(Object.isFrozen(decoded)).toBe(true);
  expect(
    decodeConflictRoleResult(request, current, JSON.stringify(result)),
  ).toMatchObject({
    kind: "rejected",
    reason: "invalid-result",
  });
});

it("rejects an unknown source, stale triple, extra path, missing rationale and incompatible proposal", async () => {
  // given: a compatible response and the independently reread F8a subject
  const { request, current, result } = await invocation();
  const extra = { path: "src/unrelated.ts", operation: "delete" };
  // when: corrupting one part of the untrusted result
  const invalid = [
    { ...result, version: 2 },
    { ...result, source: "another-role" },
    {
      ...result,
      binding: { ...result.binding, attemptId: ` ${result.binding.attemptId}` },
    },
    ...(["base", "taskHead", "mainTip"] as const).map((field) => ({
      ...result,
      binding: { ...result.binding, [field]: "8".repeat(40) },
    })),
    { ...result, edits: [...result.edits, extra] },
    { ...result, edits: [...result.edits, ...result.edits] },
    { ...result, edits: [extra] },
    { ...result, rationale: "  " },
    { ...result, compatibility: "incompatible" },
    { ...result, mainCommits: ["8".repeat(40)] },
    { ...result, mainCommits: [] },
    { ...result, tree: "8".repeat(40) },
  ];
  // then: each invalid result is rejected, including a claimed trusted tree
  for (const value of invalid) {
    expect(
      decodeConflictRoleResult(request, current, wireResult(value)),
    ).toMatchObject({ kind: "rejected" });
  }
  const moved = {
    ...current,
    sync: { ...current.sync, mainTip: "8".repeat(40) },
  };
  expect(
    decodeConflictRoleResult(request, moved, wireResult(result)),
  ).toMatchObject({ kind: "rejected", reason: "stale-conflict-input" });
  const changedBase = {
    ...current,
    packet: { ...current.packet, base: "8".repeat(40) },
  };
  expect(
    decodeConflictRoleResult(request, changedBase, wireResult(result)),
  ).toMatchObject({
    kind: "rejected",
    reason: "stale-conflict-input",
  });
  expect(
    decodeConflictRoleResult(
      request,
      current,
      wireResult({ ...result, rationale: "é".repeat(700) }),
    ),
  ).toMatchObject({ kind: "rejected", reason: "output-limit" });
});

it("maps a specific incompatibility to a hold for only the affected sync", async () => {
  // given: approved requirements that cannot both be preserved in the same resolution
  const { request, current, result, approval } = await invocation();
  const { version, source, binding, mainCommits } = result;
  const question = {
    version,
    source,
    binding,
    mainCommits,
    kind: "question",
    reason: "incompatible-business-rules",
    rationale:
      "The task requires immediate release, but main requires review before release.",
    question: "Should this task wait for review before release?",
    consequence: "The release order changes.",
    recommendation: "Require review before release.",
  };
  // when: mapping the question or an attempt to attach edits to it
  // then: the exact sync subject is held and a question with edits is rejected
  expect(
    decodeConflictRoleResult(request, current, wireResult(question)),
  ).toEqual({
    kind: "hold-for-owner",
    owner: approval.owner,
    sync: approval.binding,
    question,
  });
  expect(
    decodeConflictRoleResult(
      request,
      current,
      wireResult({ ...question, edits: result.edits }),
    ),
  ).toMatchObject({ kind: "rejected" });
});

it("uses independently recorded owner decisions for affected cards on the current plan", async () => {
  // given: two real owner answers that leave the authorized plan state unchanged
  const { command, state, source, approval, request } = conflictStartFixture();
  const recorded: ExecutionAnswerIntent[] = [];
  for (const [cardId, answer] of [
    ["card-1", "Preserve the legacy audit key"],
    ["card-2", "Only a weekend note is needed"],
  ] as const) {
    const observed = await answerAndReplan(
      {
        ...request.plan,
        authority: { actor: request.plan.operator, proofId: "owner-session" },
        expectedVersion: 1,
        eventId: `answer-${cardId}`,
        observedHead: request.links[0]!.parent,
        links: [],
        workerEffects: [],
        generation: 1,
        answer,
        answerKind: "clarification",
        question: {
          id: `question-${cardId}`,
          generation: 1,
          affectedCards: [cardId],
          text: "Which behavior applies?",
          askedAt: "2026-01-01T00:02:00Z",
          answer: null,
        },
        at: "2026-01-01T00:03:00Z",
      },
      {
        recordedAnswer: () => null,
        apply: async (intent) => {
          recorded.push(intent);
          return { kind: "recorded" };
        },
      },
    );
    expect(observed.kind).toBe("answered");
    expect(recorded.at(-1)?.state).toEqual(request.plan.state);
  }
  const decide = decideEffect(command, state, source);
  const history = [{ commit: approval.packet.mainTip, summary: "Pinned main" }];
  const load = vi.fn(
    async () =>
      "---\nname: resolve-conflict\ndisable-model-invocation: true\n---\nResolution procedure",
  );
  const read = vi.fn(async (subject: ConflictDecisionSubject) => ({
    kind: "verified" as const,
    subject,
    // SQLite retains the authenticated answer row and its event, with no origin proof ID.
    clarifications: recorded.map(({ planRef, authority, event, question }) => ({
      runId: event.runId,
      planRef,
      operator: authority.actor,
      eventId: event.id,
      question,
      event: {
        id: event.id,
        runId: event.runId,
        planRef,
        repository: approval.owner.repository,
        kind: event.kind,
        evidence: question,
      },
    })),
  }));
  // when: mapping the exact owned F8a start with the durable clarification evidence
  const prepared = await prepareConflictRole(decide, history, load, read);
  // then: only the applicable authenticated decision and affected outcome reach the role
  expect(read).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      owner: approval.owner,
      sync: approval.binding,
      base: approval.packet.base,
      files: ["src/current.ts"],
      cardIds: ["card-1"],
      version: state.version,
    }),
  );
  expect(prepared).toMatchObject({
    kind: "prepared",
    request: {
      input: {
        clarifications: [
          {
            eventId: "answer-card-1",
            cardIds: ["card-1"],
            question: "Which behavior applies?",
            answer: "Preserve the legacy audit key",
          },
        ],
      },
    },
  });
  if (prepared.kind !== "prepared") throw Error("request not prepared");
  expect(prepared.request.prompt).not.toContain("Only a weekend note");
  expect(prepared.request.prompt).not.toContain("owner-session");

  // when: outcome text is attached to a foreign plan, another actor, or a duplicate event
  const verified = await read(read.mock.calls[0]![0]);
  const first = verified.clarifications[0]!;
  load.mockClear();
  for (const clarifications of [
    [{ ...first, planRef: "other-plan" }],
    [{ ...first, operator: "model" }],
    [{ ...first, eventId: "another-event" }],
    [{ ...first, event: { ...first.event, repository: "/other" } }],
    [
      {
        ...first,
        event: {
          ...first.event,
          evidence: { ...first.event.evidence, generation: 2 },
        },
      },
    ],
    [first, first],
  ]) {
    // then: a verified inventory still cannot bind those receipts to this sync
    await expect(
      prepareConflictRole(decide, history, load, async () => ({
        ...verified,
        clarifications,
      })),
    ).resolves.toMatchObject({
      kind: "hold-for-owner",
      reason: "decision-context-unverified",
      files: ["src/current.ts"],
    });
  }
  expect(load).not.toHaveBeenCalled();
});

it("holds only the current sync when decision evidence is unavailable or unbound", async () => {
  // given: an authorized F8a start with a separately queried decision ledger
  const { command, state, source, approval } = conflictStartFixture();
  const decide = decideEffect(command, state, source);
  const history = [{ commit: approval.packet.mainTip, summary: "Pinned main" }];
  const load = vi.fn(async () => "unreachable");
  // when: the lookup fails or returns evidence for stale state or another scope
  for (const read of [
    async () => ({ kind: "unavailable" as const }),
    async () => {
      throw Error("read failed");
    },
    async (subject: ConflictDecisionSubject) => ({
      ...(await noDecisions(subject)),
      subject: { ...subject, version: state.version - 1 },
    }),
    async (subject: ConflictDecisionSubject) => ({
      ...(await noDecisions(subject)),
      subject: { ...subject, files: ["other.ts"] },
    }),
    async (subject: ConflictDecisionSubject) => ({
      ...(await noDecisions(subject)),
      subject: { ...subject, owner: { ...approval.owner, runId: "other-run" } },
    }),
  ]) {
    // then: role preparation holds only the affected sync before loading the procedure
    await expect(
      prepareConflictRole(decide, history, load, read),
    ).resolves.toMatchObject({
      kind: "hold-for-owner",
      reason: "decision-context-unverified",
      owner: approval.owner,
      sync: approval.binding,
    });
  }
  expect(load).not.toHaveBeenCalled();
});
