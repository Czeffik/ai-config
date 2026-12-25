import { expect, it } from "vitest";
import { decideEffect } from "../../../src/domain/coordination/effects.js";
import { pathsWithinScope } from "../../../src/domain/coordination/worktrees.js";
import {
  decodeConflictRoleResult,
  prepareConflictRole,
} from "../../../src/interfaces/conflict-role/index.js";
import { conflictStartFixture } from "./fixtures.js";

async function resolver() {
  const { command, state, source, approval } = conflictStartFixture();
  const prepared = await prepareConflictRole(
    decideEffect(command, state, source),
    [{ commit: approval.packet.mainTip, summary: "Pin the audit" }],
    async () =>
      "---\nname: resolve-conflict\ndisable-model-invocation: true\n---\nResolve",
    async (subject) => ({ kind: "verified", subject, clarifications: [] }),
  );
  if (prepared.kind !== "prepared") throw Error(prepared.kind);
  const { request } = prepared;
  const current = {
    slot: { reservation: state.reservation, state: "executing" as const },
    sync: approval.binding,
    packet: approval.packet,
    conflictChain: state.conflictChain,
    source,
  };
  const common = {
    version: 1,
    source: "resolve-conflict",
    binding: request.input.binding,
    mainCommits: [approval.packet.mainTip],
    rationale: "Preserve the audited behavior",
  };
  const proposal = {
    ...common,
    kind: "proposal",
    compatibility: "compatible",
    edits: [
      { path: "src/current.ts", operation: "replace", content: "keep both" },
    ],
  };
  const question = {
    ...common,
    kind: "question",
    reason: "incompatible-business-rules",
    question: "Which audited behavior applies?",
    consequence: "The audit key could change.",
    recommendation: "Keep the existing key.",
  };
  const decode = (
    result: unknown,
    fromRequest = request,
    observation = current,
  ) =>
    decodeConflictRoleResult(
      fromRequest,
      observation,
      JSON.stringify({ result }),
    );
  return { request, current, approval, proposal, question, decode };
}

it("uses the current F8a binding for exact proposals and owner questions", async () => {
  // given: the exact current reservation and observed packet
  const { request, current, approval, proposal, question, decode } =
    await resolver();
  // when: decoding both supported outputs
  expect(decode(proposal)).toEqual({ kind: "proposal", proposal });
  expect(decode(question)).toEqual({
    kind: "hold-for-owner",
    owner: approval.owner,
    sync: approval.binding,
    question,
  });
  // then: matching the result to a replaced request cannot change that identity
  for (const change of [
    { planRef: "other-plan" },
    { base: "8".repeat(40) },
    { taskHead: "9".repeat(40) },
    { mainTip: "a".repeat(40) },
    { previewId: "another-preview" },
    { assignmentId: "another-assignment" },
    { attemptId: "another-attempt" },
  ]) {
    const binding = { ...request.input.binding, ...change };
    const forged = { ...request, input: { ...request.input, binding } };
    expect(decode({ ...proposal, binding }, forged)).toMatchObject({
      kind: "rejected",
    });
    expect(decode({ ...question, binding }, forged)).toMatchObject({
      kind: "rejected",
    });
  }
  expect(
    decode(question, request, {
      ...current,
      sync: { ...current.sync, previewId: "moved" },
    }),
  ).toMatchObject({ kind: "rejected" });
});

it("constrains proposal paths to current hunks even inside the approved aggregate scope", async () => {
  // given: an approved but unrelated file outside the observed hunks
  const { request, current, proposal, question, decode } = await resolver();
  const extra = "docs/unrelated.md";
  expect(pathsWithinScope(current.packet.scope, [extra])).toBe(true);
  expect(current.packet.hunks.some(({ path }) => path === extra)).toBe(false);
  // when: a prepared copy authorizes the extra path in one or both scope fields
  for (const [file, approvedScope] of [
    [extra, current.packet.scope],
    ["other/outside.md", ["**"]],
  ] as const) {
    const input = {
      ...request.input,
      files: [...request.input.files, file],
      approvedScope,
    };
    const edits = [
      ...proposal.edits,
      { path: file, operation: "replace", content: "extra" },
    ];
    // then: neither outcome can use a divergent prepared envelope
    expect(decode({ ...proposal, edits }, { ...request, input })).toMatchObject(
      { kind: "rejected" },
    );
    expect(decode(question, { ...request, input })).toMatchObject({
      kind: "rejected",
    });
  }
  expect(decode(proposal)).toMatchObject({ kind: "proposal" });
});

it("rejects malformed or stale envelope copies before forwarding a valid-looking result", async () => {
  // given: supported output and actual independent current facts
  const { request, current, proposal, decode } = await resolver();
  const sparse = [...request.input.files];
  sparse.length += 1;
  // when: independently unchanged authority is paired with an invalid packet version or sparse path list
  for (const change of [
    { version: 2 },
    { files: sparse },
    { approvedScope: [] },
  ]) {
    const forged = {
      ...request,
      input: { ...request.input, ...change },
    } as typeof request;
    // then: structural lookalikes cannot authorize the output
    expect(decode(proposal, forged)).toMatchObject({ kind: "rejected" });
  }
  expect(
    decode(proposal, {
      ...request,
      reservation: { ...request.reservation, id: "old-reservation" },
    }),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decode(proposal, request, {
      ...current,
      packet: { ...current.packet, base: "8".repeat(40) },
    }),
  ).toMatchObject({ kind: "rejected" });
});
