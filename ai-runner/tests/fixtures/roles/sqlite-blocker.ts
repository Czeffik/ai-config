import { expect } from "vitest";
import {
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import type { DeliveryReservationIntent } from "../../../src/domain/delivery/authorization.js";
import { askExecutionQuestion } from "../../../src/domain/delivery/questions.js";
import type { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import type { RoleSettlement } from "../../../src/interfaces/roles/index.js";

type Store = ReturnType<typeof openSqliteRunner>;
type Observation = RoleCompletionIntent["evidence"]["observation"];
type Context = Pick<DeliveryReservationIntent, "state" | "links" | "authority">;

export async function recordBlockerQuestion(
  store: Store,
  { roles, questions }: ReturnType<Store["run"]>,
  context: Context,
  digest: (value: string) => string,
  settlement: RoleSettlement,
  observation: Observation,
) {
  expect(observation.result.kind).toBe("blocker");
  if (observation.result.kind !== "blocker") throw Error("expected blocker");
  const owner = observation.assignment;
  expect(roles.observe(observation)).toBe("recorded");
  const now = () => store.readRun(owner.runId)!.version;
  const command = { ...settlement.command, expectedVersion: now() };
  expect(
    await recordRoleCompletion(
      command,
      roles.completionFacts(command)!,
      roles.completionPort(),
    ),
  ).toMatchObject({ kind: "recorded" });
  const result = roles.result(owner, owner.attemptId);
  const claim = result?.evidence.blocker?.reservation;
  expect(result).toMatchObject({ state: "blocked", evidence: { observation } });
  if (!claim) throw Error("missing durable blocker claim");
  const q = observation.result.question;
  const asked = await askExecutionQuestion(
    {
      ...context,
      digest,
      planRef: owner.planRef,
      operator: context.state.owner,
      expectedVersion: now(),
      observedHead: claim.head,
      attemptId: owner.attemptId,
      claimId: claim.claimId,
      claimGeneration: claim.claimGeneration,
      questionId: q.id,
      generation: q.generation,
      priorGeneration: 0,
      affectedIds: q.affectedIds,
      questionText: q.text,
      consequence: q.consequence,
      recommendation: q.recommendation,
      existingOpen: false,
      eventId: "owner-question-asked",
      at: "2027-01-01T00:00:00Z",
    },
    questions.ask,
  );
  return { asked, pending: questions.pending(owner) };
}
