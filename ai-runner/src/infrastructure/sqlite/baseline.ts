import type {
  SyncCheckAttempt,
  SyncCheckRecord,
} from "../../domain/conflicts/checks.js";
import { validateDeliveryChain } from "../../domain/delivery/links.js";
import type { DeliveryReservationIntent } from "../../domain/delivery/authorization.js";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import {
  same,
  sameOwner,
  type Owner,
} from "../../domain/coordination/identity.js";
import {
  authority as knownAuthority,
  bump,
  currentRun,
  requireApproval,
  requireRun,
  requireSettledExecution,
  runEvent,
  runOwner,
  uniqueEvidence,
  writeRun,
  type Authority,
  type Reader,
  type Supervisor,
} from "./ledger.js";
import type { UsageInventory } from "./outbox.js";
import { requireCurrent, type Storage } from "./storage.js";

type Selection = Extract<
  DeliveryReservationIntent["baseline"],
  { kind: "approved-baseline" }
>;
type Link = Parameters<typeof validateDeliveryChain>[4];
type Links = Parameters<typeof validateDeliveryChain>[3];

function predecessorFacts(tx: Reader, owner: Owner) {
  const run = currentRun(tx, owner.runId);
  if (!run || !sameOwner(runOwner(run), owner) || run.state.revision < 2)
    return null;
  const revisions = run.state.history.slice(0, -1);
  const predecessor = revisions.at(-1)!;
  const head =
    tx.get<string>("execution-head", [owner.runId, predecessor.ref]) ??
    predecessor.head;
  const integrations = [];
  const source: Link = { integration: (id) => tx.get("integration", [id]) };
  for (const prior of revisions) {
    const links = tx.get<Links>("links", [owner.runId, prior.ref]) ?? [];
    if (!links.length) continue;
    if (!validateDeliveryChain(prior, owner.runId, prior.ref, links, source))
      return null;
    integrations.push(
      ...links.map(({ id, cardId, commit, planRef }) => ({
        id,
        cardId,
        commit,
        planRef,
      })),
    );
  }
  const refs = new Set(revisions.map(({ ref }) => ref));
  const effects = tx
    .all<EffectSlot>("effect")
    .filter(
      ({ reservation }) =>
        reservation.owner.runId === owner.runId &&
        reservation.owner.repository === owner.repository &&
        refs.has(reservation.owner.planRef),
    );
  const retainedEffects = effects.map((slot) => {
    const { id, target } = slot.reservation;
    return {
      slot,
      startedVersion: tx.get<number>("effect-start", [id]),
      observation: tx.get("effect-current-observation", [id]),
      completion:
        target.kind === "model"
          ? tx.get("role-result", [owner.runId, target.assignment.attemptId])
          : null,
      check:
        target.kind === "ordinary-check"
          ? tx.get("ordinary-check", [id])
          : null,
      syncHead:
        target.kind === "sync" ? tx.get("sync-head-by-effect", [id]) : null,
    };
  });
  const syncChecks = tx
    .all<SyncCheckAttempt>("sync-check-attempt")
    .filter(
      ({ subject }) =>
        subject.owner.runId === owner.runId &&
        subject.owner.repository === owner.repository &&
        refs.has(subject.owner.planRef),
    )
    .map((attempt) => ({
      attempt,
      startedVersion: tx.get<number>("sync-check-start", [attempt.id]),
      record: tx.get<SyncCheckRecord>("sync-check", [attempt.id]),
    }));
  const charges = effects.flatMap(({ reservation }) => {
    const target = reservation.target;
    if (target.kind !== "model") return [];
    const { attemptId, sessionId, planRef } = target.assignment;
    const inventory = tx.get<UsageInventory>("usage-inventory", [attemptId]);
    return [
      {
        attemptId,
        sessionId,
        planRef,
        inventoryId: inventory?.id ?? null,
        observations:
          inventory?.observations.map((observation) => observation.receiptId) ??
          [],
      },
    ];
  });
  return {
    head,
    predecessor: predecessor.ref,
    sessionsStarted: run.sessionsStarted,
    spentUsd: run.spentUsd,
    integrations,
    effects: retainedEffects,
    syncChecks,
    charges,
  };
}

type BaselineFacts = NonNullable<ReturnType<typeof predecessorFacts>>;
type BaselineApproval = Readonly<{
  owner: Owner;
  expectedVersion: number;
  authority: Authority;
  approvalId: string;
  completedCards: readonly string[];
  prior: BaselineFacts;
}>;

type RecordedBaseline = Readonly<{
  decision: Selection;
  approval: BaselineApproval;
}>;

export function baselineSelection(tx: Reader, owner: Owner) {
  return (
    tx.get<RecordedBaseline>("baseline", [owner.runId, owner.planRef])
      ?.decision ?? null
  );
}

function verifyDecision(tx: Reader, input: BaselineApproval) {
  const {
    owner,
    expectedVersion,
    approvalId,
    authority,
    completedCards,
    prior,
  } = input;
  const run = requireRun(tx, owner, expectedVersion);
  const plan = run.state.history.at(-1);
  const observed = predecessorFacts(tx, owner);
  requireCurrent(
    plan?.approval &&
      plan.review &&
      observed &&
      same(observed, prior) &&
      plan.head === observed.head &&
      approvalId.trim() &&
      authority.actor === run.state.owner &&
      authority.proofId.trim() &&
      !knownAuthority(tx, owner.runId, authority.proofId) &&
      !run.state.history.some(
        (revision) => revision.approval?.proofId === authority.proofId,
      ) &&
      new Set(completedCards).size === completedCards.length &&
      completedCards.every(
        (cardId) =>
          observed.integrations.some((link) => link.cardId === cardId) &&
          !plan.plan.cards.some((card) => card.id === cardId),
      ),
  );
  requireApproval(
    tx,
    run,
    run.state,
    { actor: run.state.owner, proofId: plan.approval.proofId },
    plan.review.receiptId,
    plan.approval.proofId,
  );
  for (const prior of run.state.history.slice(0, -1))
    requireSettledExecution(tx, { ...owner, planRef: prior.ref });
  return run;
}

export function baselines(store: Storage, supervisor: Supervisor) {
  return {
    baselineFacts: (owner: Owner) =>
      store.read((tx) => predecessorFacts(tx, owner)),
    /** Record a purpose-specific decision from the authenticated owner boundary. */
    recordBaselineDecision(input: BaselineApproval) {
      return writeRun(store, supervisor, input.owner.runId, (tx) => {
        verifyDecision(tx, input);
        tx.expect("baseline", [input.owner.runId, input.owner.planRef], null);
        uniqueEvidence(
          tx,
          "baseline-owner-decision",
          input.authority.proofId,
          input,
        );
      });
    },
    approveBaseline(input: BaselineApproval) {
      return writeRun(store, supervisor, input.owner.runId, (tx) => {
        const { owner, approvalId, completedCards, authority } = input;
        const run = verifyDecision(tx, input);
        tx.expect("baseline-owner-decision", [authority.proofId], input);
        const decision = {
          kind: "approved-baseline",
          approvalId,
          completedCards,
        } as const;
        const row = { decision, approval: input } satisfies RecordedBaseline;
        uniqueEvidence(tx, "baseline-approval", approvalId, row);
        tx.insert("baseline", [owner.runId, owner.planRef], row);
        runEvent(
          tx,
          owner,
          `baseline:${approvalId}`,
          "replacement-baseline-approved",
          decision,
        );
        bump(tx, run);
      });
    },
  };
}
