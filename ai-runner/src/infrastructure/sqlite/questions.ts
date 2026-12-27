import type {
  ExecutionAnswerPort,
  ExecutionAnswerIntent,
} from "../../domain/delivery/answers.js";
import type { BlockerRecoveryPort } from "../../domain/delivery/blocker-recovery.js";
import type {
  NotificationIntent,
  NotificationPort,
} from "../../domain/delivery/notifications.js";
import type { AskPort } from "../../domain/delivery/questions.js";
import type { WorkerReservation } from "../../domain/delivery/worker.js";
import { same, type Owner } from "../../domain/coordination/identity.js";
import { reopenStoppedStep, schedule, setWorkerEffect } from "./attempts.js";
import {
  authority,
  bump,
  currentRun,
  requireApproval,
  requireRun,
  requireSettledExecution,
  runEvent,
  runOwner,
  verdict,
  writeRun,
  type Reader,
  type Supervisor,
} from "./ledger.js";
import {
  requireCurrent,
  requireSynchronousWrite,
  type Storage,
  type Transaction,
} from "./storage.js";

type OpenQuestion = ExecutionAnswerIntent["previousQuestion"];
type Question = OpenQuestion | ExecutionAnswerIntent["question"];
type Notification = Readonly<{
  question: NotificationIntent["question"];
  attempts: NotificationIntent["attempts"];
  priorDrains: NotificationIntent["priorDrains"];
}>;
const scope = (o: Owner) => [o.runId, o.planRef];

function question(tx: Reader, owner: Owner, id: string, generation: number) {
  return tx.get<Question>("execution-question", [
    ...scope(owner),
    id,
    generation,
  ]);
}

function notification(
  tx: Reader,
  owner: Owner,
  id: string,
  generation: number,
): Notification | null {
  const q = question(tx, owner, id, generation);
  if (!q) return null;
  const history = tx.get<Omit<Notification, "question">>("notification", [
    ...scope(owner),
    id,
    generation,
  ]);
  return {
    question: { id, generation, text: q.text, open: q.answer === null },
    attempts: history?.attempts ?? [],
    priorDrains: history?.priorDrains ?? [],
  };
}

function addQuestion(tx: Transaction, owner: Owner, q: OpenQuestion) {
  const key = [...scope(owner), q.id];
  const prior = tx.get<number>("question-generation", key) ?? 0;
  requireCurrent(
    q.generation === prior + 1 &&
      (prior === 0 || question(tx, owner, q.id, prior)?.answer),
  );
  tx.insert("execution-question", [...key, q.generation], q);
  tx.put("question-generation", key, q.generation);
}

function updateBlockedCards(tx: Transaction, owner: Owner) {
  const run = currentRun(tx, owner.runId);
  requireCurrent(run);
  const saved = schedule(tx, run);
  requireCurrent(saved);
  const open = tx
    .all<Question>("execution-question", scope(owner))
    .filter((q) => !q.answer);
  tx.put("schedule", scope(owner), {
    ...saved,
    blockedCards: [...new Set(open.flatMap((q) => q.affectedCards))],
  });
}

type ReleasedBlock = Readonly<{
  id: string;
  generation: number;
  cardId: string;
  attemptId: string;
}>;

function releaseClarifiedSteps(tx: Transaction, owner: Owner) {
  const questions = tx.all<Question>("execution-question", scope(owner));
  for (const block of tx.all<ReleasedBlock>("released-block", scope(owner))) {
    const answer = question(tx, owner, block.id, block.generation)?.answer;
    if (
      answer?.kind !== "clarification" ||
      questions.some((q) => !q.answer && q.affectedCards.includes(block.cardId))
    )
      continue;
    reopenStoppedStep(tx, owner, block.attemptId);
    tx.delete("released-block", [
      ...scope(owner),
      block.id,
      block.generation,
      block.attemptId,
    ]);
  }
}

export function questions(
  store: Storage,
  supervisor: Supervisor,
  recordAnswer?: (tx: Transaction, intent: ExecutionAnswerIntent) => void,
) {
  const write = (change: (tx: Transaction) => void) =>
    writeRun(store, supervisor, supervisor.runId, change);
  const lookup = {
    integration: (id: string) =>
      store.read((tx) => tx.get("integration", [id])),
    blocker: (id: string) => store.read((tx) => tx.get("role-blocker", [id])),
  };
  const ask: AskPort = {
    ...lookup,
    claim: (id) => store.read((tx) => tx.get("claim", [id])),
    async apply(intent) {
      return verdict(
        write((tx) => {
          const owner = {
            runId: intent.state.runId,
            planRef: intent.planRef,
            repository: intent.state.repository,
          };
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId &&
              same(tx.get("links", scope(owner)) ?? [], intent.links),
          );
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          tx.expect("claim", [intent.claimId], intent.claim);
          tx.expect("role-blocker", [intent.attemptId], intent.blocker);
          requireCurrent(
            (tx.get<number>("question-generation", [
              ...scope(owner),
              intent.questionId,
            ]) ?? 0) === intent.priorGeneration,
          );
          const q = {
            id: intent.questionId,
            generation: intent.generation,
            text: intent.questionText,
            affectedCards: intent.affectedIds,
            askedAt: intent.at,
            answer: null,
          };
          addQuestion(tx, owner, q);
          updateBlockedCards(tx, owner);
          runEvent(tx, owner, intent.eventId, "execution-question-asked", q);
          bump(tx, run);
        }),
      );
    },
  };
  const recover: BlockerRecoveryPort = {
    ...lookup,
    async apply(intent) {
      return verdict(
        write((tx) => {
          const owner = {
            runId: intent.state.runId,
            planRef: intent.planRef,
            repository: intent.state.repository,
          };
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId &&
              same(tx.get("links", scope(owner)) ?? [], intent.links),
          );
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          tx.expect("role-blocker", [intent.marker.attemptId], intent.blocker);
          const claim = tx.get<WorkerReservation>("worker-reservation", [
            intent.claim.attemptId,
          ]);
          requireCurrent(
            claim?.status === "registered" &&
              claim.claimId === intent.claim.id &&
              claim.generation === intent.claim.generation &&
              claim.head === intent.claim.head &&
              claim.path === intent.claim.path &&
              claim.runId === owner.runId &&
              claim.planRef === owner.planRef &&
              claim.cardId === intent.claim.cardId,
          );
          const old = question(
            tx,
            owner,
            intent.question.id,
            intent.question.generation,
          );
          requireCurrent(intent.questionRecorded === (old !== null));
          if (old)
            requireCurrent(
              old.text === intent.question.text &&
                same(old.affectedCards, intent.question.affectedIds),
            );
          else
            addQuestion(tx, owner, {
              id: intent.question.id,
              generation: intent.question.generation,
              text: intent.question.text,
              affectedCards: intent.question.affectedIds,
              askedAt: intent.state.history.at(-1)!.approval!.at,
              answer: null,
            });
          tx.insert("released-claim", [claim.claimId], claim);
          const { id, generation } = intent.question;
          tx.insert(
            "released-block",
            [...scope(owner), id, generation, claim.attemptId],
            {
              id,
              generation,
              cardId: claim.cardId,
              attemptId: claim.attemptId,
            } satisfies ReleasedBlock,
          );
          tx.delete("claim", [claim.claimId]);
          tx.delete("worker-reservation", [claim.attemptId]);
          setWorkerEffect(tx, owner, claim.cardId, null);
          updateBlockedCards(tx, owner);
          releaseClarifiedSteps(tx, owner);
          runEvent(
            tx,
            owner,
            intent.eventId,
            "execution-claim-recovered",
            intent.marker,
          );
          bump(tx, run);
        }),
      );
    },
  };
  const answer: ExecutionAnswerPort = {
    ...lookup,
    recordedAnswer: (runId, ref, id, generation, proof) =>
      store.read((tx) => {
        if (!same(authority(tx, runId, proof.proofId), proof)) return undefined;
        return tx.get("execution-answer", [runId, ref, id, generation]);
      }),
    async apply(intent) {
      return verdict(
        write((tx) => {
          const owner = {
            runId: intent.state.runId,
            planRef: intent.planRef,
            repository: intent.state.repository,
          };
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId &&
              same(run.state, intent.previousState) &&
              intent.authority.actor === run.state.owner &&
              same(tx.get("links", scope(owner)) ?? [], intent.links) &&
              same(schedule(tx, run)?.workerEffects, intent.workerEffects),
          );
          tx.expect(
            "authority",
            [owner.runId, intent.authority.proofId],
            intent.authority,
          );
          const q = intent.question;
          const active = run.state.history.at(-1);
          requireCurrent(active?.approval && active.review);
          requireApproval(
            tx,
            run,
            intent.previousState,
            intent.authority,
            active.review.receiptId,
            active.approval.proofId,
          );
          tx.expect(
            "question-generation",
            [...scope(owner), q.id],
            q.generation,
          );
          if (q.answer.kind === "requirement-change")
            requireSettledExecution(tx, owner);
          const key = [...scope(owner), q.id, q.generation];
          tx.expect("execution-question", key, intent.previousQuestion);
          tx.insert("execution-answer", key, {
            runId: owner.runId,
            planRef: owner.planRef,
            operator: run.state.owner,
            eventId: intent.event.id,
            question: q,
          });
          tx.put("execution-question", key, q);
          updateBlockedCards(tx, owner);
          if (q.answer.kind === "clarification")
            releaseClarifiedSteps(tx, owner);
          runEvent(tx, owner, intent.event.id, intent.event.kind, q);
          requireSynchronousWrite(recordAnswer?.(tx, intent));
          bump(tx, run, {
            state: intent.state,
            ...(q.answer.kind === "requirement-change"
              ? { phase: "planning" as const }
              : {}),
          });
        }),
      );
    },
  };
  const notifications: NotificationPort = {
    fakeDelivery: (runId, id, generation) =>
      store.read((tx) => {
        const run = currentRun(tx, runId);
        return run
          ? tx.get("fake-delivery", [...scope(runOwner(run)), id, generation])
          : null;
      }),
    notification: (runId, id, generation) =>
      store.read((tx) => {
        const run = currentRun(tx, runId);
        return run ? notification(tx, runOwner(run), id, generation) : null;
      }),
    async apply(intent) {
      return verdict(
        write((tx) => {
          const owner = {
            runId: intent.state.runId,
            planRef: intent.planRef,
            repository: intent.state.repository,
          };
          const run = requireRun(tx, owner, intent.expectedVersion);
          requireCurrent(
            owner.runId === supervisor.runId &&
              same(
                notification(tx, owner, intent.question.id, intent.generation),
                {
                  question: intent.question,
                  attempts: intent.attempts,
                  priorDrains: intent.priorDrains,
                },
              ),
          );
          requireApproval(
            tx,
            run,
            intent.state,
            intent.authority,
            intent.planReviewId,
            intent.approvalProofId,
          );
          const key = [...scope(owner), intent.question.id, intent.generation];
          tx.expect("fake-delivery", key, intent.priorDelivery);
          const reserve = intent.action === "reserve";
          const attempts = reserve
            ? [
                ...intent.attempts,
                { id: intent.attemptId, result: "uncertain" },
              ]
            : intent.attempts.map((a) =>
                a.id === intent.attemptId ? { ...a, result: intent.result } : a,
              );
          const priorDrains = reserve
            ? [...intent.priorDrains, intent.drainId]
            : intent.priorDrains;
          tx.put("notification", key, { attempts, priorDrains });
          runEvent(
            tx,
            owner,
            `fake-notification:${JSON.stringify([...key, intent.eventId])}`,
            "fake-notification",
            {
              action: intent.action,
              attemptId: intent.attemptId,
            },
          );
          bump(tx, run);
        }),
      );
    },
  };
  return {
    ask,
    recover,
    answer,
    notifications,
    notificationHistory: (owner: Owner, id: string, generation: number) =>
      store.read((tx) => ({
        projection: notification(tx, owner, id, generation),
        delivery: tx.get("fake-delivery", [...scope(owner), id, generation]),
      })),
    pending: (owner: Owner) =>
      store.read((tx) =>
        tx
          .all<Question>("execution-question", scope(owner))
          .filter((q) => !q.answer),
      ),
    receiveFake(
      owner: Owner,
      q: NotificationIntent["question"],
      attemptId: string,
    ) {
      return write((tx) => {
        const run = requireRun(tx, owner);
        const current = notification(tx, owner, q.id, q.generation);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            current?.question.open &&
            same(current.question, q) &&
            current.attempts.some(
              (attempt) =>
                attempt.id === attemptId && attempt.result === "uncertain",
            ),
        );
        const key = [...scope(owner), q.id, q.generation];
        if (!tx.get("fake-delivery", key))
          tx.insert("fake-delivery", key, {
            kind: "fake-receipt",
            runId: owner.runId,
            planRef: owner.planRef,
            question: q,
            attemptId,
          });
      });
    },
  };
}
