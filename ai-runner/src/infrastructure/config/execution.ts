import { z } from "zod";

import { sameOwner } from "../../domain/coordination/identity.js";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import { selectWork } from "../../domain/delivery/action.js";
import {
  deliveryLink,
  validateDeliveryChain,
} from "../../domain/delivery/links.js";
import { budgetStatus } from "../../domain/delivery/limits.js";
import type { ExecutionAnswerIntent } from "../../domain/delivery/answers.js";
import { evaluatePlanAuthorization } from "../../domain/plans/lifecycle.js";
import {
  CliError,
  confirmation,
  required,
  type Request,
} from "../../interfaces/cli/cli.js";
import { schedule } from "../sqlite/attempts.js";
import { holds } from "../sqlite/effects.js";
import { runOwner, type Run } from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";
import { currentPlan } from "./planning.js";
import { hash, observeRepository } from "./repository.js";
import { assertApproval } from "./store.js";
import { observePlanBaseline } from "./baseline.js";

export const effectsFor = (store: Storage, run: Run) =>
  store.read((tx) =>
    tx
      .all<EffectSlot>("effect")
      .filter(({ reservation }) => sameOwner(reservation.owner, runOwner(run))),
  );

export function pendingEffects(store: Storage, run: Run) {
  return effectsFor(store, run).filter(
    (slot) =>
      slot.state === "reserved" ||
      slot.state === "executing" ||
      slot.state === "uncertain",
  );
}

export function executionInputs(
  store: Storage,
  run: Run,
  operator: string,
  ref: string,
  allowPendingCommit = false,
) {
  const active = currentPlan(run, ref);
  assertApproval(store, run, operator);
  if (
    evaluatePlanAuthorization({
      state: run.state,
      operator,
      repository: run.state.repository,
      head: active.head,
      planRef: ref,
      digest: hash,
    }).kind !== "eligible"
  )
    throw new CliError(
      "conflict",
      "The current profile, plan and owner authorization do not match this run.",
    );
  const owner = runOwner(run);
  const key = [owner.runId, owner.planRef];
  const { chain, executionHead, scopeSchedule, activeHolds, pendingCommit } =
    store.read((tx) => ({
      chain: tx.get<ExecutionAnswerIntent["links"]>("links", key) ?? [],
      executionHead: tx.get<string>("execution-head", key),
      scopeSchedule: schedule(tx, run),
      activeHolds: holds(tx, owner),
      pendingCommit: tx.all("commit-intent", key).length > 0,
    }));
  const expected = executionHead ?? run.state.head;
  const git = allowPendingCommit
    ? observeRepository(run.state.repository, active.profile.target.branch)
    : observePlanBaseline(
        store,
        run,
        active.profile.target.branch,
        active.profile.target.mainTip,
        expected,
      );
  const chainParsed = z.array(deliveryLink).safeParse(chain);
  const chainProof =
    chainParsed.success &&
    validateDeliveryChain(active, owner.runId, ref, chainParsed.data, {
      integration: (id) => store.read((tx) => tx.get("integration", [id])),
    });
  if (
    !chainProof ||
    chainProof.head !== expected ||
    git.mainTip !== active.profile.target.mainTip
  )
    throw new CliError(
      "git-state",
      "The observed task HEAD, main tip or integration chain differs from the approved execution baseline.",
    );
  return {
    active,
    owner,
    expected,
    git,
    chain,
    activeHolds,
    scopeSchedule,
    pendingCommit,
  };
}

export function prepareExecution(
  request: Request,
  store: Storage,
  run: Run,
  operator: string,
) {
  if (
    (request.flags.preview === true) === (request.flags.live === true) ||
    (request.flags.resume === true && request.flags.live !== true)
  )
    throw new CliError(
      "usage",
      "Choose --preview or --live. Use --resume only with --live and an exact --ref.",
      2,
    );
  if (request.flags.live === true) confirmation(request);
  const plan = run.state.history.at(-1);
  if (
    request.operation === "execute" &&
    request.flags.preview === true &&
    plan?.status !== "approved"
  ) {
    if (request.flags.ref !== undefined)
      currentPlan(run, required(request, "ref"));
    return {
      data: {
        kind: "preview",
        runId: run.state.runId,
        phase: run.phase,
        planRef: plan?.ref ?? null,
        planStatus: plan?.status ?? null,
        runtimeVersion: plan?.profile.runtimeVersion ?? "1",
        head: run.state.head,
        next: "Approve an independently reviewed plan",
        live: "pending-f8c",
      },
    };
  }
  const ref =
    request.operation === "assign" ||
    request.flags.live ||
    request.flags.ref !== undefined
      ? required(request, "ref")
      : currentPlan(run).ref;
  const facts = executionInputs(store, run, operator, ref);
  const { active, scopeSchedule, activeHolds } = facts;
  const budget = budgetStatus(run.spentUsd, active.profile.limits.budgetUsd);
  const uncertain =
    pendingEffects(store, run).length > 0 ||
    facts.pendingCommit ||
    activeHolds.checker !== null ||
    activeHolds.role !== "none" ||
    (activeHolds.ref !== null &&
      activeHolds.ref.state !== "observed" &&
      activeHolds.ref.state !== "verified-absent");
  if (uncertain)
    throw new CliError(
      "recovery-required",
      "Inspect and reconcile the existing attempt before preparing a replacement.",
    );
  if (
    run.sessionsStarted >= active.profile.limits.sessions ||
    budget !== "available"
  )
    throw new CliError(
      "conflict",
      "The approved session or budget limit is exhausted or spend is unknown.",
    );
  if (
    !scopeSchedule ||
    (scopeSchedule.phase !== "implementing" && scopeSchedule.phase !== "fixing")
  )
    throw new CliError(
      "conflict",
      "The recorded execution phase does not admit a new assignment.",
    );
  const selected = selectWork({
    ...scopeSchedule,
    workerEffects: [...scopeSchedule.workerEffects],
    corrections: [...scopeSchedule.corrections],
    cards: active.plan.cards.map((card) => ({
      id: card.id,
      dependsOn: [...card.dependsOn],
      definesContract: card.definesContract ?? false,
      editConflicts: [...(card.editConflicts ?? [])],
      active: scopeSchedule.workerEffects.some(
        (effect) => effect.cardId === card.id,
      ),
      blocked: scopeSchedule.blockedCards.includes(card.id),
      recorded: facts.chain.some((link) => link.cardId === card.id),
    })),
  });
  if (request.flags.live === true) throw pendingEffect();
  if (
    request.operation === "assign" &&
    (selected.kind !== "claim" ||
      (request.args[1] !== undefined && request.args[1] !== selected.cardId))
  )
    throw new CliError(
      "conflict",
      "The requested card is not the next eligible assignment.",
    );
  const card =
    selected.kind === "claim"
      ? active.plan.cards.find(({ id }) => id === selected.cardId)
      : undefined;
  return {
    data: {
      kind: "preview",
      runId: run.state.runId,
      planRef: ref,
      runtimeVersion: active.profile.runtimeVersion,
      policyVersion: active.profile.policyVersion,
      phase: run.phase,
      head: facts.expected,
      scope: card?.allowedFiles ?? [],
      cardId: card?.id ?? null,
      selection: selected,
      roles: active.profile.roles,
      limits: active.profile.limits,
      sessionsStarted: run.sessionsStarted,
      spentUsd: run.spentUsd,
      live: "pending-f8c",
    },
  };
}

export const pendingEffect = () =>
  new CliError(
    "pending-f8c",
    "This trusted effect is pending F8c. Inspect status or look up a recorded receipt.",
  );
