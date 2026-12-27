import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readStageReviewContext } from "../../../src/infrastructure/config/composition-stage-context.js";
import {
  runEvent,
  runOwner,
  type Run,
} from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { prepareRoleRequest } from "../../../src/interfaces/roles/index.js";
import { cleanRoles } from "../../fixtures/roles/assignments.js";
import { reviewerAdmission } from "../../fixtures/roles/reviews.js";
import { runProtocol } from "../../fixtures/roles/protocol.js";

const roots: string[] = [];
afterEach(async () => {
  await cleanRoles();
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});

const clarifiedRefund = {
  id: "refund-deduction",
  generation: 2,
  affectedCards: ["A", "B"],
  question: "Which deduction applies?",
  answer: "Use the 2500 cent deduction.\n    Retain the trailing rule.\n",
};

it("carries the exact owner clarification and affected cards into stage review", async () => {
  // given: current owner evidence for the separately checked stage
  const admission = await reviewerAdmission("stage");
  const { store, owner, run, recorded } = stageLedger(admission);
  using db = store;
  expect(
    db.write((tx) => {
      tx.insert(
        "execution-question",
        [
          owner.runId,
          owner.planRef,
          recorded.question.id,
          recorded.question.generation,
        ],
        recorded.question,
      );
      tx.insert(
        "execution-answer",
        [
          owner.runId,
          owner.planRef,
          recorded.question.id,
          recorded.question.generation,
        ],
        recorded,
      );
      tx.insert(
        "execution-question",
        [owner.runId, "old-revision", recorded.question.id, 1],
        {
          ...recorded.question,
          answer: {
            ...recorded.question.answer,
            text: "Previous plan's deduction",
          },
        },
      );
      runEvent(
        tx,
        owner,
        recorded.eventId,
        "execution-question-answered",
        recorded.question,
      );
    }),
  ).toBe("recorded");
  const stageContext = readStageReviewContext(
    db,
    owner,
    run.version,
    run.state.owner,
  );
  // when: the independent reviewer receives the bounded role request
  const prepared = prepareRoleRequest({ ...admission, stageContext });
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  const observed = await runProtocol(prepared, {
    kind: "review",
    findings: [],
  });
  // then: the reviewer can apply the decision to its covered cards
  expect(observed.sdk.kind).toBe("completed");
  const { task } = observed.prompt as {
    task: { decisions?: unknown; review: { coverage: { cardId: string }[] } };
  };
  expect(task.decisions).toEqual([clarifiedRefund]);
  expect(task.review.coverage.map(({ cardId }) => cardId)).toEqual([
    "A",
    "B",
    "C",
  ]);
});

it("pauses stage review on missing, stale or unrelated clarification evidence", async () => {
  // given: a genuine review assignment with inconsistent decision evidence
  const admission = await reviewerAdmission("stage");
  const { runId, planRef, repository } = admission.launch.assignment;
  const source = {
    owner: { runId, planRef, repository },
    version: admission.facts.stateVersion,
    decisions: [clarifiedRefund],
  };
  const staleEvidence = [
    null,
    { ...source, version: source.version - 1 },
    { ...source, owner: { ...source.owner, planRef: "old-approval" } },
    {
      ...source,
      decisions: [{ ...clarifiedRefund, affectedCards: ["outside-stage"] }],
    },
    { ...source, decisions: [clarifiedRefund, clarifiedRefund] },
  ];
  // when: stage admission receives each inconsistent source
  for (const stageContext of staleEvidence) {
    const result = prepareRoleRequest({ ...admission, stageContext });
    // then: no request is provided for launch
    expect(result).toMatchObject({
      kind: "paused",
      reason: "stage-context-unavailable",
    });
  }
});

function stageLedger(admission: Awaited<ReturnType<typeof reviewerAdmission>>) {
  if (admission.facts.approval.kind !== "ordinary-review")
    throw Error("Missing review fixture");
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), "runner-stage-context-"),
  );
  roots.push(root);
  const store = openStorage(join(root, "store"), "create");
  const run: Run = {
    state: admission.facts.approval.intent.state,
    version: admission.facts.stateVersion,
    phase: "checked",
    spentUsd: "0",
    sessionsStarted: 3,
  };
  const owner = runOwner(run);
  const question = {
    id: clarifiedRefund.id,
    generation: clarifiedRefund.generation,
    affectedCards: clarifiedRefund.affectedCards,
    text: clarifiedRefund.question,
    askedAt: "2026-02-01T10:00:00Z",
    answer: {
      text: clarifiedRefund.answer,
      kind: "clarification",
      at: "2026-02-01T10:01:00Z",
    },
  };
  const recorded = {
    runId: owner.runId,
    planRef: owner.planRef,
    operator: run.state.owner,
    eventId: "answered-refund-question",
    question,
  };
  expect(store.write((tx) => tx.insert("run", [owner.runId], run))).toBe(
    "recorded",
  );
  return { store, owner, run, recorded };
}

it("requires both the authenticated answer and its matching durable event", async () => {
  // given: an answered question in the exact run and plan with missing provenance
  const admission = await reviewerAdmission("stage");
  const { store, owner, run, recorded } = stageLedger(admission);
  using db = store;
  const key = [
    owner.runId,
    owner.planRef,
    recorded.question.id,
    recorded.question.generation,
  ];
  expect(
    db.write((tx) => tx.insert("execution-question", key, recorded.question)),
  ).toBe("recorded");
  // when and then: the question alone and an answer without its event are unavailable
  expect(
    readStageReviewContext(db, owner, run.version, run.state.owner),
  ).toBeNull();
  expect(db.write((tx) => tx.insert("execution-answer", key, recorded))).toBe(
    "recorded",
  );
  expect(
    readStageReviewContext(db, owner, run.version, run.state.owner),
  ).toBeNull();
  // and: an event with different decision evidence does not establish provenance
  expect(
    db.write((tx) =>
      runEvent(tx, owner, recorded.eventId, "execution-question-answered", {
        ...recorded.question,
        generation: 1,
      }),
    ),
  ).toBe("recorded");
  expect(
    readStageReviewContext(db, owner, run.version, run.state.owner),
  ).toBeNull();
});
