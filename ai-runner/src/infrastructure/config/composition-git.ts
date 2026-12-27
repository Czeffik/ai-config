import { systemGit } from "./system-git.js";
import { LocalTargetSync } from "../target-sync/git.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { recordEffect } from "../../domain/coordination/effects.js";
import type {
  EffectReservation,
  EffectSlot,
} from "../../domain/coordination/effects.js";
import {
  holdsCustody,
  same,
  sameOwner,
  worktreeCustodyKeys,
} from "../../domain/coordination/identity.js";
import type {
  Owner,
  Worktree,
  WorktreeCustodian,
} from "../../domain/coordination/identity.js";
import { registerClaim } from "../../domain/delivery/claim.js";
import { directChild } from "../../domain/delivery/links.js";
import type { CommitProof } from "../../domain/delivery/links.js";
import { GitSession } from "../git/repository.js";
import { LocalGit } from "../git/index.js";
import type {
  GitAuthority,
  GitIntent,
  IntegratedReceipt,
  IntegrationRenewal,
} from "../git/types.js";
import {
  currentRun,
  requireApproval,
  requireRun,
  requireSettledExecution,
} from "../sqlite/ledger.js";
import { deliveryBaseline } from "../sqlite/attempts.js";
import { worktreeRelease } from "../sqlite/worktree-release.js";
import type { Reader, Run } from "../sqlite/ledger.js";
import { requireCurrent } from "../sqlite/storage.js";
import type { Transaction } from "../sqlite/storage.js";
import { integrationCheckout, integrationRegistration } from "./store.js";
import { observeLinkedCommit } from "./repository.js";
import type { Context } from "./execution.js";
import {
  acknowledged,
  recorded,
  blocked,
  facts,
  write,
  privateDirectory,
} from "./execution.js";

function checkoutCustody(tx: Reader, common: string, worktree: Worktree) {
  const [path, ref] = worktreeCustodyKeys(worktree, common);
  return {
    path: tx.get<WorktreeCustodian>("worktree-custody", path),
    ref: tx.get<WorktreeCustodian>("worktree-custody", ref),
  };
}

function integratedGitReceipt(
  tx: Reader,
  owner: Owner,
  id: string,
): IntegratedReceipt | null {
  const receipt = tx.get<
    CommitProof & { observed: Parameters<typeof directChild>[1] }
  >("integration", [id]);
  const target = currentRun(tx, owner.runId)?.state.history.find(
    ({ ref }) => ref === owner.planRef,
  )?.profile.target;
  const integration =
    target && integrationCheckout(tx, owner, `refs/heads/${target.branch}`);
  if (!receipt || !integration) return null;
  const { link, observed } = receipt;
  if (
    link.id !== id ||
    link.runId !== owner.runId ||
    link.planRef !== owner.planRef ||
    tx.get("integrated-card", [owner.runId, owner.planRef, link.cardId]) !==
      id ||
    !directChild(receipt.intent, observed)
  )
    return null;

  const intentId = tx.get<string>("effect-key", [
    owner.repository,
    "ref-update",
    integration.ref,
    link.parent,
  ]);
  if (!intentId) return null;
  const intent = tx.get<GitIntent>("git-intent", [intentId]);
  const slot = tx.get<EffectSlot>("effect", [intentId]);
  if (
    intent?.kind !== "advance" ||
    intent.id !== intentId ||
    !same(intent.integration, integration) ||
    !same(intent.update, {
      ref: integration.ref,
      commit: link.commit,
      tree: link.candidate,
      parents: [link.parent],
      mainTip: null,
    }) ||
    !same(observed, {
      commit: intent.update.commit,
      tree: intent.update.tree,
      parents: intent.update.parents,
      clean: true,
    }) ||
    slot?.state !== "observed" ||
    slot.reservation.id !== intentId ||
    !sameOwner(slot.reservation.owner, owner) ||
    slot.reservation.target.kind !== "commit" ||
    !same(slot.reservation.target.update, intent.update)
  )
    return null;
  const worktree = intent.candidate.worktree;
  const proof = worktreeRelease(tx, worktree.id);
  if (
    proof?.kind !== "integrated" ||
    proof.id !== id ||
    proof.candidate !== link.candidate ||
    intent.candidate.tree !== link.candidate ||
    worktree.attemptId !== receipt.codeReview.workerAttemptId ||
    !sameOwner(worktree, owner) ||
    !same(proof.worktree, worktree) ||
    !same(tx.get("worktree", [worktree.id]), worktree) ||
    !holdsCustody(
      checkoutCustody(tx, join(owner.repository, ".git"), worktree),
      worktree,
      join(owner.repository, ".git"),
      "linked",
    )
  )
    return null;
  return { id, intentId, integration, update: intent.update, worktree };
}

function renewalKey(w: Worktree) {
  return [w.runId, w.planRef, w.id];
}

function recordIntegrationRenewal(
  tx: Transaction,
  run: Run,
  owner: Owner,
  common: string,
  intent: IntegrationRenewal,
  physical: ReturnType<typeof observeLinkedCommit>,
) {
  const { previous, next, observed } = intent;
  const active = run.state.history.at(-1);
  const target = active?.profile.target;
  const prior = run.state.history
    .slice(0, -1)
    .find(({ ref }) => ref === previous.planRef);
  requireCurrent(
    active?.approval &&
      active.review &&
      prior?.approval &&
      prior.review &&
      run.phase === "implementing" &&
      target &&
      target.branch === prior.profile.target.branch &&
      target.repository === owner.repository &&
      next.ref === `refs/heads/${target.branch}` &&
      same(
        previous,
        integrationCheckout(tx, { ...owner, planRef: prior.ref }, next.ref),
      ) &&
      same(next, { ...previous, planRef: owner.planRef, head: active.head }) &&
      observed.ref === next.ref &&
      observed.head === next.head &&
      deliveryBaseline(tx, run).kind !== "unresolved",
  );
  requireApproval(
    tx,
    run,
    run.state,
    { actor: run.state.owner, proofId: active.approval.proofId },
    active.review.receiptId,
    active.approval.proofId,
  );
  for (const { ref } of run.state.history)
    requireSettledExecution(tx, { ...owner, planRef: ref });
  requireCurrent(
    physical.clean &&
      physical.commit === observed.head &&
      physical.tree === observed.tree,
  );

  tx.put("worktree", [next.id], next);
  for (const key of worktreeCustodyKeys(next, common))
    tx.put("worktree-custody", key, {
      state: "linked",
      worktree: next,
      gitCommonDirectory: common,
    });
  tx.insert("task-checkout-renewal", renewalKey(previous), intent.id);
}

export function git(c: Context, owner: Owner) {
  const common = join(owner.repository, ".git");
  const worktreeRoot = privateDirectory(
    join(privateDirectory(`${c.store.home}-worktrees`), owner.runId),
  );
  const privateRoot = privateDirectory(
    join(c.store.home, `runtime-${owner.runId}`),
  );
  const active = (id: string) => c.ports.effects.effect(id);
  const authority: GitAuthority = {
    custody: (w) => c.store.read((tx) => checkoutCustody(tx, common, w)),
    use: (w) =>
      c.store.read((tx) => {
        const slot = tx.get<EffectSlot>("effect", [
          tx.get<string>("effect-key", [w.runId, "model", w.attemptId]) ?? "",
        ]);
        if (!slot) return "idle";
        if (slot.state === "reserved" || slot.state === "verified-absent")
          return "idle";
        if (tx.get("runtime-stop", [slot.reservation.id])) return "exited";
        return slot.state === "executing" ? "live" : "unknown";
      }),
    async record(intent) {
      const renewal =
        intent.kind === "renew-integration"
          ? { run: c.run(), physical: observeLinkedCommit(intent.previous) }
          : null;
      return write(c, (tx) => {
        const run = requireRun(tx, owner, renewal?.run.version);
        const previous = tx.get("git-intent", [intent.id]);
        if (previous) {
          requireCurrent(same(previous, intent));
          return;
        }
        const slot = tx.get<EffectSlot>("effect", [intent.id]);
        if (intent.kind === "create-integration") {
          requireCurrent(
            same(
              tx.get("task-checkout-intent", [owner.runId, owner.planRef]),
              intent,
            ),
          );
        } else if (intent.kind === "renew-integration") {
          requireCurrent(renewal);
          recordIntegrationRenewal(
            tx,
            run,
            owner,
            common,
            intent,
            renewal.physical,
          );
        } else if (intent.kind === "create") {
          requireCurrent(
            slot?.state === "executing" &&
              slot.reservation.target.kind === "create-worktree" &&
              same(intent.worktree, slot.reservation.target.worktree),
          );
        } else if (intent.kind === "advance") {
          requireCurrent(
            slot?.state === "executing" &&
              slot.reservation.target.kind === "commit" &&
              same(intent.update, slot.reservation.target.update) &&
              same(
                integrationCheckout(tx, owner, intent.update.ref),
                intent.integration,
              ),
          );
        } else if (intent.kind === "snapshot" || intent.kind === "remove") {
          requireCurrent(
            c.ports.effects.worktreeRelease(intent.worktree.id)?.id ===
              intent.receipt.id &&
              (intent.kind === "snapshot" ||
                (slot?.state === "executing" &&
                  slot.reservation.target.kind === "remove-worktree" &&
                  same(slot.reservation.target.worktree, intent.worktree))),
          );
        } else {
          requireCurrent(false);
        }
        tx.insert("git-intent", [intent.id], intent);
      });
    },
    resumeCleanup: async () => "conflict",
    intent: (id) => c.store.read((tx) => tx.get("git-intent", [id])),
    integration: (id) =>
      c.store.read((tx) => integratedGitReceipt(tx, owner, id)),
    cleanupSuccessor: (w) =>
      c.store.read((tx) => tx.get("task-checkout-renewal", renewalKey(w))),
    removalCompletion: (id) =>
      c.store.read((tx) => tx.get("git-removal-completion", [id])),
  };
  const options = {
    repository: owner.repository,
    gitCommonDirectory: common,
    executable: systemGit(),
    worktreeRoot,
    privateRoot,
    authority,
  };
  return {
    adapter: new LocalGit(options),
    target: new LocalTargetSync(options),
    session: () => new GitSession(options),
    common,
    worktreeRoot,
    active,
  };
}

export function worktree(
  owner: Owner,
  root: string,
  attemptId: string,
  head: string,
  generation: number,
  ref?: string,
): Worktree {
  const id = randomUUID();
  return {
    ...owner,
    id,
    attemptId,
    claimId: randomUUID(),
    generation,
    path: join(root, id),
    ref: ref ?? `refs/heads/codex/runner/${id}`,
    head,
    access: "write",
  };
}

export function effectCommand(c: Context, reservation: EffectReservation) {
  const now = Date.now();
  const authority = {
    owner: reservation.owner,
    reservationId: reservation.id,
    executor: c.epoch.runId,
    leaseId: randomUUID(),
    until: now + 30_000,
  };
  recorded(c.ports.effects.authorize(authority), "effect authority");
  return {
    reservation,
    expectedVersion: c.run().version,
    kind: "start" as const,
    authority,
    now,
    observation: null,
  };
}

export async function startEffect(c: Context, reservation: EffectReservation) {
  const result = await recordEffect(
    effectCommand(c, reservation),
    c.ports.effects.facts(reservation.id),
    c.ports.effects.port,
  );
  if (result.kind !== "started")
    blocked("reason" in result ? result.reason : "effect-start-unverified");
}

type EffectResult = Extract<
  NonNullable<Parameters<Context["ports"]["effects"]["observe"]>[0]>,
  { status: "observed" }
>["result"];

export async function settleEffect(
  c: Context,
  reservation: EffectReservation,
  result: EffectResult,
) {
  const observation = {
    id: randomUUID(),
    reservationId: reservation.id,
    owner: reservation.owner,
    target: reservation.target,
    status: "observed" as const,
    result,
  };
  recorded(c.ports.effects.observe(observation), "effect observation");
  const outcome = await recordEffect(
    {
      reservation,
      expectedVersion: c.run().version,
      kind: "recover",
      observation,
    },
    c.ports.effects.facts(reservation.id),
    c.ports.effects.port,
  );
  if (outcome.kind !== "reconciled" || outcome.state !== "observed")
    blocked("effect-observation-unverified");
}

export async function integration(
  c: Context,
  f: ReturnType<typeof facts>,
  repository: ReturnType<typeof git>,
) {
  const ref = `refs/heads/${f.active.profile.target.branch}`;
  const existing = c.store.read((tx) =>
    integrationRegistration(tx, f.owner.repository, ref),
  );
  if (existing.kind === "linked" && existing.worktree.runId === f.owner.runId) {
    const prior = existing.worktree;
    const observed = repository.adapter.observeTask(prior);
    if (observed.head !== f.head) blocked("task-checkout-stale");
    if (sameOwner(prior, f.owner)) return prior;
    const next = { ...prior, planRef: f.owner.planRef, head: f.head };
    await repository.adapter.renewIntegration(
      randomUUID(),
      prior,
      next,
      observed,
    );
    return next;
  }
  if (existing.kind !== "unused") blocked("task-checkout-unverified");
  const w = worktree(
    f.owner,
    repository.worktreeRoot,
    randomUUID(),
    f.head,
    1,
    ref,
  );
  repository.adapter.observeCreation(w, "integration");
  const intent: GitIntent = {
    id: randomUUID(),
    kind: "create-integration",
    worktree: w,
    role: "integration",
  };
  const keys = worktreeCustodyKeys(w, repository.common);
  recorded(
    write(c, (tx) => {
      requireRun(tx, f.owner, f.run.version);
      requireCurrent(
        integrationRegistration(tx, f.owner.repository, ref).kind === "unused",
      );
      tx.insert("task-checkout-intent", f.scope, intent);
      for (const key of keys)
        tx.insert("worktree-custody", key, {
          state: "pending",
          worktree: w,
          gitCommonDirectory: repository.common,
        });
    }),
    "task checkout intent",
  );
  await repository.adapter.create(intent.id, w, "integration");
  if (observeLinkedCommit(w).commit !== f.head)
    blocked("task-checkout-unverified");
  recorded(
    write(c, (tx) => {
      requireRun(tx, f.owner, f.run.version);
      tx.expect("git-intent", [intent.id], intent);
      requireCurrent(
        holdsCustody(
          checkoutCustody(tx, repository.common, w),
          w,
          repository.common,
          "pending",
        ),
      );
      tx.insert("worktree", [w.id], w);
      for (const key of keys)
        tx.put("worktree-custody", key, {
          state: "linked",
          worktree: w,
          gitCommonDirectory: repository.common,
        });
    }),
    "observed task checkout",
  );
  return w;
}

export async function worker(
  c: Context,
  f: ReturnType<typeof facts>,
  repository: ReturnType<typeof git>,
  attemptId: string,
  generation: number,
  cardId: string,
) {
  const w = worktree(
    f.owner,
    repository.worktreeRoot,
    attemptId,
    f.head,
    generation,
  );
  const observed = repository.adapter.observeCreation(w, "worker");
  const id = randomUUID();
  recorded(c.ports.effects.declareWorktree(w), "worker worktree proposal");
  recorded(
    c.ports.effects.reserveWorktree(
      {
        kind: "materialize",
        owner: f.owner,
        worktree: w,
        reservationId: id,
        expectedVersion: f.run.version,
        observed,
        proof: null,
      },
      repository.worktreeRoot,
      repository.common,
    ),
    "worker worktree reservation",
  );
  const effect = c.ports.effects.effect(id)!.reservation;
  await startEffect(c, effect);
  await repository.adapter.create(id, w, "worker");
  await settleEffect(c, effect, { kind: "worktree-created", worktree: w });
  const result = await registerClaim(
    {
      ...facts(c).command,
      cardId,
      generation,
      attemptId,
      claimId: w.claimId,
      path: w.path,
      observedGeneration: w.generation,
      observedPath: w.path,
      phase: "pending",
      uncertain: false,
    },
    c.ports.recovery.claim,
  );
  if (result.kind !== "registered") blocked("worker-claim-unverified");
  return w;
}

export function signature(f: ReturnType<typeof facts>, message: string) {
  return {
    name: f.active.profile.identity.gitName,
    email: f.active.profile.identity.gitEmail,
    timestamp: Math.floor(Date.now() / 1000),
    message,
  };
}

export async function cleanIntegrated(c: Context, signal: AbortSignal) {
  const f = facts(c);
  for (const { id: receiptId } of f.chain) {
    if (signal.aborted) return;
    const receipt = c.store.read((tx) =>
      integratedGitReceipt(tx, f.owner, receiptId),
    );
    if (!receipt) continue;
    const w = receipt.worktree;
    const proof = c.ports.effects.worktreeRelease(w.id);
    const role = c.ports.roles.result(f.owner, w.attemptId);
    if (!proof || !role || !acknowledged(c, "worktree", role)) continue;
    const repository = git(c, f.owner);
    const id = `cleanup:${receipt.id}`;
    const snapshotId = `${id}:snapshot`;
    const observed = await repository.adapter.snapshotWorker(
      snapshotId,
      w,
      receipt.id,
    );
    recorded(
      c.ports.effects.reserveWorktree(
        {
          kind: "cleanup",
          worktree: w,
          owner: f.owner,
          reservationId: id,
          expectedVersion: c.run().version,
          observed,
          proof,
        },
        repository.worktreeRoot,
        repository.common,
      ),
      "safe worktree removal",
    );
    const reservation = c.ports.effects.effect(id)!.reservation;
    await startEffect(c, reservation);
    await repository.adapter.cleanup(id, w, receipt.id, snapshotId);
    await settleEffect(c, reservation, {
      kind: "worktree-removed",
      worktree: w,
    });
  }
}
