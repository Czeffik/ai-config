import { recordReadyTime } from "./composition-report-time.js";
import {
  ordinaryCheckKey,
  reserveOrdinaryCheck,
  recordOrdinaryCheck,
} from "../../domain/coordination/ordinary-checks.js";
import type {
  OrdinaryCheckExecution,
  OrdinaryCheckSubject,
  OrdinaryTargetObservation,
} from "../../domain/coordination/ordinary-checks.js";
import {
  decideOrdinaryCardCommit,
  recordOrdinaryVerification,
  finishOrdinaryStage,
} from "../../domain/coordination/ordinary-delivery.js";
import { recoverInterruptedCommit } from "../../domain/delivery/recovery.js";
import type { ReviewEvidence } from "../../domain/operations.js";
import { OfflineChecker, checkerProfileDigest } from "../checks/index.js";
import {
  newAuthority,
  integrationCheckout,
  recordAcceptanceTime,
} from "./store.js";
import { randomUUID } from "node:crypto";
import { sameTargetBranches } from "../../domain/conflicts/target.js";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import type { Owner } from "../../domain/coordination/identity.js";
import { filesAt } from "../git/objects.js";
import { digest, requireRun } from "../sqlite/ledger.js";
import { CliError, required } from "../../interfaces/cli/cli.js";
import type { Request } from "../../interfaces/cli/cli.js";
import type { Context } from "./execution.js";
import {
  advanced,
  recorded,
  blocked,
  facts,
  subscribed,
  candidatePending,
  write,
} from "./execution.js";
import {
  git,
  startEffect,
  settleEffect,
  integration,
  signature,
} from "./composition-git.js";
import {
  readAssignment,
  checked,
  correctionProof,
} from "./composition-roles.js";
import {
  ensureTarget,
  incorporateSync,
  verifySync,
  finishSync,
} from "./composition-sync.js";

function observeCheckSubject(
  c: Context,
  f: ReturnType<typeof facts>,
  repository: ReturnType<typeof git>,
  target: OrdinaryTargetObservation | null,
): OrdinaryCheckSubject {
  const candidate = candidatePending(c, f);
  const knownRun = c.ports.ordinary.port.ordinaryRun(f.owner);
  const known = knownRun?.subject;
  if (candidate) {
    const observation = repository.adapter.observeCandidate(candidate);
    const a = readAssignment(c, candidate.worktree.attemptId);
    if (!a || a.scope.kind !== "card")
      blocked("candidate-assignment-unverified");
    if (
      known?.origin?.attemptId === a.attemptId &&
      known.tree === candidate.tree
    )
      return known;
    const origin = {
      cardId: a.scope.cardId,
      attemptId: a.attemptId,
      claimId: candidate.worktree.claimId,
      generation: candidate.worktree.generation,
      path: observation.canonicalPath,
      worker: a.actor,
    };
    const subject: OrdinaryCheckSubject = {
      owner: f.owner,
      sourceId: randomUUID(),
      generation: f.run.version,
      head: f.head,
      tree: candidate.tree,
      ref: a.worktree.ref.replace(/^refs\/heads\//, ""),
      clean: false,
      phase: "ordinary-card",
      origin,
    };
    saveSubject(c, f, subject);
    return subject;
  }
  const task = c.store.read((tx) =>
    integrationCheckout(
      tx,
      f.owner,
      `refs/heads/${f.active.profile.target.branch}`,
    ),
  );
  if (!task) blocked("task-checkout-unverified");
  const observed = repository.adapter.observeTask(task);
  if (observed.head !== f.head) blocked("task-head-unverified");
  if (
    known?.phase === "ordinary-stage" &&
    known.head === observed.head &&
    known.tree === observed.tree &&
    same(knownRun?.target?.branches, target?.branches) &&
    same(knownRun?.target?.pin, target?.pin)
  )
    return known;
  const subject: OrdinaryCheckSubject = {
    owner: f.owner,
    sourceId: randomUUID(),
    generation: f.run.version,
    head: f.head,
    tree: observed.tree,
    ref: f.active.profile.target.branch,
    clean: true,
    phase: "ordinary-stage",
    origin: null,
  };
  saveSubject(c, f, subject, target);
  return subject;
}

function saveSubject(
  c: Context,
  f: ReturnType<typeof facts>,
  subject: OrdinaryCheckSubject,
  target: OrdinaryTargetObservation | null = null,
) {
  const schedule = f.scopeSchedule ?? {
    workerEffects: [],
    blockedCards: [],
    corrections: [],
  };
  recorded(
    c.ports.ordinary.observeSubject(
      {
        subject,
        links: f.chain,
        target,
        workerEffects: schedule.workerEffects,
        blockedCards: schedule.blockedCards,
        corrections: schedule.corrections,
      },
      f.run.version,
      subject.origin
        ? {
            owner: f.owner,
            origin: subject.origin,
            sourceId: subject.sourceId,
            status: "stopped",
            tree: subject.tree,
            head: subject.head,
            ref: subject.ref,
            observedVersion: f.run.version,
          }
        : null,
    ),
    "independently observed check subject",
  );
}

export async function checkCandidate(
  c: Context,
  signal: AbortSignal,
  target: OrdinaryTargetObservation | null = null,
): Promise<{ kind: string; reason?: string }> {
  const f = facts(c);
  const repository = git(c, f.owner);
  const candidateEffect = candidatePending(c, f);
  if (
    !target &&
    !candidateEffect &&
    f.active.profile.sync.policy === "merge-pinned-main"
  )
    return ensureTarget(c, f, signal, (observed) =>
      checkCandidate(c, signal, observed),
    );
  if (candidateEffect) {
    const completion = c.ports.roles.result(
      f.owner,
      candidateEffect.worktree.attemptId,
    );
    if (!completion || !(await subscribed(c, "candidate", completion, signal)))
      return { kind: "wait", reason: "candidate-subscriber-pending" };
  }
  const subject = observeCheckSubject(
    c,
    candidateEffect ? facts(c) : f,
    repository,
    target,
  );
  const records = c.ports.ordinary.port.ordinaryCheckGate(
    ordinaryCheckKey(subject),
  );
  const recipe = f.active.profile.checks.find(
    (entry) =>
      (subject.origin
        ? entry.scope === "card" && entry.cardId === subject.origin.cardId
        : entry.scope === "stage") &&
      (!same(records?.subject, subject) ||
        !records?.current.some(
          (binding) => binding.recipeId === entry.recipeId,
        )),
  );
  if (!recipe) blocked("no-current-check-recipe");
  const requested = await reserveOrdinaryCheck(
    {
      owner: f.owner,
      subject,
      expectedVersion: c.run().version,
      recipeId: recipe.recipeId,
      attemptId: randomUUID(),
      eventId: randomUUID(),
      authority: f.authority,
      retry: null,
    },
    digest,
    c.ports.ordinary.port,
  );
  if (requested.kind !== "reserved") blocked(requested.reason);
  const candidate = [...filesAt(repository.session(), subject.tree)].map(
    ([path, file]) => ({ path, ...file }),
  );
  const currentStart = (owner: Owner, id: string) => {
    const start = c.ports.ordinary.port.ordinaryCheckerStart(id);
    const slot = c.ports.effects.effect(id);
    const current = c.ports.ordinary.port.ordinaryRun(owner);
    if (
      !start ||
      !slot ||
      slot.reservation.target.kind !== "ordinary-check" ||
      !sameOwner(slot.reservation.owner, owner) ||
      current?.liveRole !== "none" ||
      (subject.origin &&
        !c.store.read((tx) =>
          tx.get("worker-exit", [subject.origin!.attemptId]),
        ))
    )
      return null;
    const profile = current.state.history.at(-1)?.profile;
    if (!profile || current.state.history.at(-1)?.status !== "approved")
      return null;
    return {
      start: { ...start, attemptId: id, modelTermination: "verified" as const },
      reservation: { ...slot.reservation, target: slot.reservation.target },
      approval: { owner, profile, digest: checkerProfileDigest(profile) },
    };
  };
  const checker = new OfflineChecker({
    dockerExecutable: c.runtime.dockerExecutable,
    dockerSocket: c.runtime.dockerSocket,
    harnesses: [c.runtime.harness],
    authority: { readStart: currentStart },
  });
  await startEffect(c, requested.effect);
  const start = currentStart(f.owner, requested.attempt.id);
  if (!start) blocked("cannot-read-executing-check");
  const { attempt, ...effect } = start.start;
  const checkStarted = performance.now();
  const result = await c.telemetry.observe(
    "check",
    {
      runId: f.owner.runId,
      attemptId: attempt.id,
      category: subject.origin ? "card" : "stage",
    },
    () =>
      checker.run(
        {
          attempt,
          effect: { ...effect, attemptId: attempt.id },
          profile: start.approval.profile,
          candidate,
        },
        signal,
      ),
  );
  const durationMs = Math.floor(performance.now() - checkStarted);
  if (result.kind !== "observed" || result.cleanup === "uncertain") {
    recorded(
      write(c, (tx) => {
        requireRun(tx, f.owner);
        tx.insert("checker-diagnostics", [...f.scope, attempt.id], result);
      }),
      "checker outcome",
    );
    blocked(
      result.kind === "blocked" ? result.reason : "checker-cleanup-unverified",
    );
  }
  const execution: OrdinaryCheckExecution = {
    id: randomUUID(),
    attemptId: attempt.id,
    subject: attempt.subject,
    startedVersion: effect.startedVersion,
    effectGeneration: effect.generation,
    observedVersion: c.run().version,
    receipt: result.receipt,
  };
  const settled = await recordOrdinaryCheck(
    {
      owner: f.owner,
      expectedVersion: execution.observedVersion,
      attemptId: attempt.id,
      observationId: execution.id,
      eventId: randomUUID(),
    },
    c.ports.ordinary.checkWithObservation(execution, result, durationMs),
  );
  if (settled.kind !== "recorded")
    blocked(
      "reason" in settled ? settled.reason : "check-settlement-unverified",
    );
  return advanced;
}

function reviewed(c: Context, f: ReturnType<typeof facts>) {
  const { subject, ...evidence } = checked(c, f);
  const stored = c.ports.ordinary.port.codeReview(subject.reviewId ?? "");
  if (!stored) blocked("passing-review-unverified");
  const review = (stored as { review: ReviewEvidence }).review;
  return { subject, ...evidence, review };
}

export async function recordCandidate(c: Context) {
  const f = facts(c);
  if (c.store.read((tx) => tx.get("sync-candidate", f.scope)))
    return incorporateSync(c, f);
  const repository = git(c, f.owner);
  const { subject, checkBindings, ...evidence } = reviewed(c, f);
  const candidate = candidatePending(c, f);
  if (!candidate || !subject.cardId || candidate.tree !== subject.candidate)
    blocked("incorporation-candidate-unverified");
  const observation = repository.adapter.observeCandidate(candidate);
  const task = await integration(c, f, repository);
  const prepared = repository.adapter.prepare(
    task,
    candidate,
    signature(f, `Implement ${subject.cardId}`),
  );
  const id = randomUUID();
  const integrationId = randomUUID();
  const decision = decideOrdinaryCardCommit(
    {
      ...f.command,
      ...evidence,
      integrationId,
      phase: "reviewed",
      intent: {
        version: 1,
        runId: f.owner.runId,
        planRef: c.ref,
        cardId: subject.cardId,
        parent: subject.head,
        tree: candidate.tree,
        commit: prepared.update.commit,
        reviewReceiptId: evidence.review.id,
        checkReceipts: checkBindings,
      },
      correction: subject.correctionAttemptId
        ? correctionProof(c, subject.correctionAttemptId)
        : null,
      eventId: randomUUID(),
    },
    {
      reservationId: id,
      expectedVersion: f.run.version,
      taskRef: task.ref,
      taskHead: subject.head,
      resultTree: candidate.tree,
      allowedPaths: f.active.profile.cards.find(
        ({ id }) => id === subject.cardId,
      )!.allowedFiles,
      worktree: candidate.worktree,
      observation,
      gitCommonDirectory: repository.common,
      effectSlot: c.ports.effects.active([
        f.owner.repository,
        "ref-update",
        task.ref,
        subject.head,
      ]),
    },
    digest,
    c.ports.ordinary.port,
  );
  if (decision.kind !== "eligible") blocked(decision.reason);
  recorded(
    c.ports.ordinary.reserveCardCommit(decision),
    "reviewed direct-child commit",
  );
  await startEffect(c, decision.reservation);
  const observed = await c.telemetry.observe(
    "git",
    {
      runId: f.owner.runId,
      attemptId: id,
      category: "card",
    },
    () => repository.adapter.advance(id, task, candidate, prepared),
  );
  await settleEffect(c, decision.reservation, {
    kind: "ref-updated",
    update: prepared.update,
    clean: observed.clean,
  });
  const { observedHead: _previousHead, ...recovery } = f.command;
  const result = await recoverInterruptedCommit(
    {
      ...recovery,
      expectedVersion: c.run().version,
      intent: decision.delivery.intent,
      observed: {
        commit: observed.update.commit,
        tree: observed.update.tree,
        parents: observed.update.parents,
        clean: observed.clean,
      },
      eventId: randomUUID(),
    },
    c.ports.recovery.commit,
  );
  if (result.kind !== "recorded") blocked(result.reason);
  return advanced;
}

export async function verify(c: Context) {
  const f = facts(c);
  if (f.synced) return verifySync(c, f);
  const { subject, ...evidence } = reviewed(c, f);
  const repository = git(c, f.owner);
  const task = await integration(c, f, repository);
  const observed = repository.adapter.observeTask(task);
  const result = await recordOrdinaryVerification(
    {
      ...f.command,
      ...evidence,
      phase: "reviewed",
      observedTree: observed.tree,
      observedRef: observed.ref.replace(/^refs\/heads\//, ""),
      clean: true,
      candidate: subject.candidate,
      verificationId: randomUUID(),
      eventId: randomUUID(),
    },
    digest,
    c.ports.ordinary.port,
  );
  if (result.kind !== "verified") blocked("stage-verification-unverified");
  return advanced;
}

export async function finish(
  c: Context,
  action: "ready" | "accept",
  request: Request,
) {
  const f = facts(c);
  if (f.synced) return finishSync(c, f, action, request);
  const repository = git(c, f.owner);
  const task = await integration(c, f, repository);
  const observed = repository.adapter.observeTask(task);
  const position = c.ports.ordinary.port.verificationPosition(f.owner);
  const record =
    position?.currentId &&
    c.ports.ordinary.port.ordinaryVerification(position.currentId);
  if (
    !record ||
    record.verification.head !== observed.head ||
    record.verification.candidate !== observed.tree ||
    (record.proof.target &&
      !sameTargetBranches(
        record.proof.target,
        repository.target.branches(task),
      ))
  )
    blocked("handoff-evidence-stale");
  const { verification } = record;
  let proof = f.authority;
  let acceptance = null;
  if (action === "accept") {
    if (
      position?.readyId !== verification.id ||
      required(request, "receipt") !== verification.id
    )
      throw new CliError(
        "untrusted-evidence",
        "Supply the current ready verification receipt.",
      );
    proof = newAuthority(c.operator);
    acceptance = {
      version: 1 as const,
      kind: "acceptance" as const,
      id: randomUUID(),
      planRef: c.ref,
      operator: c.operator,
      head: observed.head,
      verificationReceiptId: verification.id,
    };
    recorded(c.ports.recordAuthority(proof), "local operator confirmation");
    recorded(
      c.ports.ordinary.recordAcceptance(acceptance, proof),
      "human attestation",
    );
    recorded(
      recordAcceptanceTime(
        c.store,
        c.epoch,
        f.owner,
        f.run.version,
        acceptance,
        proof,
      ),
      "authenticated acceptance time",
    );
  }
  const { observedHead: _head, links: _links, ...basis } = f.command;
  const result = await finishOrdinaryStage(
    {
      ...basis,
      authority: proof,
      phase: action === "ready" ? "verified" : "ready",
      observedHead: observed.head,
      observedTree: observed.tree,
      observedRef: observed.ref.replace(/^refs\/heads\//, ""),
      clean: true,
      action,
      verification,
      acceptance,
      eventId: randomUUID(),
    },
    digest,
    c.ports.ordinary.port,
  );
  if (result.kind !== (action === "ready" ? "ready" : "accepted"))
    blocked("handoff-verification-unavailable");
  if (result.kind === "ready") recordReadyTime(c, f.owner, verification.id);
  return { kind: result.kind, verification };
}
