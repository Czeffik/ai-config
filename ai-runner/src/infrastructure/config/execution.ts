import type { BoundaryTelemetry } from "../observability/local.js";
import { holds } from "../sqlite/effects.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  assertApproval,
  integrationCheckout,
  newAuthority,
  withManualWriter,
} from "./store.js";
import { setTimeout as delay } from "node:timers/promises";
import { mkdirSync, lstatSync, realpathSync } from "node:fs";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import type { Worktree } from "../../domain/coordination/identity.js";
import { selectWork } from "../../domain/delivery/action.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { Candidate } from "../git/index.js";
import { digest, runOwner, writeRun } from "../sqlite/ledger.js";
import type { ApprovedProfile } from "../../domain/contracts.js";
import { CliError, confirmation, required } from "../../interfaces/cli/cli.js";
import type { Request } from "../../interfaces/cli/cli.js";
import type { CodexLivePorts, CodexObservation } from "../codex/adapter.js";
import type { CheckHarness } from "../checks/index.js";
import { sqliteRunner } from "../sqlite/index.js";
import type { Run } from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";
import { observeLinkedCommit, hash, observeRepository } from "./repository.js";
import type { SyncHeadReceipt } from "../../domain/conflicts/sync.js";
import {
  deliveryLink,
  validateDeliveryChain,
} from "../../domain/delivery/links.js";
import { budgetStatus } from "../../domain/delivery/limits.js";
import type { ExecutionAnswerIntent } from "../../domain/delivery/answers.js";
import { evaluatePlanAuthorization } from "../../domain/plans/lifecycle.js";
import { deliveryBaseline, schedule } from "../sqlite/attempts.js";
import { currentPlan } from "./planning.js";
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
  allowSync = false,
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
  const {
    chain,
    executionHead,
    scopeSchedule,
    activeHolds,
    pendingCommit,
    baseline,
  } = store.read((tx) => ({
    chain: tx.get<ExecutionAnswerIntent["links"]>("links", key) ?? [],
    executionHead: tx.get<string>("execution-head", key),
    scopeSchedule: schedule(tx, run),
    activeHolds: holds(tx, owner),
    pendingCommit: tx.all("commit-intent", key).length > 0,
    baseline: deliveryBaseline(tx, run),
  }));
  const expected = executionHead ?? run.state.head;
  const sync =
    active.profile.sync.policy === "merge-pinned-main" &&
    (allowSync || (allowPendingCommit && pendingCommit));
  const synced = sync
    ? store.read((tx) => tx.get<SyncHeadReceipt>("sync-head-current", key))
    : null;
  const syncCheckout: Worktree | null = synced
    ? store.read((tx) => integrationCheckout(tx, owner, synced.taskRef))
    : null;
  const git =
    allowPendingCommit || synced
      ? observeRepository(run.state.repository, active.profile.target.branch)
      : observePlanBaseline(
          store,
          run,
          active.profile.target.branch,
          sync ? undefined : active.profile.target.mainTip,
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
    git.mainTip === null ||
    (synced
      ? !sameOwner(synced.owner, owner) ||
        !syncCheckout ||
        chainProof.head !== synced.parents[0] ||
        expected !== synced.head ||
        git.taskHead !== synced.head ||
        git.mainTip !== synced.parents[1] ||
        !same(
          store.read((tx) => tx.get("sync-head", [synced.id])),
          synced,
        ) ||
        !same(
          store.read((tx) =>
            tx.get("sync-head-by-effect", [synced.reservationId]),
          ),
          synced,
        ) ||
        !same(observeLinkedCommit(syncCheckout), {
          commit: synced.head,
          tree: synced.candidate,
          parents: synced.parents,
          clean: true,
        })
      : chainProof.head !== expected) ||
    (!sync && git.mainTip !== active.profile.target.mainTip)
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
    baseline,
    synced,
  };
}

export async function approveExecutionBaseline(
  request: Request,
  store: Storage,
  run: Run,
  operator: string,
) {
  confirmation(request);
  const ref = required(request, "ref");
  const completedCards =
    typeof request.flags.completed === "string"
      ? request.flags.completed.split(",")
      : [];
  const { owner, expected, baseline } = executionInputs(
    store,
    run,
    operator,
    ref,
  );
  if (baseline.kind !== "unresolved")
    throw new CliError(
      "conflict",
      "This plan has no unresolved execution baseline.",
    );
  const fail = () =>
    new CliError(
      "untrusted-evidence",
      "The retained execution and completed cards do not match this approved replacement plan.",
    );
  return withManualWriter(store, run, async (ports) => {
    const current = executionInputs(store, run, operator, ref);
    const prior = ports.baselineFacts(owner);
    if (
      !prior ||
      prior.head !== expected ||
      current.expected !== expected ||
      current.baseline.kind !== "unresolved"
    )
      throw fail();
    const input = {
      owner,
      expectedVersion: run.version,
      authority: newAuthority(operator),
      approvalId: randomUUID(),
      completedCards,
      prior,
    };
    if (
      ports.recordBaselineDecision(input) !== "recorded" ||
      ports.approveBaseline(input) !== "recorded"
    )
      throw fail();
    return {
      kind: "baseline-approved",
      approvalId: input.approvalId,
      planRef: ref,
      predecessor: prior.predecessor,
      head: prior.head,
      completedCards,
      sessionsStarted: prior.sessionsStarted,
      spentUsd: prior.spentUsd,
    };
  });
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
        live: "requires-explicit-authorization",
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
      live: "requires-explicit-authorization",
    },
  };
}

export type Runtime = Readonly<{
  version: "1";
  dockerExecutable: string;
  dockerSocket: string;
  harness: CheckHarness;
  verify: (profile: ApprovedProfile) => Promise<boolean>;
  verifyBoundary: CodexLivePorts["verifyBoundary"];
  readScopedCredential: CodexLivePorts["readScopedCredential"];
  observeArtifactExit: CodexLivePorts["observeArtifactExit"];
  pricing?: (
    observation: CodexObservation,
    signal: AbortSignal,
  ) => Promise<Readonly<{
    source: string;
    chargeUsd: string;
  }> | null>;
}>;

export type Context = Readonly<{
  store: Storage;
  run: () => Run;
  ports: ReturnType<ReturnType<typeof sqliteRunner>["run"]>;
  epoch: Readonly<{ runId: string; token: string }>;
  operator: string;
  runtime: Runtime;
  signal: AbortSignal;
  telemetry: BoundaryTelemetry;
  ref: string;
}>;

export const advanced = { kind: "advanced" } as const;

export function recorded(result: string, operation: string) {
  if (result !== "recorded")
    throw new CliError(
      "conflict",
      `Could not record ${operation} under the active supervisor.`,
    );
}

export function blocked(reason: string): never {
  throw new CliError("recovery-required", `Held for inspection (${reason}).`);
}

export function facts(c: Context) {
  const run = c.run();
  const items = executionInputs(c.store, run, c.operator, c.ref, false, true);
  const scope = [items.owner.runId, items.owner.planRef];
  const authority = {
    actor: c.operator,
    proofId: items.active.approval!.proofId,
  };
  return {
    ...items,
    run,
    scope,
    head: items.expected,
    authority,
    command: {
      state: run.state,
      digest,
      planRef: c.ref,
      operator: c.operator,
      authority,
      expectedVersion: run.version,
      observedHead: items.expected,
      links: items.chain,
    },
  };
}

export function acknowledged(
  c: Context,
  group: "candidate" | "review" | "worktree",
  completion: RoleCompletionIntent,
) {
  const { event } = completion;
  return (
    event.runId === c.epoch.runId &&
    event.planRef === c.ref &&
    same(c.ports.outbox.state(group, event.runId, event.id), {
      attemptId: event.attemptId,
      transitionId: event.transitionId,
      evidenceIds: event.evidenceIds,
    })
  );
}

export async function subscribed(
  c: Context,
  group: "candidate" | "review",
  completion: RoleCompletionIntent,
  signal: AbortSignal,
) {
  const limit = performance.now() + 10_000;
  do {
    if (acknowledged(c, group, completion)) return true;
    if (c.run().state.history.at(-1)?.profile.consumers[group] === 0)
      return false;
    await delay(25, undefined, { signal }).catch(() => undefined);
  } while (!signal.aborted && performance.now() < limit);
  return false;
}

export function candidatePending(c: Context, f: ReturnType<typeof facts>) {
  const records = c.store.read((tx) =>
    tx.all<Candidate>("delivery-candidate", f.scope),
  );
  return records
    .flatMap((candidate) => {
      const { worktree } = candidate;
      const result = c.ports.roles.result(f.owner, worktree.attemptId);
      const scope = result?.evidence.observation.assignment.scope;
      return worktree.head === f.head &&
        result?.state === "candidate-pending" &&
        result.evidence.observation.exit === "stopped" &&
        scope?.kind === "card" &&
        !f.chain.some(({ cardId }) => cardId === scope.cardId)
        ? [{ candidate, version: result.transition.expectedStateVersion }]
        : [];
    })
    .sort((a, b) => b.version - a.version)[0]?.candidate;
}

export function write(c: Context, action: Parameters<typeof writeRun>[3]) {
  return writeRun(c.store, c.epoch, c.epoch.runId, action);
}

export function privateDirectory(path: string) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o700 ||
    realpathSync(path) !== path
  )
    throw new CliError(
      "store",
      "Private execution directory has unsafe custody.",
    );
  return path;
}
