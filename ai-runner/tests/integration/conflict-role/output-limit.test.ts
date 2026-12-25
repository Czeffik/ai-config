import { expect, it } from "vitest";
import { decideEffect } from "../../../src/domain/coordination/effects.js";
import {
  decodeConflictRoleResult,
  prepareConflictRole,
} from "../../../src/interfaces/conflict-role/index.js";
import { conflictStartFixture } from "./fixtures.js";

async function resolver() {
  const { command, state, source, approval } = conflictStartFixture();
  const prepared = await prepareConflictRole(
    decideEffect(command, state, source),
    [{ commit: approval.packet.mainTip, summary: "Pinned main" }],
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
  const text = (content: string) =>
    JSON.stringify({
      result: {
        version: 1,
        source: "resolve-conflict",
        binding: request.input.binding,
        kind: "proposal",
        compatibility: "compatible",
        mainCommits: [approval.packet.mainTip],
        rationale: "Preserve the audited behavior",
        edits: [{ path: "src/current.ts", operation: "replace", content }],
      },
    });
  return { request, current, text };
}

it("uses the independently approved inclusive UTF-8 output limit for copied requests", async () => {
  // given: an approved 1024-byte output cap and a reconstructed prepared request
  const { request, current, text } = await resolver();
  const allowedBytes = 1024;
  const padding = allowedBytes - Buffer.byteLength(text(""), "utf8") - 2;
  const exact = text("x".repeat(padding) + "é");
  const over = text("x".repeat(padding + 1) + "é");
  expect(Buffer.byteLength(exact, "utf8")).toBe(allowedBytes);
  expect(Buffer.byteLength(over, "utf8")).toBe(allowedBytes + 1);
  expect(over.length).toBe(allowedBytes);
  // when: decoding both boundaries with a request that claims a higher cap
  const copied = { ...structuredClone(request), outputBytes: 8192 };
  // then: only the result within the approved cap can be forwarded
  expect(decodeConflictRoleResult(request, current, exact).kind).toBe(
    "proposal",
  );
  expect(decodeConflictRoleResult(request, current, over)).toEqual({
    kind: "rejected",
    reason: "output-limit",
  });
  expect(decodeConflictRoleResult(copied, current, exact).kind).toBe(
    "proposal",
  );
  expect(decodeConflictRoleResult(copied, current, over)).toEqual({
    kind: "rejected",
    reason: "output-limit",
  });
});

it("decodes an observed completion after rebuilding the request and its approved evidence", async () => {
  // given: a separately reconstructed plan, slot and receipt lookup on restart
  const { request, text } = await resolver();
  const { state, source, approval } = conflictStartFixture();
  const restored = structuredClone(request);
  const current = {
    slot: {
      reservation: structuredClone(state.reservation),
      state: "observed" as const,
    },
    sync: structuredClone(approval.binding),
    packet: structuredClone(approval.packet),
    conflictChain: structuredClone(state.conflictChain),
    source,
  };
  // when: decoding retained text after the process has stopped
  // then: durable evidence supplies the same cap without relying on process identity
  expect(
    decodeConflictRoleResult(restored, current, text("keep both")).kind,
  ).toBe("proposal");
  expect(
    decodeConflictRoleResult(restored, current, text("x".repeat(1024))),
  ).toEqual({ kind: "rejected", reason: "output-limit" });
});

it("fails closed if the current approved profile or its receipt proof cannot be reverified", async () => {
  // given: an independently read plan observation and exact reserved conflict subject
  const { request, current, text } = await resolver();
  const widened = structuredClone(current.conflictChain);
  (
    widened.state.history.at(-1)!.profile.limits as { outputBytes: number }
  ).outputBytes = 8192;
  const otherProof = structuredClone(current.conflictChain);
  (otherProof.state.history.at(-1)!.approval as { proofId: string }).proofId =
    "other-proof";
  // when: the profile, approval proof, receipt lookup or observation is stale or unavailable
  for (const change of [
    { conflictChain: widened },
    { conflictChain: otherProof },
    { conflictChain: null },
    { source: { ...current.source, integration: () => null } },
  ]) {
    // then: even a small valid-looking proposal cannot proceed
    expect(
      decodeConflictRoleResult(
        request,
        { ...current, ...change },
        text("keep both"),
      ),
    ).toEqual({ kind: "rejected", reason: "stale-conflict-input" });
  }
});
