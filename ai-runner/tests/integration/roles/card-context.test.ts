import { temporaryHome } from "../sqlite/fixtures.js";
import { withRoleWorkspace } from "../../fixtures/roles/workspace.js";
import { aroundEach, expect, it } from "vitest";
import type { Blocker } from "../../../src/domain/delivery/blocker.js";
import type { ExecutionAnswerIntent } from "../../../src/domain/delivery/answers.js";
import { readCardRoleContext } from "../../../src/infrastructure/config/composition-stage-context.js";
import {
  insertEvent,
  runEvent,
  runOwner,
  type Run,
} from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import {
  prepareRoleRequest,
  type RoleAdmission,
} from "../../../src/interfaces/roles/index.js";
import { authorAdmission } from "../../fixtures/roles/assignments.js";
import {
  checkCorrectionAdmission,
  reviewerAdmission,
} from "../../fixtures/roles/reviews.js";

aroundEach(withRoleWorkspace);

function cardLedger(
  admission: RoleAdmission,
  store: ReturnType<typeof openStorage>,
) {
  const { approval, stateVersion } = admission.facts;
  if (approval.kind === "conflict" || approval.kind === "sync-review")
    throw Error("Expected an ordinary card approval");
  const assignment = admission.launch.assignment;
  if (assignment.scope.kind !== "card") throw Error("Expected a card role");
  const { cardId } = assignment.scope;
  const run: Run = {
    state: approval.intent.state,
    version: stateVersion,
    phase: "checked",
    spentUsd: "0",
    sessionsStarted: 3,
  };
  const owner = runOwner(run);
  const operator = run.state.owner;
  const key = (id: string) => [owner.runId, owner.planRef, id, 1];
  expect(store.write((tx) => tx.insert("run", [owner.runId], run))).toBe(
    "recorded",
  );

  function record(
    id: string,
    claimingCard: string,
    answer: string | null,
    options: {
      reportedCards?: string[];
      answeredCards?: string[];
      answeredText?: string;
    } = {},
  ) {
    const reportedCards = options.reportedCards ?? [claimingCard];
    const affectedCards = options.answeredCards ?? [
      ...new Set([claimingCard, ...reportedCards]),
    ];
    const attemptId = `attempt-${id}`;
    const reservation = {
      runId: owner.runId,
      planRef: owner.planRef,
      cardId: claimingCard,
      claimId: `claim-${id}`,
      claimGeneration: 1,
      ownerAttemptId: attemptId,
      ownerActor: "worker",
      actor: "worker",
      attemptId,
      role: "implementer" as const,
      head: assignment.worktree.head,
    };
    const questionText = `Which rule applies to ${id}?`;
    const blocker: Blocker = {
      contributors: [],
      reservation,
      result: {
        ...reservation,
        kind: "blocker",
        questionId: id,
        generation: 1,
        questionText,
        consequence: "The result is ambiguous.",
        recommendation: "Use the approved rule.",
        affectedIds: reportedCards,
        output: `prior output for ${id}`,
      },
      effect: { attemptId, status: "verified-stopped" },
    };
    const event = {
      version: 1,
      id: `result-${id}`,
      runId: owner.runId,
      planRef: owner.planRef,
      transitionId: `transition-${id}`,
      attemptId,
      kind: "role-result",
      evidenceIds: [`observation-${id}`],
    };
    const question:
      | ExecutionAnswerIntent["question"]
      | ExecutionAnswerIntent["previousQuestion"] = {
      id,
      generation: 1,
      text: options.answeredText ?? questionText,
      affectedCards,
      askedAt: "2026-02-01T10:00:00Z",
      answer:
        answer === null
          ? null
          : {
              kind: "clarification",
              text: answer,
              at: "2026-02-01T10:01:00Z",
            },
    };
    const answerEventId = `answer-${id}`;
    const completion = { state: "blocked", evidence: { blocker }, event };
    expect(
      store.write((tx) => {
        tx.insert("role-blocker", [attemptId], blocker);
        tx.insert("role-result", [owner.runId, attemptId], completion);
        tx.insert("result-event", [event.id], completion);
        insertEvent(tx, event);
        tx.insert("execution-question", key(id), question);
        if (question.answer) {
          tx.insert("execution-answer", key(id), {
            runId: owner.runId,
            planRef: owner.planRef,
            operator,
            eventId: answerEventId,
            question,
          });
          runEvent(
            tx,
            owner,
            answerEventId,
            "execution-question-answered",
            question,
          );
        }
      }),
    ).toBe("recorded");
    return { question, answerEventId };
  }

  function read() {
    return readCardRoleContext(store, owner, run.version, operator);
  }
  function prepare() {
    const cardContext = read();
    const { cardContext: _placeholder, ...input } = admission;
    return prepareRoleRequest({
      ...input,
      ...(cardContext ? { cardContext } : {}),
    });
  }
  return { owner, run, cardId, operator, key, read, prepare, record };
}

it.each([
  ["implementer", () => authorAdmission(true)],
  ["card reviewer", () => reviewerAdmission("card")],
  ["corrector", checkCorrectionAdmission],
] as const)(
  "projects the %s context in recorded order",
  async (_, admission) => {
    // given: two clarifications for the assigned card and an independent open blocker
    using temp = temporaryHome();
    using db = openStorage(temp.home, "create");
    const fixture = cardLedger(await admission(), db);
    fixture.record(
      "z-first",
      fixture.cardId,
      "Start with the approved deduction.",
    );
    fixture.record("a-second", fixture.cardId, "Round only after applying it.");
    fixture.record("b-open", "A", null);

    // when: supplying the live SQLite context to the ordinary role admission
    const context = fixture.read();
    const prepared = fixture.prepare();

    // then: reports and decisions follow their recorded events
    expect(context?.reports).toMatchObject([
      { questionId: "z-first" },
      { questionId: "a-second" },
      { questionId: "b-open" },
    ]);
    if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
    expect(JSON.parse(prepared.request.task).decisions).toEqual([
      expect.objectContaining({
        id: "z-first",
        answer: "Start with the approved deduction.",
        output: "prior output for z-first",
      }),
      expect.objectContaining({
        id: "a-second",
        answer: "Round only after applying it.",
        output: "prior output for a-second",
      }),
    ]);
  },
);

it.each(["answer row", "answer event", "blocker event"] as const)(
  "pauses before producing a role request when the %s is missing",
  async (defect) => {
    // given: a genuine approval and an incomplete decision history
    using temp = temporaryHome();
    using db = openStorage(temp.home, "create");
    const fixture = cardLedger(await authorAdmission(true), db);
    const { answerEventId } = fixture.record(
      "answered",
      fixture.cardId,
      "Apply the deduction.",
    );
    expect(
      db.write((tx) => {
        if (defect === "answer row")
          tx.delete("execution-answer", fixture.key("answered"));
        else
          tx.delete("event-id", [
            defect === "answer event" ? answerEventId : "result-answered",
          ]);
      }),
    ).toBe("recorded");

    // when and then: the card admission receives no trustworthy context
    expect(fixture.prepare()).toMatchObject({
      kind: "paused",
      reason: "card-context-unavailable",
    });
  },
);

it.each(["question text", "affected cards"] as const)(
  "pauses when the answered question and blocker disagree on %s",
  async (defect) => {
    // given: internally consistent blocker and answer records with different decision subjects
    using temp = temporaryHome();
    using db = openStorage(temp.home, "create");
    const fixture = cardLedger(await authorAdmission(true), db);
    if (defect === "question text") {
      fixture.record("deduction", fixture.cardId, "Yes.", {
        answeredText: "Should we round the deduction?",
      });
    } else {
      fixture.record("deduction", "A", "Yes.", {
        reportedCards: [fixture.cardId],
        answeredCards: ["A"],
      });
    }

    // when and then: the role cannot receive an answer to a different question or card
    expect(fixture.prepare()).toMatchObject({
      kind: "paused",
      reason: "card-context-unavailable",
    });
  },
);

it("uses the claiming card as part of the recorded decision scope", async () => {
  // given: the blocker names card A and the writer also records the claiming card
  using temp = temporaryHome();
  using db = openStorage(temp.home, "create");
  const fixture = cardLedger(await authorAdmission(true), db);
  fixture.record("deduction", fixture.cardId, "Use the approved deduction.", {
    reportedCards: ["A"],
  });

  // when: preparing a role for the claiming card
  const prepared = fixture.prepare();

  // then: the verified answer applies to that card as well
  if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
  expect(JSON.parse(prepared.request.task).decisions).toEqual([
    expect.objectContaining({
      id: "deduction",
      answer: "Use the approved deduction.",
    }),
  ]);
});

it("verifies empty history while preserving a pending blocker on the assigned card", async () => {
  // given: an approved ordinary card with an empty ledger
  using temp = temporaryHome();
  using db = openStorage(temp.home, "create");
  const fixture = cardLedger(await authorAdmission(true), db);
  const first = fixture.prepare();
  if (first.kind !== "prepared") throw Error(JSON.stringify(first));
  expect(JSON.parse(first.request.task).decisions).toEqual([]);

  // when: the card has an open question
  fixture.record("pending", fixture.cardId, null, { reportedCards: ["A"] });

  // then: the source retains its report and the card still requires an answer
  expect(fixture.read()).toMatchObject({
    reports: [{ questionId: "pending" }],
    answers: [],
  });
  expect(fixture.prepare()).toMatchObject({
    kind: "paused",
    reason: "card-context-unavailable",
  });
});

it("authenticates the requested run, owner, plan and version even without decisions", async () => {
  // given: an empty ledger at the real state version
  using temp = temporaryHome();
  using db = openStorage(temp.home, "create");
  const { owner, run, operator } = cardLedger(await authorAdmission(true), db);

  // when and then: stale or unrelated requests have no verified empty context
  expect(readCardRoleContext(db, owner, run.version - 1, operator)).toBeNull();
  expect(
    readCardRoleContext(db, owner, run.version, "unrelated-operator"),
  ).toBeNull();
  expect(
    readCardRoleContext(
      db,
      { ...owner, planRef: "previous-plan" },
      run.version,
      operator,
    ),
  ).toBeNull();
  expect(
    readCardRoleContext(
      db,
      { ...owner, repository: "/unrelated/repository" },
      run.version,
      operator,
    ),
  ).toBeNull();
});
