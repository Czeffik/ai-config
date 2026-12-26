import {
  same,
  sameOwner,
  type Owner,
  type Worktree,
} from "../../domain/coordination/identity.js";
import {
  readWorker,
  type WorkerReservation,
} from "../../domain/delivery/worker.js";
import { schedule, step, type RoleApproval } from "../sqlite/attempts.js";
import {
  currentRun,
  runOwner,
  type Reader,
  type Run,
} from "../sqlite/ledger.js";

type ReservationEvent = Owner & {
  kind: string;
  evidence?: { attemptId?: unknown } | null;
};

type ReservedRole = {
  cardId: string;
  attemptId: string;
  generation: number;
  role: WorkerReservation["step"];
};

type WorkerHold = Omit<ReservedRole, "role"> &
  (
    | { reason: "role-reservation-needs-inspection"; claimId?: never }
    | {
        reason:
          | "worker-reservation-needs-inspection"
          | "worker-registration-needs-inspection";
        claimId: string;
      }
  );

function reservedRole(
  tx: Reader,
  owner: Owner,
  event: ReservationEvent,
  head: string,
  reservedCards: ReadonlySet<string>,
): ReservedRole | null {
  const attemptId = event.evidence?.attemptId;
  if (
    event.kind !== "role-reserved" ||
    !sameOwner(event, owner) ||
    typeof attemptId !== "string"
  )
    return null;

  const approval = tx.get<RoleApproval>("role-approval", [attemptId]);
  if (approval?.kind !== "delivery" && approval?.kind !== "correction")
    return null;

  const { intent } = approval;
  const { cardId, state, step: reservedStep } = intent;
  const role = approval.kind === "delivery" ? "implementer" : "correction";
  const key = [owner.runId, owner.planRef, role, "card", cardId] as const;
  const attempt = tx.get<{ owner: Owner; type: string }>("attempt", [
    attemptId,
  ]);

  if (
    !reservedCards.has(cardId) ||
    intent.attemptId !== attemptId ||
    intent.observedHead !== head ||
    state.runId !== owner.runId ||
    state.repository !== owner.repository ||
    state.history.at(-1)?.ref !== owner.planRef ||
    attempt?.type !== "role" ||
    !sameOwner(attempt.owner, owner) ||
    !same(tx.get("role-step", [attemptId]), key) ||
    !same(step(tx, [...key]), { ...reservedStep, status: "reserved" }) ||
    tx.get("effect-key", [owner.runId, "model", attemptId]) ||
    tx.get("role-result", [owner.runId, attemptId])
  )
    return null;

  return { cardId, attemptId, generation: reservedStep.generation, role };
}

function matchesWorkerClaim(
  tx: Reader,
  owner: Owner,
  worker: WorkerReservation,
  proposal: Worktree | null,
) {
  const { runId, planRef, attemptId, claimId, cardId, generation, head, path } =
    worker;
  if (
    !proposal ||
    !sameOwner(proposal, owner) ||
    proposal.attemptId !== attemptId ||
    proposal.claimId !== claimId ||
    proposal.generation !== generation ||
    proposal.head !== head ||
    proposal.path !== path ||
    proposal.access !== "write" ||
    tx.get("worktree-release", [proposal.id])
  )
    return false;

  const claim = tx.get("claim", [claimId]);
  if (worker.status === "pending") return claim === null;
  return (
    same(claim, {
      id: claimId,
      runId,
      planRef,
      cardId,
      attemptId,
      generation,
      head,
    }) && same(tx.get("worktree", [proposal.id]), proposal)
  );
}

function workerHold(
  tx: Reader,
  owner: Owner,
  head: string,
  reservation: ReservedRole,
): WorkerHold | null {
  const { cardId, attemptId, generation, role } = reservation;
  const record = tx.get<WorkerReservation>("worker-reservation", [attemptId]);
  const proposal = tx.get<Worktree>("worktree-proposal", [attemptId]);
  const identity = { cardId, attemptId, generation };

  if (!record) {
    // The role transaction precedes both worktree records. At this boundary
    // the ledger has no claim identity or worktree path to report.
    return proposal || tx.get("model-assignment", [attemptId])
      ? null
      : { ...identity, reason: "role-reservation-needs-inspection" };
  }

  const worker = readWorker(
    { workerReservation: () => record },
    {
      runId: owner.runId,
      planRef: owner.planRef,
      cardId,
      attemptId,
      head,
      status: record.status,
    },
  );
  if (
    !worker ||
    worker.step !== role ||
    worker.generation !== generation ||
    !matchesWorkerClaim(tx, owner, worker, proposal)
  )
    return null;

  return {
    ...identity,
    reason:
      worker.status === "pending"
        ? "worker-reservation-needs-inspection"
        : "worker-registration-needs-inspection",
    claimId: worker.claimId,
  };
}

export function prelaunchWorkerHolds(tx: Reader, run: Run) {
  const owner = runOwner(run);
  const current = currentRun(tx, owner.runId);
  const plan = run.state.history.at(-1);
  if (
    !current ||
    current.version !== run.version ||
    plan?.status !== "approved"
  )
    return [];

  const active = schedule(tx, run);
  if (!active || (active.phase !== "implementing" && active.phase !== "fixing"))
    return [];

  const reservedCards = new Set(
    active.workerEffects
      .filter(
        ({ status, cardId }) =>
          status === "reserved" &&
          !active.blockedCards.includes(cardId) &&
          plan.plan.cards.some(({ id }) => id === cardId),
      )
      .map(({ cardId }) => cardId),
  );
  if (!reservedCards.size) return [];

  const head =
    tx.get<string>("execution-head", [owner.runId, owner.planRef]) ??
    run.state.head;
  return tx.all<ReservationEvent>("event", [owner.runId]).flatMap((event) => {
    const reservation = reservedRole(tx, owner, event, head, reservedCards);
    const hold = reservation && workerHold(tx, owner, head, reservation);
    return hold ? [hold] : [];
  });
}

function quotedIdentifier(value: string) {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function workerHoldText(hold: WorkerHold) {
  const { reason, cardId, attemptId, claimId, generation } = hold;
  const claim =
    claimId === undefined ? "" : `, claim ${quotedIdentifier(claimId)}`;
  return `Worker recovery (${reason}) for card ${quotedIdentifier(cardId)}, attempt ${quotedIdentifier(attemptId)}${claim}, generation ${generation}.`;
}
