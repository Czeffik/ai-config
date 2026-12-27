import { worktreeRelease } from "./worktree-release.js";
import type { RoleApproval } from "./attempts.js";
import {
  decideEffect,
  effectKey,
  refEffectHold,
  validEffectReservation,
  type EffectIntent,
  type EffectPort,
  type EffectReservation,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import {
  same,
  sameOwner,
  validVersion,
  worktreeCustodyKeys,
  type Owner,
  type Worktree,
  type WorktreeCustodian,
} from "../../domain/coordination/identity.js";
import {
  ordinaryCheckKey,
  type OrdinaryCheckGate,
  type OrdinaryRun,
} from "../../domain/coordination/ordinary-checks.js";
import { decideWorktree } from "../../domain/coordination/worktrees.js";
import {
  stageCheckKey,
  type StageCheckGate,
} from "../../domain/conflicts/checks.js";
import { advanceRoleStep, setWorkerEffect } from "./attempts.js";
import {
  bump,
  currentRun,
  digest,
  requireRun,
  runEvent,
  runOwner,
  uniqueEvidence,
  writeRun,
  type Approval,
  type Reader,
  type Supervisor,
} from "./ledger.js";
import {
  recordUnstartedRoleRefusal,
  type VerifiedUnstartedView,
} from "./role-artifacts.js";
import { requireCurrent, type Storage, type Transaction } from "./storage.js";

type EffectFacts = EffectIntent["expected"];
type EffectObservation = NonNullable<EffectIntent["observation"]>;
type StartAuthority = NonNullable<EffectFacts["authority"]>;
type WorktreeCommand = Parameters<typeof decideWorktree>[0];
type WorktreeFacts = Parameters<typeof decideWorktree>[1];
type OrdinaryView = Omit<
  OrdinaryRun,
  "state" | "version" | "phase" | "refEffect" | "checkerEffect" | "liveRole"
>;

type Holds = Readonly<{
  checker: OrdinaryRun["checkerEffect"];
  ref: OrdinaryRun["refEffect"];
  role: OrdinaryRun["liveRole"];
}>;
const emptyHolds = { checker: null, ref: null, role: "none" } as const;

export function holds(tx: Reader, owner: Owner) {
  return tx.get<Holds>("holds", [owner.runId, owner.planRef]) ?? emptyHolds;
}

export function updateHolds(
  tx: Transaction,
  owner: Owner,
  change: Partial<Holds>,
) {
  tx.put("holds", [owner.runId, owner.planRef], {
    ...holds(tx, owner),
    ...change,
  });
}

export function ordinaryRun(tx: Reader, owner: Owner): OrdinaryRun | null {
  const run = currentRun(tx, owner.runId);
  const view = tx.get<OrdinaryView>("ordinary-subject", [
    owner.runId,
    owner.planRef,
  ]);
  if (
    !run ||
    run.phase === "planning" ||
    !view ||
    !sameOwner(runOwner(run), owner)
  )
    return null;
  const active = holds(tx, owner);
  return {
    ...view,
    state: run.state,
    version: run.version,
    phase: run.phase,
    checkerEffect: active.checker,
    refEffect: active.ref,
    liveRole: active.role,
  };
}

export function effectSlot(tx: Reader, key: readonly string[]) {
  const id = tx.get<string>("effect-key", key);
  return id === null ? null : tx.get<EffectSlot>("effect", [id]);
}

export function reserveEffect(
  tx: Transaction,
  reservation: EffectReservation,
  previous: EffectSlot | null = null,
  generation?: number,
) {
  requireCurrent(validEffectReservation(reservation));
  const key = effectKey(reservation);
  requireCurrent(same(effectSlot(tx, key), previous));
  if (previous) {
    const observation = tx.get<EffectObservation>(
      "effect-current-observation",
      [previous.reservation.id],
    );
    requireCurrent(
      previous.state === "verified-absent" &&
        observation?.status === "absent" &&
        observation.reservationId === previous.reservation.id &&
        same(observation.target, previous.reservation.target),
    );
  }
  tx.insert("effect", [reservation.id], {
    reservation,
    state: "reserved",
    ...(generation === undefined ? {} : { generation }),
  } satisfies EffectSlot);
  tx.put("effect-key", key, reservation.id);
  const hold = refEffectHold(reservation, "reserved");
  if (hold) {
    const old = holds(tx, reservation.owner);
    requireCurrent(
      old.checker === null &&
        old.role === "none" &&
        (old.ref === null ||
          old.ref.state === "observed" ||
          (old.ref.state === "verified-absent" &&
            (previous === null || previous.reservation.id === old.ref.id))),
    );
    updateHolds(tx, reservation.owner, { ref: hold });
  }
}

function custody(tx: Reader, worktree: Worktree, common: string) {
  const [path, ref] = worktreeCustodyKeys(worktree, common);
  return {
    path: tx.get<WorktreeCustodian>("worktree-custody", path),
    ref: tx.get<WorktreeCustodian>("worktree-custody", ref),
  };
}

function settleCustody(
  tx: Transaction,
  reservation: EffectReservation,
  next: EffectIntent["next"],
) {
  const target = reservation.target;
  if (target.kind !== "create-worktree" && target.kind !== "remove-worktree")
    return;
  const worktree = target.worktree;
  const common = target.gitCommonDirectory;
  const keys = worktreeCustodyKeys(worktree, common);
  if (next === "observed" && target.kind === "remove-worktree") {
    for (const key of keys) tx.delete("worktree-custody", key);
    tx.delete("worktree", [worktree.id]);
  } else if (
    next === "observed" ||
    next === "uncertain" ||
    next === "verified-absent"
  ) {
    const state =
      next === "uncertain"
        ? "uncertain"
        : next === "observed" || target.kind === "remove-worktree"
          ? "linked"
          : "pending";
    for (const key of keys)
      tx.put("worktree-custody", key, {
        state,
        worktree,
        gitCommonDirectory: common,
      });
    if (next === "observed") tx.insert("worktree", [worktree.id], worktree);
  }
}

function cleanupRun(
  tx: Reader,
  owner: Owner,
  worktree: Worktree,
  version?: number,
) {
  const run = currentRun(tx, owner.runId);
  const original = run?.state.history.find(
    (plan) => plan.ref === owner.planRef,
  );
  const approval =
    original?.approval &&
    tx.get<Approval>("plan-approval", [owner.runId, original.approval.proofId]);
  const release = worktreeRelease(tx, worktree.id);
  return run &&
    run.state.repository === owner.repository &&
    (version === undefined || run.version === version) &&
    original?.review &&
    approval &&
    sameOwner(approval.owner, owner) &&
    approval.reviewId === original.review.receiptId &&
    approval.authority.actor === run.state.owner &&
    approval.authority.proofId === original.approval?.proofId &&
    release &&
    sameOwner(owner, worktree) &&
    same(release.worktree, worktree) &&
    run.state.history.every(
      (plan) => worktree.ref !== `refs/heads/${plan.profile.target.branch}`,
    )
    ? { run, original, release }
    : null;
}

function effectRun(
  tx: Reader,
  reservation: EffectReservation,
  version?: number,
) {
  if (reservation.target.kind === "remove-worktree") {
    const cleanup = cleanupRun(
      tx,
      reservation.owner,
      reservation.target.worktree,
      version,
    );
    requireCurrent(cleanup);
    return cleanup.run;
  }
  const run = requireRun(tx, reservation.owner, version);
  requireCurrent(run.phase !== "accepted");
  return run;
}

function effectFacts(tx: Reader, id: string): EffectFacts | null {
  const stored = tx.get<EffectSlot>("effect", [id]);
  if (!stored) return null;
  const { reservation, state } = stored;
  const { owner, target } = reservation;
  const run =
    target.kind === "remove-worktree"
      ? cleanupRun(tx, owner, target.worktree)?.run
      : currentRun(tx, owner.runId);
  if (
    !run ||
    (target.kind !== "remove-worktree" &&
      (!sameOwner(owner, runOwner(run)) || run.phase === "accepted"))
  )
    return null;
  const scoped = [owner.runId, owner.planRef];
  const ordinary = ordinaryRun(tx, owner);
  const gate = ordinary
    ? tx.get<OrdinaryCheckGate>(
        "ordinary-gate",
        ordinaryCheckKey(ordinary.subject),
      )
    : null;
  const active = holds(tx, owner);
  const worktree =
    target.kind === "create-worktree" || target.kind === "remove-worktree"
      ? target
      : null;
  const stageReview =
    target.kind === "model" || target.kind === "sync"
      ? target.stageReview
      : null;
  const stagePhase =
    target.kind === "model" && target.conflictPacket
      ? ("pre-sync" as const)
      : stageReview?.subject.phase;
  return {
    reservation,
    state,
    version: run.version,
    slot: effectSlot(tx, effectKey(reservation)),
    authority: tx.get<StartAuthority>("effect-authority", [id]),
    observation: tx.get<EffectObservation>("effect-current-observation", [id]),
    refHold: active.ref,
    checkerHold: active.checker,
    ...(ordinary ? { ordinaryCheck: { run: ordinary, gate } } : {}),
    ...(target.kind === "ordinary-check" && ordinary && gate
      ? { ordinaryChecker: { run: ordinary, gate } }
      : {}),
    ...(stagePhase
      ? {
          stageCheckGate: tx.get<StageCheckGate>(
            "stage-gate",
            stageCheckKey({ owner, phase: stagePhase }),
          ),
        }
      : {}),
    ...(target.kind === "sync" || (target.kind === "model" && target.sync)
      ? {
          sync: tx.get<NonNullable<EffectFacts["sync"]>>(
            "sync-binding",
            scoped,
          ),
        }
      : {}),
    ...(target.kind === "model" && target.conflictPacket
      ? {
          conflictPacket: tx.get<NonNullable<EffectFacts["conflictPacket"]>>(
            "conflict-packet",
            scoped,
          ),
          conflictChain: tx.get<NonNullable<EffectFacts["conflictChain"]>>(
            "conflict-chain",
            scoped,
          ),
        }
      : {}),
    ...(worktree
      ? { custody: custody(tx, worktree.worktree, worktree.gitCommonDirectory) }
      : {}),
  };
}

export function markEffect(
  tx: Transaction,
  slot: EffectSlot,
  state: EffectSlot["state"],
  generation = slot.generation,
) {
  tx.put("effect", [slot.reservation.id], {
    reservation: slot.reservation,
    state,
    ...(generation === undefined ? {} : { generation }),
  } satisfies EffectSlot);
}

function guardStructuredStop(
  tx: Reader,
  slot: EffectSlot,
  observation: EffectObservation | null,
) {
  const { id, target } = slot.reservation;
  const stopped =
    tx.get("pending-role-output", [id]) || tx.get("role-stopped-output", [id]);
  if (!stopped) return;
  // A positive observation of the original start agrees with the exact stop.
  requireCurrent(
    target.kind === "model" &&
      (slot.state === "executing" || slot.state === "uncertain") &&
      tx.get("effect-start", [id]) &&
      observation?.status === "observed" &&
      observation.result.kind === "model-started" &&
      same(observation.result.assignment, target.assignment) &&
      observation.result.sessionId === target.assignment.sessionId,
  );
}

function guardUnstartedSyncRole(tx: Reader, slot: EffectSlot) {
  const { id, owner, target } = slot.reservation;
  if (target.kind !== "model" || !target.sync) return;
  requireCurrent(
    (slot.state === "reserved" || slot.state === "executing") &&
      tx.get("effect-key", effectKey(slot.reservation)) === id &&
      same(tx.get("sync-binding", [owner.runId, owner.planRef]), target.sync) &&
      !tx.get("codex-launch", [id]) &&
      !tx.get("codex-artifacts", [id]) &&
      !tx.get("codex-thread", [owner.runId, id]) &&
      !tx.get("runtime-stop", [id]) &&
      !tx.get("role-result", [owner.runId, target.assignment.attemptId]),
  );
}

export function effects(store: Storage, supervisor: Supervisor) {
  const write = (change: (tx: Transaction) => void) =>
    writeRun(store, supervisor, supervisor.runId, change);
  const port = {
    digest,
    integration: (id) => store.read((tx) => tx.get("integration", [id])),
    async apply(intent: EffectIntent, roleView?: VerifiedUnstartedView) {
      return write((tx) => {
        const { expected, observation, at } = intent;
        const { reservation, state, authority } = expected;
        const run = effectRun(tx, reservation, expected.version);
        const target = reservation.target;
        const current = effectFacts(tx, reservation.id);
        const unstartedSyncAbsence =
          target.kind === "sync" &&
          state === "reserved" &&
          intent.next === "verified-absent" &&
          observation?.status === "absent";
        const unstartedRoleAbsence =
          !!roleView &&
          target.kind === "model" &&
          !!target.sync &&
          (state === "reserved" || state === "executing") &&
          intent.next === "verified-absent" &&
          observation?.status === "absent";
        const attachAbsence =
          (unstartedSyncAbsence || unstartedRoleAbsence) &&
          current?.observation === null;
        if (roleView) requireCurrent(unstartedRoleAbsence && attachAbsence);
        // A foreground sync can prove absence before entering the writer. Fence
        // that observation and the reserve-to-absent transition in one write.
        if (unstartedSyncAbsence)
          requireCurrent(
            current &&
              tx.get("effect-start", [reservation.id]) === null &&
              same(current.sync, target.binding) &&
              current.checkerHold === null &&
              same(current.refHold, refEffectHold(reservation, "reserved")),
          );
        requireCurrent(
          run.state.runId === supervisor.runId &&
            same(
              expected,
              attachAbsence ? { ...current, observation } : current,
            ) &&
            expected.slot,
        );
        const base = { reservation, expectedVersion: expected.version };
        const command =
          intent.disposition === "start" && authority && at !== undefined
            ? {
                ...base,
                kind: "start" as const,
                observation: null,
                authority,
                now: at,
              }
            : state === "reserved" &&
                intent.next === "verified-absent" &&
                authority &&
                at !== undefined
              ? {
                  ...base,
                  kind: "settle-unstarted" as const,
                  observation,
                  authority,
                  now: at,
                }
              : { ...base, kind: "recover" as const, observation };
        const decision = decideEffect(command, expected, {
          digest,
          integration: (id) => tx.get("integration", [id]),
        });
        requireCurrent(
          decision.kind === "eligible" && same(intent, decision.intent),
        );
        guardStructuredStop(
          tx,
          expected.slot,
          intent.disposition === "recover" ? observation : null,
        );
        if (intent.next === "verified-absent")
          guardUnstartedSyncRole(tx, expected.slot);
        if (roleView) recordUnstartedRoleRefusal(tx, reservation, roleView);
        if (attachAbsence) {
          uniqueEvidence(tx, "effect-observation", observation.id, observation);
          tx.put("effect-current-observation", [reservation.id], observation);
        }
        markEffect(tx, expected.slot, intent.next, intent.effectGeneration);
        settleCustody(tx, reservation, intent.next);
        if (intent.nextCheckerGate)
          tx.put(
            "ordinary-gate",
            ordinaryCheckKey(intent.nextCheckerGate.subject),
            intent.nextCheckerGate,
          );
        if (intent.checkerHold !== undefined)
          updateHolds(tx, reservation.owner, { checker: intent.checkerHold });
        if (intent.refHold)
          updateHolds(tx, reservation.owner, { ref: intent.refHold });
        if (intent.disposition === "start") {
          tx.insert("effect-start", [reservation.id], run.version + 1);
          if (target.kind === "model") {
            advanceRoleStep(tx, target.assignment.attemptId, "running");
            if (
              target.assignment.scope.kind === "card" &&
              target.assignment.role !== "reviewer"
            )
              setWorkerEffect(
                tx,
                reservation.owner,
                target.assignment.scope.cardId,
                "running",
              );
            updateHolds(tx, reservation.owner, { role: "running" });
          }
        } else if (target.kind === "model" && intent.next === "uncertain") {
          advanceRoleStep(tx, target.assignment.attemptId, "uncertain");
          updateHolds(tx, reservation.owner, { role: "uncertain" });
        } else if (
          target.kind === "model" &&
          intent.next === "verified-absent"
        ) {
          advanceRoleStep(tx, target.assignment.attemptId, "completed");
          updateHolds(tx, reservation.owner, { role: "none" });
        }
        if (target.kind === "model" && target.conflictPacket && target.sync) {
          const key = [
            reservation.owner.runId,
            reservation.owner.planRef,
            target.sync.previewId,
          ];
          const current = tx.get<object>("conflict-slot", key);
          requireCurrent(current);
          const state =
            intent.disposition === "start"
              ? "running"
              : intent.next === "uncertain"
                ? "uncertain"
                : intent.next === "verified-absent"
                  ? "verified-absent"
                  : null;
          if (state)
            tx.put("conflict-slot", key, { ...current, status: state });
        }
        runEvent(
          tx,
          reservation.owner,
          `effect:${reservation.id}:${run.version + 1}`,
          "effect-transition",
          intent,
        );
        bump(tx, run);
      });
    },
  } satisfies EffectPort;
  return {
    port,
    facts: (id: string) => store.read((tx) => effectFacts(tx, id)),
    effect: (id: string) =>
      store.read((tx) => tx.get<EffectSlot>("effect", [id])),
    active: (key: readonly string[]) => store.read((tx) => effectSlot(tx, key)),
    worktreeRelease: (id: string) =>
      store.read((tx) => worktreeRelease(tx, id)),
    observation: (id: string) =>
      store.read((tx) => tx.get<EffectObservation>("effect-observation", [id])),
    authorize(proof: StartAuthority) {
      return write((tx) => {
        requireCurrent(proof.owner.runId === supervisor.runId);
        const row = tx.get<EffectSlot>("effect", [proof.reservationId]);
        requireCurrent(
          row?.state === "reserved" &&
            sameOwner(row.reservation.owner, proof.owner) &&
            validVersion(proof.until) &&
            proof.executor.trim() &&
            proof.leaseId.trim(),
        );
        effectRun(tx, row.reservation);
        tx.put("effect-authority", [proof.reservationId], proof);
      });
    },
    observe(observation: EffectObservation) {
      return write((tx) => {
        requireCurrent(observation.owner.runId === supervisor.runId);
        const row = tx.get<EffectSlot>("effect", [observation.reservationId]);
        requireCurrent(
          row &&
            sameOwner(observation.owner, row.reservation.owner) &&
            same(observation.target, row.reservation.target) &&
            row.state !== "verified-absent" &&
            (row.reservation.target.kind !== "ordinary-check" ||
              observation.effectGeneration === row.generation),
        );
        guardStructuredStop(tx, row, observation);
        if (observation.status === "absent") guardUnstartedSyncRole(tx, row);
        effectRun(tx, row.reservation);
        uniqueEvidence(tx, "effect-observation", observation.id, observation);
        tx.put(
          "effect-current-observation",
          [observation.reservationId],
          observation,
        );
      });
    },
    declareWorktree(worktree: Worktree) {
      return write((tx) => {
        const run = requireRun(tx, worktree);
        const attempt = tx.get<{ owner: Owner; type: string }>("attempt", [
          worktree.attemptId,
        ]);
        requireCurrent(
          run.state.runId === supervisor.runId &&
            attempt?.type === "role" &&
            sameOwner(attempt.owner, worktree),
        );
        tx.insert("worktree-id", [worktree.id], worktree.attemptId);
        tx.insert("worktree-proposal", [worktree.attemptId], worktree);
        const approval = tx.get<RoleApproval>("role-approval", [
          worktree.attemptId,
        ]);
        if (approval?.kind === "delivery" || approval?.kind === "correction") {
          const { intent } = approval;
          requireCurrent(
            worktree.generation === intent.step.generation &&
              worktree.head === intent.observedHead &&
              worktree.access === "write",
          );
          tx.insert("worker-reservation", [worktree.attemptId], {
            runId: worktree.runId,
            planRef: worktree.planRef,
            cardId: intent.cardId,
            attemptId: worktree.attemptId,
            claimId: worktree.claimId,
            generation: worktree.generation,
            role: "implementer",
            scope: "card",
            step: approval.kind === "delivery" ? "implementer" : "correction",
            path: worktree.path,
            head: worktree.head,
            status: "pending",
          });
        }
      });
    },
    reserveWorktree(
      command: WorktreeCommand,
      root: string,
      gitCommonDirectory: string,
    ) {
      return write((tx) => {
        const { owner, worktree } = command;
        const cleanup =
          command.kind === "cleanup"
            ? cleanupRun(tx, owner, worktree, command.expectedVersion)
            : null;
        requireCurrent(command.kind !== "cleanup" || cleanup);
        const run =
          cleanup?.run ?? requireRun(tx, owner, command.expectedVersion);
        requireCurrent(command.kind === "cleanup" || run.phase !== "accepted");
        requireCurrent(
          run.state.runId === supervisor.runId &&
            !command.worktree.path.startsWith(`${store.home}/`),
        );
        const target = {
          kind:
            command.kind === "materialize"
              ? ("create-worktree" as const)
              : ("remove-worktree" as const),
          worktree,
          gitCommonDirectory,
        };
        const previous = effectSlot(
          tx,
          effectKey({
            id: command.reservationId,
            owner,
            target,
            expectedVersion: run.version,
          }),
        );
        const owners = tx.all<WorktreeCustodian>("worktree-custody");
        const worktrees = [
          ...new Map(
            owners
              .filter(
                ({ worktree: tree, state }) =>
                  state !== "pending" || !same(tree, worktree),
              )
              .map(({ worktree: tree }) => [tree.id, tree]),
          ).values(),
        ];
        const proposal = tx.get<Worktree>("worktree-proposal", [
          worktree.attemptId,
        ]);
        requireCurrent(proposal);
        const retry = tx.get<NonNullable<WorktreeFacts["retry"]>>(
          "worktree-retry",
          [command.reservationId],
        );
        const facts: WorktreeFacts = {
          version: run.version,
          root,
          gitCommonDirectory,
          worktrees,
          taskRef: `refs/heads/${(cleanup?.original ?? run.state.history.at(-1))?.profile.target.branch}`,
          reserved: proposal,
          release: cleanup?.release ?? null,
          ...(retry ? { retry } : {}),
          effectSlot: previous,
          custody: custody(tx, worktree, gitCommonDirectory),
        };
        const decision = decideWorktree(command, facts);
        requireCurrent(decision.kind === "eligible");
        if (command.kind === "materialize") {
          for (const key of decision.custodyKeys)
            tx.put("worktree-custody", key, {
              worktree,
              gitCommonDirectory,
              state: "pending",
            });
        }
        reserveEffect(tx, decision.reservation, previous);
        bump(tx, run);
      });
    },
  };
}
