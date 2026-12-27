import { baselineSelection } from "./baseline.js";
import { budgetStatus } from "../../domain/delivery/limits.js";
import {
  type DeliveryReservationPort,
  type DeliveryReservationIntent,
} from "../../domain/delivery/authorization.js";
import type { ReviewReservationIntent } from "../../domain/delivery/review-reservation.js";
import type { AuthorizedCorrectionIntent } from "../../domain/delivery/correction.js";
import type { Schedule } from "../../domain/delivery/schedule.js";
import type {
  PriorAttempt,
  StepSnapshot,
} from "../../domain/delivery/steps.js";
import type { DeepReadonly } from "../../domain/contracts.js";
import {
  same,
  sameOwner,
  type Owner,
} from "../../domain/coordination/identity.js";
import type { OrdinaryReviewReservation } from "../../domain/coordination/ordinary-delivery.js";
import type {
  ConflictApproval,
  SyncReviewApproval,
} from "../../domain/coordination/roles.js";
import {
  bump,
  currentRun,
  requireApproval,
  requireRun,
  runEvent,
  runOwner,
  verdict,
  writeRun,
  type Reader,
  type Run,
  type Supervisor,
} from "./ledger.js";
import { requireCurrent, type Storage, type Transaction } from "./storage.js";

export type RoleApproval =
  | Readonly<{ kind: "delivery"; intent: DeliveryReservationIntent }>
  | Readonly<{ kind: "correction"; intent: AuthorizedCorrectionIntent }>
  | (Readonly<{ kind: "ordinary-review" }> & OrdinaryReviewReservation)
  | ConflictApproval
  | SyncReviewApproval;

type Reservation =
  | DeliveryReservationIntent
  | ReviewReservationIntent
  | AuthorizedCorrectionIntent;
type StepKey = [
  string,
  string,
  StepSnapshot["role"],
  StepSnapshot["scope"],
  string | null,
];
const stepKey = (
  step: Readonly<
    Pick<StepSnapshot, "runId" | "planRef" | "role" | "scope" | "cardId">
  >,
): StepKey => [step.runId, step.planRef, step.role, step.scope, step.cardId];

export function schedule(tx: Reader, run: Run): DeepReadonly<Schedule> | null {
  const owner = runOwner(run);
  if (
    run.phase !== "implementing" &&
    run.phase !== "fixing" &&
    run.phase !== "checked" &&
    run.phase !== "reviewed"
  )
    return null;
  const saved = tx.get<DeepReadonly<Schedule>>("schedule", [
    owner.runId,
    owner.planRef,
  ]);
  return {
    ...(saved ?? {
      corrections: [],
      blockedCards: [],
      workerEffects: [],
      checkedCardId: null,
    }),
    phase: run.phase,
  };
}

export function step(tx: Reader, key: StepKey) {
  const [runId, planRef, role, scope, cardId] = key;
  return (
    tx.get<StepSnapshot>("step", key) ?? {
      runId,
      planRef,
      role,
      scope,
      cardId,
      generation: 1,
      status: "eligible" as const,
      previousAttemptId: null,
      retryAuthorized: false,
    }
  );
}

export function reserveAttempt(
  tx: Transaction,
  owner: Owner,
  attempt: string,
  type: string,
) {
  requireCurrent(attempt.trim());
  tx.insert("attempt", [attempt], { owner, type });
}

function validateRoleReservation(
  tx: Transaction,
  run: Run,
  owner: Owner,
  intent: Reservation,
) {
  const active = run.state.history.at(-1);
  requireCurrent(
    active &&
      run.phase === intent.phase &&
      run.sessionsStarted === intent.started &&
      run.spentUsd === intent.spentUsd &&
      run.sessionsStarted < active.profile.limits.sessions &&
      budgetStatus(run.spentUsd, active.profile.limits.budgetUsd) ===
        "available" &&
      same(schedule(tx, run), intent.schedule) &&
      same(tx.get("links", [owner.runId, owner.planRef]) ?? [], intent.links),
  );
  requireApproval(
    tx,
    run,
    intent.state,
    intent.authority,
    intent.planReviewId,
    intent.approvalProofId,
  );
  const key = stepKey(intent.step);
  requireCurrent(same(step(tx, key), intent.step));
  if (intent.priorAttempt)
    tx.expect(
      "prior-attempt",
      [intent.priorAttempt.attemptId],
      intent.priorAttempt,
    );
  return key;
}

export function reserveRole(
  tx: Transaction,
  run: Run,
  owner: Owner,
  intent: Reservation,
  approval: RoleApproval,
  eventId: string,
) {
  const key = validateRoleReservation(tx, run, owner, intent);
  reserveAttempt(tx, owner, intent.attemptId, "role");
  tx.insert("role-approval", [intent.attemptId], approval);
  tx.insert("role-step", [intent.attemptId], key);
  tx.put("step", key, { ...intent.step, status: "reserved" });
  if (approval.kind === "delivery" || approval.kind === "correction") {
    setWorkerEffect(tx, owner, approval.intent.cardId, "reserved");
  }
  runEvent(tx, owner, eventId, "role-reserved", {
    attemptId: intent.attemptId,
  });
  bump(tx, run, { sessionsStarted: run.sessionsStarted + 1 });
}

/** A cumulative session count is current-only when every reserved role has the exact current owner. */
export function deliveryBaseline(
  tx: Reader,
  run: Run,
): DeliveryReservationIntent["baseline"] {
  const owner = runOwner(run);
  const approved = baselineSelection(tx, owner);
  if (approved) return approved;
  if (run.state.revision === 1) return { kind: "none" };

  const roles = tx
    .all<{ owner?: Owner; type: string } | null>("attempt")
    .flatMap((attempt) =>
      attempt?.type === "role" && attempt.owner?.runId === owner.runId
        ? [attempt.owner]
        : [],
    );
  return roles.length === run.sessionsStarted &&
    roles.every((reserved) => sameOwner(reserved, owner))
    ? { kind: "none" }
    : { kind: "unresolved" };
}

export function attempts(store: Storage, supervisor: Supervisor) {
  const port: DeliveryReservationPort = {
    integration: (id) => store.read((tx) => tx.get("integration", [id])),
    schedule: (id, ref) =>
      store.read((tx) => {
        const run = currentRun(tx, id);
        return run && runOwner(run).planRef === ref ? schedule(tx, run) : null;
      }),
    activeEffects: (id) =>
      store.read((tx) => {
        const run = currentRun(tx, id);
        return run ? (schedule(tx, run)?.workerEffects ?? []) : null;
      }),
    step: (...key) => store.read((tx) => step(tx, key)),
    priorAttempt: (id) => store.read((tx) => tx.get("prior-attempt", [id])),
    async apply(intent) {
      return verdict(
        writeRun(store, supervisor, intent.state.runId, (tx) => {
          const active = intent.state.history.at(-1);
          requireCurrent(active);
          const owner = {
            runId: intent.state.runId,
            repository: intent.state.repository,
            planRef: active.ref,
          };
          const run = requireRun(tx, owner, intent.expectedVersion);
          const baseline = deliveryBaseline(tx, run);
          requireCurrent(
            baseline.kind !== "unresolved" && same(intent.baseline, baseline),
          );
          const observedHead =
            tx.get("execution-head", [owner.runId, owner.planRef]) ??
            active.head;
          requireCurrent(intent.observedHead === observedHead);
          reserveRole(
            tx,
            run,
            owner,
            intent,
            { kind: "delivery", intent },
            `role-reserved:${intent.attemptId}`,
          );
        }),
      );
    },
  };
  return port;
}

export function advanceRoleStep(
  tx: Transaction,
  attemptId: string,
  status: "running" | "completed" | "uncertain",
) {
  const key = tx.get<StepKey>("role-step", [attemptId]);
  if (!key) return;
  const current = step(tx, key);
  tx.put("step", key, { ...current, status });
  if (status === "completed") {
    const { runId, planRef, role, scope, cardId, generation } = current;
    tx.insert("prior-attempt", [attemptId], {
      runId,
      planRef,
      role,
      scope,
      cardId,
      generation,
      attemptId,
      status,
    });
  }
}

export function reopenStoppedStep(
  tx: Transaction,
  owner: Owner,
  attemptId: string,
  scope: StepSnapshot["scope"] = "card",
) {
  const key = tx.get<StepKey>("role-step", [attemptId]);
  requireCurrent(
    key?.[0] === owner.runId &&
      key[1] === owner.planRef &&
      key[3] === scope &&
      (scope === "card" || (key[2] === "reviewer" && key[4] === null)),
  );
  const current = step(tx, key);
  const original = tx.get<PriorAttempt>("prior-attempt", [attemptId]);
  requireCurrent(
    original?.attemptId === attemptId &&
      same(stepKey(original), key) &&
      current.generation === original.generation &&
      current.status === "completed" &&
      Number.isSafeInteger(current.generation + 1),
  );
  tx.put("step", key, {
    ...current,
    generation: current.generation + 1,
    status: "eligible",
    previousAttemptId: attemptId,
    retryAuthorized: true,
  });
}

export function setWorkerEffect(
  tx: Transaction,
  owner: Owner,
  cardId: string,
  status: Schedule["workerEffects"][number]["status"] | null,
) {
  const run = currentRun(tx, owner.runId);
  requireCurrent(run);
  const key = [owner.runId, owner.planRef];
  const previous =
    tx.get<DeepReadonly<Schedule>>("schedule", key) ?? schedule(tx, run);
  requireCurrent(previous);
  const retained = previous.workerEffects.filter(
    (entry) => entry.cardId !== cardId,
  );
  tx.put("schedule", key, {
    ...previous,
    workerEffects: status ? [...retained, { cardId, status }] : retained,
  });
}
