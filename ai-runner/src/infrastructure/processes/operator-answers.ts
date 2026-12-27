import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { same } from "../../domain/coordination/identity.js";
import type {
  answerAndReplan,
  ExecutionAnswerIntent,
} from "../../domain/delivery/answers.js";
import type { CliError } from "../../interfaces/cli/cli.js";
import {
  currentRun,
  requireSupervisor,
  runOwner,
  writeRun,
  type Supervisor,
} from "../sqlite/ledger.js";
import {
  requireCurrent,
  type Storage,
  type Transaction,
} from "../sqlite/storage.js";
import { acquireCustody } from "./custody.js";

const decisionFields = z.strictObject({
  runId: z.string().min(1),
  planRef: z.string().min(1),
  operator: z.string().min(1),
  questionId: z.string().min(1),
  generation: z.number().int().positive().safe(),
  answerKind: z.enum(["clarification", "requirement-change"]),
  answer: z.string().refine((text) => text.trim().length > 0),
});

const validateDecisionInput = decisionFields.safeParse;

export type OperatorDecision = Readonly<z.infer<typeof decisionFields>>;
export type Answered = Extract<
  Awaited<ReturnType<typeof answerAndReplan>>,
  { kind: "answered" }
>;
export type RecordAnswer = (
  tx: Transaction,
  intent: ExecutionAnswerIntent,
) => void;

type Route = Readonly<{ epoch: Supervisor; planRef: string }>;
type Pending = Readonly<{
  id: string;
  epoch: Supervisor;
  decision: OperatorDecision;
}>;
type Rejected = Readonly<{
  kind: "rejected";
  category: CliError["category"];
  message: string;
}>;
export type OperatorAnswerResult = Answered | Rejected;
type Handler = (
  decision: OperatorDecision,
  id: string,
  record: RecordAnswer,
) => Promise<OperatorAnswerResult>;

const routeCollection = "operator-answer-route";
const pendingCollection = "operator-answer-pending";
const resultCollection = "operator-answer-result";
const unavailable =
  "The foreground stopped before recording this decision. Inspect status and explicitly answer the current question.";
const conflict = (message: string): Rejected => ({
  kind: "rejected",
  category: "conflict",
  message,
});

function complete(
  tx: Transaction,
  pending: Pending,
  outcome: OperatorAnswerResult,
) {
  const key = [pending.epoch.runId];
  tx.expect(pendingCollection, key, pending);
  tx.insert(resultCollection, [...key, pending.id], outcome);
  tx.delete(pendingCollection, key);
}

function foregroundHasCustody(store: Storage, runId: string) {
  using idle = acquireCustody(store.home, runId, "foreground", "shared");
  return idle === null;
}

/** Submit an inert request through the private store. Only the foreground
 * can authorize and commit the workflow transition. */
export async function submitOperatorAnswer(
  store: Storage,
  raw: OperatorDecision,
) {
  const parsed = validateDecisionInput(raw);
  if (!parsed.success)
    return conflict(
      "The question or execution evidence does not admit that decision.",
    );
  const decision = parsed.data;
  const scope = [decision.runId];
  const route = store.read((tx) => {
    const current = tx.get<Route>(routeCollection, scope);
    return current && same(current.epoch, tx.get("supervisor", scope))
      ? current
      : null;
  });
  if (!route || !foregroundHasCustody(store, decision.runId)) return null;
  if (route.planRef !== decision.planRef)
    return conflict("The foreground owns a different plan reference.");
  const pending = {
    id: randomUUID(),
    epoch: route.epoch,
    decision,
  } satisfies Pending;
  const admitted = store.write((tx) => {
    requireSupervisor(tx, decision.runId, route.epoch);
    tx.expect(routeCollection, scope, route);
    const run = currentRun(tx, decision.runId);
    requireCurrent(
      run &&
        run.state.owner === decision.operator &&
        runOwner(run).planRef === decision.planRef,
    );
    tx.expect(
      "question-generation",
      [...scope, decision.planRef, decision.questionId],
      decision.generation,
    );
    tx.expect(pendingCollection, scope, null);
    tx.insert(pendingCollection, scope, pending);
  });
  if (admitted !== "recorded")
    return conflict(
      "The foreground or question changed, or another operator decision is pending. Inspect status before retrying.",
    );

  for (;;) {
    const { outcome, supervisor } = store.read((tx) => ({
      outcome: tx.get<OperatorAnswerResult>(resultCollection, [
        ...scope,
        pending.id,
      ]),
      supervisor: tx.get<Supervisor>("supervisor", scope),
    }));
    if (outcome) return outcome;
    if (
      !same(supervisor, route.epoch) ||
      !foregroundHasCustody(store, decision.runId)
    ) {
      // The exact slot is also fenced by the answer transaction. Either its
      // receipt already won or removing this slot prevents subsequent apply.
      store.write((tx) => complete(tx, pending, conflict(unavailable)));
    }
    await delay(50);
  }
}

function validateQueuedDecision(
  pending: Pending,
  epoch: Supervisor,
  planRef: string,
) {
  const parsed = validateDecisionInput(pending.decision);
  if (
    !parsed.success ||
    parsed.data.runId !== epoch.runId ||
    parsed.data.planRef !== planRef
  )
    return null;
  return parsed.data;
}

function validateAnswerIntent(
  intent: ExecutionAnswerIntent,
  decision: OperatorDecision,
  pendingId: string,
) {
  requireCurrent(
    intent.event.runId === decision.runId &&
      intent.planRef === decision.planRef &&
      intent.question.id === decision.questionId &&
      intent.question.generation === decision.generation &&
      intent.question.answer.text === decision.answer &&
      intent.question.answer.kind === decision.answerKind &&
      intent.authority.actor === decision.operator &&
      intent.event.id === pendingId,
  );
}

/** Publish a request route only after acquiring exclusive foreground custody. */
export function foregroundAnswerRoute(
  store: Storage,
  epoch: Supervisor,
  planRef: string,
) {
  const scope = [epoch.runId];
  const route = { epoch, planRef } satisfies Route;
  if (
    writeRun(store, epoch, epoch.runId, (tx) => {
      const pending = tx.get<Pending>(pendingCollection, scope);
      if (pending) complete(tx, pending, conflict(unavailable));
      tx.put(routeCollection, scope, route);
    }) !== "recorded"
  )
    throw Error("Could not publish the operator decision route");

  return {
    async service(handle: Handler) {
      const pending = store.read((tx) =>
        tx.get<Pending>(pendingCollection, scope),
      );
      if (!pending || !same(pending.epoch, epoch)) return;
      const finish = (outcome: OperatorAnswerResult) =>
        writeRun(store, epoch, epoch.runId, (tx) =>
          complete(tx, pending, outcome),
        );
      const decision = validateQueuedDecision(pending, epoch, planRef);
      if (!decision) {
        finish(
          conflict("The queued decision does not belong to this foreground."),
        );
        return;
      }
      try {
        const outcome = await handle(decision, pending.id, (tx, intent) => {
          validateAnswerIntent(intent, decision, pending.id);
          complete(tx, pending, {
            kind: "answered",
            planRef,
            questionId: intent.question.id,
            generation: intent.question.generation,
            eventId: intent.event.id,
          });
        });
        // An identical replay returns its existing receipt without calling apply.
        finish(outcome);
      } catch {
        finish(
          conflict(
            "The foreground could not verify the queued decision. Inspect status.",
          ),
        );
      }
    },
    close() {
      writeRun(store, epoch, epoch.runId, (tx) => {
        tx.expect(routeCollection, scope, route);
        const pending = tx.get<Pending>(pendingCollection, scope);
        if (pending) complete(tx, pending, conflict(unavailable));
        tx.delete(routeCollection, scope);
      });
    },
  };
}
