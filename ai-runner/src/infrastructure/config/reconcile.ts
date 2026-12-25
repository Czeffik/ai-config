import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import {
  validEffectReservation,
  type EffectIntent,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import type { decideOrdinaryCardCommit } from "../../domain/coordination/ordinary-delivery.js";
import {
  reconcileCommit,
  recoverInterruptedCommit,
} from "../../domain/delivery/recovery.js";
import {
  CliError,
  confirmation,
  required,
  type Request,
} from "../../interfaces/cli/cli.js";
import {
  bump,
  runEvent,
  runOwner,
  type Reader,
  type Run,
} from "../sqlite/ledger.js";
import { requireCurrent, type Storage } from "../sqlite/storage.js";
import { executionInputs, pendingEffects } from "./execution.js";
import { holds } from "../sqlite/effects.js";
import { currentPlan } from "./planning.js";
import { hash, observeLinkedCommit } from "./repository.js";
import {
  activeSupervisor,
  integrationCheckout,
  stoppedManual,
  supervisorInspection,
  withManualWriter,
} from "./store.js";

type Commit = Extract<
  ReturnType<typeof decideOrdinaryCardCommit>,
  { kind: "eligible" }
>;
const fingerprint = (fact: unknown) => `sha256:${hash(JSON.stringify(fact))}`;
const paused = (message: string) => new CliError("recovery-required", message);

function verifyObservation(request: Request, observed: string) {
  confirmation(request);
  if (required(request, "observation") !== observed)
    throw paused(
      "The observation does not match the current state. Inspect the effect again.",
    );
}

function unsettledWriterEffects(tx: Reader, run: Run) {
  const owner = runOwner(run);
  const effects = tx
    .all<EffectSlot>("effect")
    .filter(
      ({ reservation, state }) =>
        reservation.owner.runId === owner.runId &&
        reservation.owner.repository === owner.repository &&
        (["reserved", "executing", "uncertain"].includes(state) ||
          (state === "observed" &&
            reservation.target.kind === "sync" &&
            !tx.get("sync-head-by-effect", [reservation.id]))),
    );
  const commits = tx.all<Commit>("commit-intent", [owner.runId]);
  return [
    ...new Set(
      [...effects, ...commits].map(({ reservation }) => reservation.id),
    ),
  ];
}

function writerObservation(witness: ReturnType<typeof supervisorInspection>) {
  if (!witness.supervisor && !witness.manual) return "stopped-no-owner";
  return stoppedManual(witness) ? "stopped" : "active-or-unknown";
}

function reconcileSupervisor(request: Request, store: Storage, run: Run) {
  const owner = runOwner(run);
  const witness = supervisorInspection(store, owner.runId);
  const planRef = run.state.history.at(-1)?.ref ?? null;
  const outstanding = store.read((tx) => unsettledWriterEffects(tx, run));
  const status = writerObservation(witness);
  const observation =
    status === "stopped" && outstanding.length === 0
      ? fingerprint({ owner, planRef, version: run.version, witness })
      : null;
  if (request.flags.inspect)
    return {
      data: {
        kind: "inspection",
        runId: owner.runId,
        planRef,
        effect: "supervisor",
        status,
        observation,
        outstanding,
      },
    };
  if (!observation)
    throw paused(
      "Only a verified stopped local CLI writer with no pending effects can be cleared here.",
    );
  verifyObservation(request, observation);
  const recorded = store.write((tx) => {
    tx.expect("run", [owner.runId], run);
    tx.expect("supervisor", [owner.runId], witness.supervisor);
    tx.expect("cli-supervisor", [owner.runId], witness.manual);
    requireCurrent(
      stoppedManual(witness) && unsettledWriterEffects(tx, run).length === 0,
    );
    tx.delete("cli-supervisor", [owner.runId]);
    tx.delete("supervisor", [owner.runId]);
    runEvent(tx, owner, randomUUID(), "local-supervisor-reconciled", {
      observation,
    });
    bump(tx, run);
  });
  if (recorded !== "recorded")
    throw paused(
      "Supervisor ownership changed. Inspect again before making a decision.",
    );
  return {
    data: {
      kind: "reconciled",
      runId: owner.runId,
      planRef,
      effect: "supervisor",
    },
  };
}

function commitFacts(tx: Reader, run: Run, effectId: string) {
  const owner = runOwner(run);
  const common = join(owner.repository, ".git");
  const effect = tx.get<EffectSlot>("effect", [effectId]);
  const pending = tx
    .all<Commit>("commit-intent", [owner.runId, owner.planRef])
    .find(({ reservation }) => reservation.id === effectId);
  const observation = tx.get<NonNullable<EffectIntent["observation"]>>(
    "effect-current-observation",
    [effectId],
  );
  const started = tx.get<number>("effect-start", [effectId]);
  if (
    !pending ||
    !effect ||
    effect.reservation.target.kind !== "commit" ||
    !validEffectReservation(effect.reservation) ||
    started === null ||
    started <= effect.reservation.expectedVersion ||
    started > run.version ||
    effect.state !== "observed" ||
    !same(effect.reservation, pending.reservation) ||
    !sameOwner(effect.reservation.owner, owner) ||
    pending.guard.gitCommonDirectory !== common ||
    !observation ||
    observation.status !== "observed" ||
    observation.result.kind !== "ref-updated" ||
    !observation.result.clean ||
    observation.reservationId !== effectId ||
    !sameOwner(observation.owner, owner) ||
    !same(observation.target, pending.reservation.target) ||
    !same(observation.result.update, pending.update) ||
    !same(tx.get("effect-observation", [observation.id]), observation)
  )
    throw paused(
      "Commit recovery requires a durable, independently observed ref update tied to its exact pre-commit intent.",
    );
  const integration = integrationCheckout(tx, owner, pending.update.ref);
  if (!integration)
    throw paused(
      "The exact integration checkout has no recorded path and ref owner.",
    );
  return { pending, integration, observation, started };
}

async function recoverObservedCommit(
  request: Request,
  store: Storage,
  run: Run,
  ref: string,
  effectId: string,
  operator: string,
) {
  const input = executionInputs(store, run, operator, ref, true);
  const facts = store.read((tx) => commitFacts(tx, run, effectId));
  const witness = supervisorInspection(store, run.state.runId);
  const writerStatus = writerObservation(witness);
  function otherEffects(tx: Reader) {
    const outstanding = unsettledWriterEffects(tx, run).filter(
      (id) => id !== effectId,
    );
    const active = holds(tx, input.owner);
    return {
      outstanding,
      blocked:
        outstanding.length !== 0 ||
        active.role !== "none" ||
        active.checker !== null ||
        (active.ref !== null && active.ref.id !== effectId),
    };
  }
  const { outstanding, blocked } = store.read(otherEffects);
  const observe = (admitted: typeof input) => {
    const observed = observeLinkedCommit(facts.integration);
    const { intent } = facts.pending.delivery;
    if (
      reconcileCommit({
        intent: {
          runId: intent.runId,
          planRef: intent.planRef,
          expectedParent: intent.parent,
          expectedTree: intent.tree,
          expectedCommit: intent.commit,
        },
        observed,
      }).kind !== "record" ||
      admitted.expected !== intent.parent ||
      admitted.git.taskHead !== observed.commit
    )
      throw paused(
        "The live Git object, parent, index or files differ from the interrupted commit intent.",
      );
    return observed;
  };
  const observed = observe(input);
  const observation =
    blocked || writerStatus === "active-or-unknown"
      ? null
      : fingerprint({
          owner: input.owner,
          version: run.version,
          effectId,
          facts,
          observed,
          witness,
        });
  if (request.flags.inspect)
    return {
      data: {
        kind: "inspection",
        runId: run.state.runId,
        planRef: ref,
        effect: effectId,
        status: "observed",
        observed,
        writerStatus,
        outstanding,
        observation,
      },
    };
  if (!observation)
    throw paused(
      "Commit recovery requires an unowned or verified stopped local writer and no unrelated outstanding effects.",
    );
  verifyObservation(request, observation);
  const authority = input.active.approval!;
  // Reuse the already recorded operator proof only after matching this caller at admission.
  return withManualWriter(
    store,
    run,
    async (ports) => {
      const fresh = observe(executionInputs(store, run, operator, ref, true));
      if (!same(fresh, observed))
        throw paused(
          "The recorded effect changed. Inspect again before recovery.",
        );
      const result = await recoverInterruptedCommit(
        {
          state: run.state,
          digest: hash,
          planRef: ref,
          operator,
          authority: { actor: operator, proofId: authority.proofId },
          expectedVersion: run.version,
          links: input.chain,
          intent: facts.pending.delivery.intent,
          observed: fresh,
          eventId: randomUUID(),
        },
        ports.recovery.commit,
      );
      if (result.kind !== "recorded")
        throw paused(
          "The exact stored checker, independent review and commit intent no longer admit recovery.",
        );
      return { data: result };
    },
    {
      witness,
      guard(tx) {
        requireCurrent(
          !otherEffects(tx).blocked &&
            same(commitFacts(tx, run, effectId), facts),
        );
      },
    },
  );
}

export async function reconcile(
  request: Request,
  store: Storage,
  run: Run,
  operator: string,
) {
  if (
    request.flags.inspect &&
    (request.flags.authorize || request.flags.observation)
  )
    throw new CliError(
      "usage",
      "Inspect first, then authorize the exact observation in a separate invocation.",
      2,
    );
  if (
    request.flags.effect === "supervisor" &&
    request.flags.ref === undefined &&
    run.state.revision === 0 &&
    run.state.history.length === 0
  )
    return reconcileSupervisor(request, store, run);
  const { ref } = currentPlan(run, required(request, "ref"));
  if (request.flags.inspect && request.flags.effect === undefined)
    return {
      data: {
        kind: "inspection",
        runId: run.state.runId,
        planRef: ref,
        activeSupervisor: activeSupervisor(store, run.state.runId),
        effects: pendingEffects(store, run).map(({ reservation, state }) => ({
          id: reservation.id,
          kind: reservation.target.kind,
          state,
        })),
      },
    };
  const effect = required(request, "effect");
  if (effect === "supervisor") return reconcileSupervisor(request, store, run);
  return await recoverObservedCommit(
    request,
    store,
    run,
    ref,
    effect,
    operator,
  );
}
