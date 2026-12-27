import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { EffectIntent } from "../../../src/domain/coordination/effects.js";
import { readConflictDecisions } from "../../../src/infrastructure/config/composition-stage-context.js";
import { reserveEffect } from "../../../src/infrastructure/sqlite/effects.js";
import {
  runEvent,
  type Run,
} from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import type { ConflictDecisionSubject } from "../../../src/interfaces/conflict-role/decision-context.js";
import { startConflictRole } from "../../../src/interfaces/target-sync/conflict.js";
import { conflictStartFixture } from "./fixtures.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});

function decisionLedger() {
  const { command, state, source, approval } = conflictStartFixture();
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), "runner-conflict-decisions-"),
  );
  roots.push(root);
  const store = openStorage(join(root, "store"), "create");
  const owner = approval.owner;
  const run: Run = {
    state: state.conflictChain.state,
    version: state.version,
    phase: "checked",
    spentUsd: "0",
    sessionsStarted: 3,
  };
  const operator = run.state.owner;
  const scope = [owner.runId, owner.planRef];
  const subject: ConflictDecisionSubject = {
    owner,
    operator,
    reservationId: command.reservation.id,
    version: run.version,
    sync: approval.binding,
    base: approval.packet.base,
    files: ["src/current.ts"],
    cardIds: ["card-1"],
  };
  const question = {
    id: "deduction",
    generation: 1,
    affectedCards: ["card-1", "card-2"],
    text: "Which deduction should the receipt show?",
    askedAt: "2026-02-01T10:00:00Z",
    answer: {
      text: "Use 2500 cents.",
      kind: "clarification",
      at: "2026-02-01T10:01:00Z",
    },
  };
  const row = {
    runId: owner.runId,
    planRef: owner.planRef,
    operator,
    eventId: "deduction-answered",
    question,
  };
  const key = [...scope, question.id, question.generation];
  const eventKey = [owner.runId, "0000000000000001"];
  expect(
    store.write((tx) => {
      tx.insert("run", [owner.runId], run);
      tx.insert("sync-binding", scope, approval.binding);
      tx.insert("conflict-packet", scope, approval.packet);
      reserveEffect(tx, command.reservation);
    }),
  ).toBe("recorded");
  function recordAnswer() {
    expect(
      store.write((tx) => {
        tx.insert("execution-question", key, question);
        tx.insert("execution-answer", key, row);
        runEvent(
          tx,
          owner,
          row.eventId,
          "execution-question-answered",
          question,
        );
      }),
    ).toBe("recorded");
  }
  const read = (requested: ConflictDecisionSubject) =>
    readConflictDecisions(store, requested);
  let current = state as EffectIntent["expected"];
  const projectConflict = vi.fn(() => ({
    directory: "/isolated/view",
    object: approval.binding.taskHead,
    access: "read" as const,
  }));
  const transport = vi.fn(async () => ({
    kind: "completed" as const,
    exit: "stopped" as const,
  }));
  const result = () =>
    startConflictRole(command, command.reservation.target.assignment.worktree, {
      git: {
        branches: () => approval.binding,
        history: () => [
          { commit: approval.binding.mainTip, summary: "Pin the audit" },
        ],
        projectConflict,
        resolve() {
          throw Error("No conflict edits expected");
        },
      },
      effects: {
        ...source,
        async apply(intent: EffectIntent) {
          current = {
            ...intent.expected,
            state: "executing",
            version: intent.expected.version + 1,
            slot: { reservation: command.reservation, state: "executing" },
          };
          return "recorded";
        },
      },
      readEffect: () => current,
      readProcedure: async () =>
        "---\nname: resolve-conflict\ndisable-model-invocation: true\n---\nResolve",
      readConflictDecisions: read,
      transport,
    });
  return {
    store,
    subject,
    read,
    row,
    key,
    eventKey,
    recordAnswer,
    result,
    projectConflict,
    transport,
  };
}

it("dispatches with authenticated relevant clarification and verifies genuinely empty history", async () => {
  // given: an approved reservation with no owner answers yet
  const fixture = decisionLedger();
  using _store = fixture.store;
  expect(await fixture.read(fixture.subject)).toMatchObject({
    kind: "verified",
    clarifications: [],
  });
  // when: the same ledger contains a question, its owner's answer and original event
  fixture.recordAnswer();
  const result = await fixture.result();
  // then: only the relevant card gets the exact stored clarification
  expect(result).toMatchObject({
    kind: "dispatched",
    prepared: {
      input: {
        clarifications: [
          {
            eventId: fixture.row.eventId,
            questionId: fixture.row.question.id,
            generation: fixture.row.question.generation,
            cardIds: ["card-1"],
            question: fixture.row.question.text,
            answer: fixture.row.question.answer.text,
          },
        ],
      },
    },
  });
  expect(fixture.transport).toHaveBeenCalledTimes(1);
});

it.each([
  "question missing",
  "answer row missing",
  "answer row modified",
  "answer operator changed",
  "answer event missing",
  "event identity missing",
] as const)("holds before projection and transport when %s", async (defect) => {
  // given: a recorded clarification with broken durable provenance
  const fixture = decisionLedger();
  using store = fixture.store;
  fixture.recordAnswer();
  const { key, row, eventKey } = fixture;
  expect(
    store.write((tx) => {
      switch (defect) {
        case "question missing":
          tx.delete("execution-question", key);
          break;
        case "answer row missing":
          tx.delete("execution-answer", key);
          break;
        case "answer row modified":
          tx.put("execution-answer", key, {
            ...row,
            question: { ...row.question, text: "Different question" },
          });
          break;
        case "answer operator changed":
          tx.put("execution-answer", key, {
            ...row,
            operator: "different-operator",
          });
          break;
        case "answer event missing":
          tx.delete("event", eventKey);
          break;
        case "event identity missing":
          tx.delete("event-id", [row.eventId]);
          break;
      }
    }),
  ).toBe("recorded");
  // when: starting the conflict resolution
  const result = await fixture.result();
  // then: unverifiable evidence stops at the owner gate
  expect(result).toMatchObject({
    kind: "hold-for-owner",
    reason: "decision-context-unverified",
  });
  expect(fixture.projectConflict).not.toHaveBeenCalled();
  expect(fixture.transport).not.toHaveBeenCalled();
});

it("authenticates the version and complete subject even with an empty history", async () => {
  // given: a real empty ledger for a current pending reservation
  const fixture = decisionLedger();
  using _store = fixture.store;
  const { subject, read } = fixture;
  // when and then: altered identity and scope cannot produce verified empty evidence
  for (const change of [
    { owner: { ...subject.owner, repository: "/unrelated/repository" } },
    { operator: "different-operator" },
    { version: subject.version - 1 },
    { reservationId: "another-reservation" },
    { sync: { ...subject.sync, previewId: "another-preview" } },
    { base: "1".repeat(40) },
    { files: [] },
    { cardIds: [] },
  ]) {
    expect(
      await read({ ...subject, ...change }),
      JSON.stringify(change),
    ).toEqual({ kind: "unavailable" });
  }
});
