import { expect, it } from "vitest";
import { decideConflictOwnerHold } from "../../../src/domain/conflicts/owner-hold.js";

const owner = { runId: "task", planRef: "approved", repository: "/repo" };
const binding = {
  repository: owner.repository,
  taskRef: "refs/heads/codex/run",
  taskHead: "a".repeat(40),
  mainRef: "refs/heads/main",
  mainTip: "b".repeat(40),
  previewId: "preview",
  targetPinId: "pin",
};
const stop = {
  reservationId: "effect",
  attemptId: "attempt",
  observationId: "observation",
};
const command = {
  owner,
  binding,
  expectedVersion: 9,
  eventId: "event",
  stop,
  reason: "resolver-question" as const,
  question: {
    text: "Which result stays?",
    consequences: "The refund changes.",
    recommendation: "Preserve both.",
  },
};
const facts = {
  owner,
  binding,
  version: 9,
  phase: "implementing",
  stop,
  previous: null,
};

it("restricts the resolver question hold to the exact task, pin and stopped role", () => {
  // given: current trusted stopped evidence for the approved preview
  const result = decideConflictOwnerHold(command, facts);
  // then: the immutable hold preserves the question and its original attempt
  expect(result).toMatchObject({
    kind: "eligible",
    intent: { hold: command, phase: "paused" },
  });
  expect(Object.isFrozen(result)).toBe(true);
});

it.each([
  { owner: { ...owner, runId: "other" } },
  { version: 10 },
  { binding: { ...binding, mainTip: "c".repeat(40) } },
  { binding: { ...binding, targetPinId: "replacement" } },
  { stop: { ...stop, observationId: "forged" } },
  { stop: null },
  { phase: "accepted" },
])("rejects stale, foreign or unverified hold facts %o", (changed) => {
  // when: the claim differs from current independently loaded state
  const outcome = decideConflictOwnerHold(command, { ...facts, ...changed });
  // then: no hold intent can be applied
  expect(outcome).toMatchObject({ kind: "rejected" });
});

it("recognizes an exact hold replay after pausing advanced the version", () => {
  // given: recording the original hold paused the run at its next version
  const paused = { ...facts, phase: "paused", version: 10, previous: command };
  // when: the same stopped resolver asks the same question again
  const outcome = decideConflictOwnerHold(command, paused);
  // then: replay takes precedence over a fresh hold's version check
  expect(outcome).toEqual({ kind: "duplicate" });
  expect(Object.isFrozen(outcome)).toBe(true);
});

it("rejects a resolver question with a blank recommendation", () => {
  // given: the resolver stopped on the correct task but omitted its recommendation
  const question = { ...command.question, recommendation: " " };
  // when: requesting a new hold
  const outcome = decideConflictOwnerHold({ ...command, question }, facts);
  // then: the owner receives no incomplete question
  expect(outcome).toEqual({
    kind: "rejected",
    reason: "conflict-hold-unverified",
  });
});
