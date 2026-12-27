import {
  effectKey,
  validEffectReservation,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import {
  same,
  sameOwner,
  type Owner,
} from "../../domain/coordination/identity.js";
import { pathsWithinScope } from "../../domain/coordination/worktrees.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { ExecutionAnswerIntent } from "../../domain/delivery/answers.js";
import type {
  ConflictDecisionSubject,
  ReadConflictDecisions,
} from "../../interfaces/conflict-role/decision-context.js";
import type { StageReviewContext } from "../../interfaces/roles/context.js";
import { effectSlot } from "../sqlite/effects.js";
import { currentRun, runOwner, type Reader } from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";

type AnsweredQuestion = ExecutionAnswerIntent["question"];
type Question = AnsweredQuestion | ExecutionAnswerIntent["previousQuestion"];
type RecordedAnswer = Readonly<{
  runId: string;
  planRef: string;
  operator: string;
  eventId: string;
  question: AnsweredQuestion;
}>;
type AnswerEvent = Owner &
  Readonly<{
    id: string;
    kind: "execution-question-answered";
    evidence: AnsweredQuestion;
  }>;

function currentDecisionRun(
  tx: Reader,
  owner: Owner,
  version: number,
  operator: string,
) {
  const run = currentRun(tx, owner.runId);
  return run &&
    run.version === version &&
    sameOwner(runOwner(run), owner) &&
    run.state.owner === operator
    ? run
    : null;
}

function indexedEvent<T>(tx: Reader, runId: string, eventId: string) {
  const indexed = tx.get<{ runId: string; position: number }>("event-id", [
    eventId,
  ]);
  if (
    indexed?.runId !== runId ||
    !Number.isSafeInteger(indexed.position) ||
    indexed.position <= 0
  )
    return null;
  const event = tx.get<T>("event", [
    runId,
    String(indexed.position).padStart(16, "0"),
  ]);
  return event === null ? null : { event, position: indexed.position };
}

function readClarifications(tx: Reader, owner: Owner, operator: string) {
  const { runId, planRef, repository } = owner;
  const scope = [runId, planRef];
  const questions = tx.all<Question>("execution-question", scope);
  const joined = [];
  const eventIds = new Set<string>();
  for (const question of questions) {
    if (question.answer === null) continue;
    const key = [...scope, question.id, question.generation];
    const recorded = tx.get<RecordedAnswer>("execution-answer", key);
    if (
      question.answer?.kind !== "clarification" ||
      !recorded ||
      recorded.runId !== runId ||
      recorded.planRef !== planRef ||
      recorded.operator !== operator ||
      typeof recorded.eventId !== "string" ||
      !recorded.eventId.trim() ||
      eventIds.has(recorded.eventId) ||
      !same(tx.get("execution-question", key), question) ||
      !same(recorded.question, question)
    )
      return null;
    const indexed = indexedEvent<AnswerEvent>(tx, runId, recorded.eventId);
    if (!indexed) return null;
    const { event, position } = indexed;
    if (
      !same(event, {
        id: recorded.eventId,
        runId,
        planRef,
        repository,
        kind: "execution-question-answered",
        evidence: question,
      })
    )
      return null;
    eventIds.add(event.id);
    joined.push({
      position,
      decision: { ...recorded, event },
    });
  }

  // A verified join accounts for orphaned answers and events as well as missing rows.
  const answers = tx.all<RecordedAnswer>("execution-answer", scope);
  const events = tx
    .all<AnswerEvent>("event", [runId])
    .filter(
      (event) =>
        event.planRef === planRef &&
        event.kind === "execution-question-answered",
    );
  if (joined.length !== answers.length || joined.length !== events.length)
    return null;
  return joined
    .sort((a, b) => a.position - b.position)
    .map(({ decision }) => decision);
}

export function readStageReviewContext(
  store: Storage,
  owner: Owner,
  version: number,
  operator: string,
): StageReviewContext | null {
  return store.inspect((tx) => {
    if (!currentDecisionRun(tx, owner, version, operator)) return null;
    const clarifications = readClarifications(tx, owner, operator);
    if (!clarifications) return null;
    return {
      owner,
      version,
      decisions: clarifications.map(({ question }) => ({
        id: question.id,
        generation: question.generation,
        affectedCards: question.affectedCards,
        question: question.text,
        answer: question.answer.text,
      })),
    };
  });
}

function currentConflictSubject(tx: Reader, subject: ConflictDecisionSubject) {
  const {
    owner,
    operator,
    version,
    reservationId,
    sync,
    base,
    files,
    cardIds,
  } = subject;
  const run = currentDecisionRun(tx, owner, version, operator);
  const active = run?.state.history.at(-1);
  const slot = tx.get<EffectSlot>("effect", [reservationId]);
  if (
    active?.status !== "approved" ||
    active.approval?.operator !== operator ||
    slot?.state !== "reserved" ||
    slot.reservation.id !== reservationId ||
    !sameOwner(slot.reservation.owner, owner) ||
    !validEffectReservation(slot.reservation)
  )
    return false;

  const { reservation } = slot;
  const { target } = reservation;
  if (
    target.kind !== "model" ||
    target.assignment.role !== "conflict-resolution"
  )
    return false;
  const packet = target.conflictPacket;
  const scope = [owner.runId, owner.planRef];
  if (
    packet?.base !== base ||
    !same(effectSlot(tx, effectKey(reservation)), slot) ||
    !same(target.sync, sync) ||
    !same(tx.get("sync-binding", scope), sync) ||
    !same(tx.get("conflict-packet", scope), packet)
  )
    return false;

  const conflictFiles = [...new Set(packet.hunks.map(({ path }) => path))];
  const affectedCards = active.plan.cards
    .filter(({ allowedFiles }) =>
      conflictFiles.some((path) => pathsWithinScope(allowedFiles, [path])),
    )
    .map(({ id }) => id);
  return same(files, conflictFiles) && same(cardIds, affectedCards);
}

export async function readConflictDecisions(
  store: Storage,
  subject: ConflictDecisionSubject,
): ReturnType<ReadConflictDecisions> {
  return store.inspect((tx) => {
    if (!currentConflictSubject(tx, subject)) return { kind: "unavailable" };
    const clarifications = readClarifications(
      tx,
      subject.owner,
      subject.operator,
    );
    if (!clarifications) return { kind: "unavailable" };
    return { kind: "verified", subject, clarifications };
  });
}

type Blocker = NonNullable<RoleCompletionIntent["evidence"]["blocker"]>;

function readBlockerReports(tx: Reader, owner: Owner) {
  const { runId, planRef } = owner;
  const blockers = tx
    .all<Blocker>("role-blocker")
    .filter(
      ({ reservation }) =>
        reservation.runId === runId && reservation.planRef === planRef,
    );
  const ordered = [];
  for (const blocker of blockers) {
    const { attemptId } = blocker.reservation;
    const completion = tx.get<RoleCompletionIntent>("role-result", [
      runId,
      attemptId,
    ]);
    if (
      completion?.state !== "blocked" ||
      !same(completion.evidence?.blocker, blocker) ||
      completion.event?.kind !== "role-result" ||
      completion.event.runId !== runId ||
      completion.event.planRef !== planRef ||
      completion.event.attemptId !== attemptId
    )
      return null;
    const indexed = indexedEvent(tx, runId, completion.event.id);
    if (!indexed || !same(indexed.event, completion.event)) return null;
    ordered.push({ position: indexed.position, blocker });
  }
  return ordered
    .sort((a, b) => a.position - b.position)
    .map(
      ({
        blocker: {
          reservation: { cardId },
          result: {
            runId,
            planRef,
            questionId,
            generation,
            questionText,
            attemptId,
            output,
            affectedIds,
          },
        },
      }) => ({
        runId,
        planRef,
        questionId,
        generation,
        questionText,
        attemptId,
        output,
        affectedIds: [...new Set([cardId, ...affectedIds])],
      }),
    );
}

export function readCardRoleContext(
  store: Storage,
  owner: Owner,
  version: number,
  operator: string,
) {
  return store.inspect((tx) => {
    if (!currentDecisionRun(tx, owner, version, operator)) return null;
    const clarifications = readClarifications(tx, owner, operator);
    if (!clarifications) return null;
    const reports = readBlockerReports(tx, owner);
    if (!reports) return null;
    const questionKey = (id: string, generation: number) =>
      JSON.stringify([id, generation]);
    const byQuestion = new Map(
      reports.map((report) => [
        questionKey(report.questionId, report.generation),
        report,
      ]),
    );
    const answers = [];
    for (const { runId, planRef, question } of clarifications) {
      const report = byQuestion.get(
        questionKey(question.id, question.generation),
      );
      if (
        !report ||
        report.runId !== runId ||
        report.planRef !== planRef ||
        report.questionText !== question.text ||
        !same(report.affectedIds, question.affectedCards)
      )
        return null;
      answers.push({
        runId,
        planRef,
        questionId: question.id,
        generation: question.generation,
        kind: question.answer.kind,
        answer: question.answer.text,
      });
    }
    return { owner, version, reports, answers };
  });
}
