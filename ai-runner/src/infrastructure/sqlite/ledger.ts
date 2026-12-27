import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  same,
  sameOwner,
  validVersion,
  type Owner,
} from "../../domain/coordination/identity.js";
import type { OrdinaryRun } from "../../domain/coordination/ordinary-checks.js";
import { evaluatePlanAuthorization } from "../../domain/plans/lifecycle.js";
import type {
  PlanAuthorizationPort,
  PlanTransitionPort,
  PlanTransitionIntent,
} from "../../domain/plans/transition.js";
import {
  requireCurrent,
  type Storage,
  type Transaction,
  type WriteResult,
} from "./storage.js";

export type PlanState = PlanTransitionIntent["state"];
export type Authority = PlanTransitionIntent["authority"];
export type Supervisor = Readonly<{ runId: string; token: string }>;
export type Run = Readonly<{
  state: PlanState;
  version: number;
  phase: OrdinaryRun["phase"] | "planning";
  sessionsStarted: number;
  spentUsd: string | null;
}>;
export type PlanReview = Readonly<{
  id: string;
  runId: string;
  planRef: string;
  author: string;
  reviewer: string;
  passed: boolean;
}>;
export type Approval = Readonly<{
  owner: Owner;
  authority: Authority;
  reviewId: string;
}>;
export type Reader = Parameters<Parameters<Storage["read"]>[0]>[0];
export const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export const verdict = (result: WriteResult) => Object.freeze({ kind: result });

export function currentRun(tx: Reader, id: string) {
  return tx.get<Run>("run", [id]);
}

export function runOwner(run: Run): Owner {
  return {
    runId: run.state.runId,
    repository: run.state.repository,
    planRef: run.state.history.at(-1)?.ref ?? "",
  };
}

export function requireRun(tx: Reader, owner: Owner, version?: number) {
  const run = currentRun(tx, owner.runId);
  requireCurrent(
    run &&
      sameOwner(runOwner(run), owner) &&
      (version === undefined || run.version === version),
  );
  return run;
}

export function bump(
  tx: Transaction,
  run: Run,
  changes: Partial<Omit<Run, "version">> = {},
) {
  requireCurrent(validVersion(run.version + 1));
  // An explicit phase decision supersedes a reservation's claim to restore it.
  if (run.phase === "paused" && changes.phase !== undefined)
    tx.delete("role-pause", [run.state.runId]);
  tx.put("run", [run.state.runId], {
    ...run,
    ...changes,
    version: run.version + 1,
  });
}

export function runEvent(
  tx: Transaction,
  owner: Owner,
  id: string,
  kind: string,
  evidence: unknown,
) {
  const { runId, planRef, repository } = owner;
  insertEvent(tx, { id, runId, planRef, repository, kind, evidence });
}

export function insertEvent<T extends { id: string; runId: string }>(
  tx: Transaction,
  event: T,
) {
  const position = (tx.get<number>("event-position", [event.runId]) ?? 0) + 1;
  requireCurrent(validVersion(position));
  tx.insert("event-id", [event.id], { runId: event.runId, position });
  tx.insert("event", [event.runId, String(position).padStart(16, "0")], event);
  tx.put("event-position", [event.runId], position);
}

export function uniqueEvidence(
  tx: Transaction,
  type: string,
  id: string,
  body: unknown,
) {
  tx.insert("evidence-id", [id], type);
  tx.insert(type, [id], body);
}

export function managedRun(tx: Reader, runId: string) {
  return tx.get<boolean>("managed-supervisor", [runId]) === true;
}

export function requireSupervisor(
  tx: Reader,
  runId: string,
  supervisor: Supervisor,
) {
  requireCurrent(supervisor.runId === runId);
  tx.expect("supervisor", [runId], supervisor);
}

export function writeRun(
  store: Storage,
  supervisor: Supervisor,
  runId: string,
  change: (tx: Transaction) => void,
) {
  return store.write((tx) => {
    requireSupervisor(tx, runId, supervisor);
    return change(tx);
  });
}

export function legacySupervisor(tx: Reader, runId: string) {
  // Promotion is permanent. Read the token first so a racing promotion can
  // never disclose the new, managed token through this observational view.
  const supervisor = tx.get<Supervisor>("supervisor", [runId]);
  return managedRun(tx, runId) ? null : supervisor;
}

function rotateSupervisor(
  store: Storage,
  runId: string,
  expected: Supervisor | null,
  managed: boolean,
  captureStopped?: (tx: Transaction, previous: Supervisor | null) => void,
) {
  const claim = Object.freeze({ runId, token: randomUUID() });
  const result = store.write((tx) => {
    requireCurrent(
      currentRun(tx, runId) && (managed || !managedRun(tx, runId)),
    );
    tx.expect("cli-supervisor", [runId], null);
    tx.expect("supervisor", [runId], expected);
    if (managed) {
      captureStopped?.(tx, expected);
      tx.put("managed-supervisor", [runId], true);
    }
    tx.put("supervisor", [runId], claim);
  });
  return result === "recorded" ? claim : null;
}

export function claimSupervisor(
  store: Storage,
  runId: string,
  expected: Supervisor | null,
) {
  return rotateSupervisor(store, runId, expected, false);
}

/** Only the local process adapter calls this after acquiring exclusive foreground
 * and independently verifying worker custody. The token grants scoped writes. */
export function claimManagedSupervisor(
  store: Storage,
  runId: string,
  captureStopped?: (tx: Transaction, previous: Supervisor | null) => void,
) {
  const expected = store.read((tx) =>
    tx.get<Supervisor>("supervisor", [runId]),
  );
  return rotateSupervisor(store, runId, expected, true, captureStopped);
}

export function releaseManagedSupervisor(
  store: Storage,
  supervisor: Supervisor,
) {
  return writeRun(store, supervisor, supervisor.runId, (tx) => {
    requireCurrent(managedRun(tx, supervisor.runId));
    tx.expect("cli-supervisor", [supervisor.runId], null);
    tx.delete("supervisor", [supervisor.runId]);
  });
}

export function registerRun(store: Storage, state: PlanState): WriteResult {
  return store.write((tx) => {
    const offset = relative(resolve(state.repository), store.home);
    requireCurrent(
      isAbsolute(state.repository) &&
        offset &&
        (offset === ".." ||
          offset.startsWith(`..${sep}`) ||
          isAbsolute(offset)) &&
        state.runId.trim() &&
        state.owner.trim() &&
        state.revision === 0 &&
        state.history.length === 0 &&
        state.questions.length === 0,
    );
    tx.insert("run", [state.runId], {
      state,
      version: 0,
      phase: "planning",
      sessionsStarted: 0,
      spentUsd: "0",
    } satisfies Run);
  });
}

export function authority(tx: Reader, runId: string, proofId: string) {
  return tx.get<Authority>("authority", [runId, proofId]);
}

export function planReviewMatches(tx: Reader, state: PlanState, id: string) {
  const active = state.history.at(-1);
  const review = tx.get<PlanReview>("plan-review", [id]);
  return (
    active?.profile.version === 1 &&
    review &&
    review.passed &&
    review.runId === state.runId &&
    review.planRef === active.ref &&
    review.author === active.plan.author &&
    review.reviewer === active.review?.reviewer &&
    review.reviewer !== review.author &&
    active.review.receiptId === id
  );
}

export function requireApproval(
  tx: Reader,
  run: Run,
  state: PlanState,
  proof: Authority,
  reviewId: string,
  approvalId: string,
) {
  const owner = runOwner(run);
  const active = state.history.at(-1);
  requireCurrent(
    run.phase !== "accepted" &&
      same(run.state, state) &&
      active?.status === "approved" &&
      active.approval?.operator === state.owner &&
      active.approval.proofId === approvalId &&
      proof.actor === state.owner &&
      same(authority(tx, owner.runId, proof.proofId), proof) &&
      planReviewMatches(tx, state, reviewId),
  );
  tx.expect("plan-approval", [owner.runId, approvalId], {
    owner,
    authority: { actor: state.owner, proofId: approvalId },
    reviewId,
  } satisfies Approval);
}

/** A plan transition would hide live effect observations from its former owner. */
export function requireSettledExecution(tx: Reader, owner: Owner) {
  const pending = tx
    .all<import("../../domain/coordination/effects.js").EffectSlot>("effect")
    .some(
      ({ reservation, state }) =>
        sameOwner(reservation.owner, owner) &&
        (state === "reserved" ||
          state === "executing" ||
          state === "uncertain" ||
          (state === "observed" &&
            reservation.target.kind === "sync" &&
            !tx.get("sync-head-by-effect", [reservation.id]))),
    );
  const awaitingOutput = tx
    .all<{ observation: { assignment: Owner } }>("pending-role-output")
    .some(({ observation }) => sameOwner(observation.assignment, owner));
  const holds = tx.get<{ role: string; checker: unknown }>("holds", [
    owner.runId,
    owner.planRef,
  ]);
  requireCurrent(
    !pending &&
      !awaitingOutput &&
      (!holds || (holds.role === "none" && holds.checker === null)) &&
      tx.all("commit-intent", [owner.runId, owner.planRef]).length === 0,
  );
}

export function plans(store: Storage, supervisor: Supervisor) {
  const write = (change: (tx: Transaction) => void) =>
    writeRun(store, supervisor, supervisor.runId, change);
  const transition: PlanTransitionPort = {
    async apply(intent) {
      return verdict(
        write((tx) => {
          const run = currentRun(tx, intent.runId);
          requireCurrent(
            run &&
              run.phase !== "accepted" &&
              intent.runId === supervisor.runId &&
              run.version === intent.expectedStateVersion &&
              same(run.state, intent.previousState) &&
              intent.state.runId === intent.runId &&
              intent.state.repository === run.state.repository &&
              intent.state.owner === run.state.owner &&
              intent.authority.actor === run.state.owner,
          );
          tx.expect(
            "authority",
            [intent.runId, intent.authority.proofId],
            intent.authority,
          );
          const active = intent.state.history.at(-1);
          const old = run.state.history.at(-1);
          const owner = { ...runOwner(run), planRef: active?.ref ?? "" };
          if (
            old &&
            (old.ref !== active?.ref ||
              (old.status === "approved" && active.status !== "approved"))
          )
            requireSettledExecution(tx, runOwner(run));
          if (intent.action === "save") {
            requireCurrent(active && active.status === "draft");
            tx.insert("plan-version", [intent.runId, active.ref], active);
          }
          if (intent.action === "review") {
            requireCurrent(
              intent.reviewReceiptId &&
                planReviewMatches(tx, intent.state, intent.reviewReceiptId),
            );
          }
          if (intent.action === "approve") {
            requireCurrent(
              old?.review &&
                active?.approval?.proofId === intent.authority.proofId &&
                planReviewMatches(tx, run.state, old.review.receiptId),
            );
            tx.insert(
              "plan-approval",
              [intent.runId, intent.authority.proofId],
              {
                owner,
                authority: intent.authority,
                reviewId: old.review.receiptId,
              } satisfies Approval,
            );
            tx.insert("verification-position", [intent.runId, owner.planRef], {
              currentId: null,
              readyId: null,
            });
          }
          runEvent(tx, owner, intent.event.id, intent.event.kind, intent.event);
          const currentHead =
            old && tx.get<string>("execution-head", [intent.runId, old.ref]);
          bump(tx, run, {
            state:
              intent.action === "replan" && currentHead
                ? { ...intent.state, head: currentHead }
                : intent.state,
            phase:
              intent.action === "approve"
                ? "implementing"
                : active?.status === "approved"
                  ? run.phase
                  : "planning",
          });
        }),
      );
    },
  };
  const authorization: PlanAuthorizationPort = {
    async verify(intent) {
      const checked = write((tx) => {
        const run = requireRun(
          tx,
          {
            runId: intent.state.runId,
            repository: intent.repository,
            planRef: intent.planRef,
          },
          intent.expectedStateVersion,
        );
        requireCurrent(
          intent.state.runId === supervisor.runId &&
            run.phase !== "accepted" &&
            evaluatePlanAuthorization({
              state: run.state,
              operator: intent.authority.actor,
              repository: intent.repository,
              head: intent.head,
              planRef: intent.planRef,
              digest,
            }).kind === "eligible",
        );
        requireApproval(
          tx,
          run,
          intent.state,
          intent.authority,
          intent.reviewReceiptId,
          intent.approvalProofId,
        );
      });
      return Object.freeze({
        kind: checked === "recorded" ? "verified" : "conflict",
      });
    },
  };
  return {
    transition,
    authorization,
    recordAuthority(proof: Authority) {
      return write((tx) => {
        tx.expect("baseline-owner-decision", [proof.proofId], null);
        const run = currentRun(tx, supervisor.runId);
        requireCurrent(
          run?.state.owner === proof.actor && proof.proofId.trim(),
        );
        const previous = authority(tx, supervisor.runId, proof.proofId);
        if (previous) requireCurrent(same(previous, proof));
        else tx.insert("authority", [supervisor.runId, proof.proofId], proof);
      });
    },
    recordPlanReview(review: PlanReview) {
      return write((tx) => {
        const run = currentRun(tx, supervisor.runId);
        const active = run?.state.history.at(-1);
        requireCurrent(
          review.runId === supervisor.runId &&
            active?.profile.version === 1 &&
            active.ref === review.planRef &&
            active.plan.author === review.author &&
            review.author !== review.reviewer,
        );
        uniqueEvidence(tx, "plan-review", review.id, review);
      });
    },
  };
}
