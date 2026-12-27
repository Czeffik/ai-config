import {
  readSubject,
  sameReviewedSubject,
  type Subject,
  type SubjectLookup,
} from "./subject.js";
import {
  readSchedule,
  checkedSubject,
  type Schedule,
  type ScheduleLookup,
} from "./schedule.js";
import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import { checkAttemptsByRecipe, machineReceipt } from "../evidence.js";
import { commitIntent, reviewEvidence } from "../operations.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
import {
  correction,
  earlierCorrections,
  type CorrectionLookup,
} from "./correction-binding.js";
import { readContributors, type ContributorLookup } from "./contributors.js";
import { commitProof, type CommitProof } from "./links.js";
import { type CodeReviewLookup } from "./review-binding.js";
import {
  deliveryLink,
  type IntegrationLookup,
  validateDeliveryChain,
  workerEffect,
} from "./authorization.js";
const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  phase: z.literal("reviewed"),
  observedHead: gitObject,
  links: z.array(deliveryLink),
  workerEffects: z.array(workerEffect),
  integrationId: id,
  intent: commitIntent,
  checkReceipts: z.array(machineReceipt),
  attempts: checkAttemptsByRecipe,
  review: reviewEvidence,
  correction,
  eventId: id,
});
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type Input = z.infer<typeof command>;
export type CardCommitIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: State;
    subject: Subject;
    proof: CommitProof;
    schedule: Schedule;
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS the full plan, current chain, phase and exact worker exit/Git state. Verify
 * check provenance and passing F7a review bound to the exact run/card/tree. For a
 * correction, compare complete attempt history, reject missing correction metadata,
 * and verify the recorded F7a recheck for review findings, or the failed check for
 * a check-triggered correction, against the exact corrected tree. Both require fresh
 * checks and independent review; then record this durable intent and event before any commit effect. */
export interface CardCommitPort
  extends
    ScheduleLookup,
    SubjectLookup,
    ContributorLookup,
    CodeReviewLookup,
    IntegrationLookup,
    CorrectionLookup {
  correctionRecheck?(id: string): unknown;
  apply(
    intent: CardCommitIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export function decideCardCommit(
  raw: unknown,
  port: Omit<CardCommitPort, "apply">,
) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const state = c.state as State;
  if (!state || typeof state !== "object" || !Array.isArray(state.history))
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const active = state.history.at(-1);
  if (
    !active ||
    evaluatePlanAuthorization({
      state,
      digest: c.digest,
      planRef: c.planRef,
      operator: c.operator,
      repository: state.repository,
      head: active.head,
    }).kind !== "eligible" ||
    !active.review ||
    !active.approval ||
    c.authority.actor !== c.operator
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const intent = c.intent;
  const priorCards = c.links.map((link) => link.cardId);
  const schedule = readSchedule(
    port,
    state.runId,
    c,
    active.plan.cards,
    priorCards,
  );
  if (
    !schedule ||
    !checkedSubject(schedule, active.plan.cards, priorCards, intent.cardId)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const contributors = readContributors(
    port,
    state.runId,
    c.planRef,
    active.plan.cards.map((card: { id: string }) => card.id),
  );
  if (!contributors || intent.parent !== c.observedHead)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const link = {
    id: c.integrationId,
    runId: intent.runId,
    planRef: intent.planRef,
    cardId: intent.cardId,
    parent: intent.parent,
    commit: intent.commit,
    candidate: intent.tree,
    checkBindings: [...intent.checkReceipts],
    checkReceipts: c.checkReceipts,
    attempts: c.attempts,
    review: c.review,
  };
  const proof = commitProof.safeParse({
    link,
    intent,
    contributors,
    codeReview: port.codeReview(c.review.id),
    correction: c.correction,
    earlierCorrections: earlierCorrections(
      port,
      intent,
      contributors
        .filter(
          (entry) =>
            entry.cardId === intent.cardId &&
            entry.role === "correction" &&
            entry.attemptId !== c.correction?.correctionAttemptId,
        )
        .map((entry) => entry.attemptId),
    ),
    reservation: c.correction
      ? port.correctionReservation?.(c.correction.correctionAttemptId)
      : null,
    recheck: c.correction?.recheckReceiptId
      ? port.correctionRecheck?.(c.correction.recheckReceiptId)
      : null,
  });
  const subject = readSubject(port, state.runId, c.planRef, c.phase);
  if (
    !proof.success ||
    !subject ||
    // A passing recheck can retire the trigger while its exact correction
    // remains bound to the reviewed subject and commit proof.
    (schedule.corrections.includes(intent.cardId) && c.correction === null) ||
    !sameReviewedSubject(
      subject,
      proof.data.codeReview,
      c.correction?.correctionAttemptId ?? null,
    ) ||
    !validateDeliveryChain(
      active,
      state.runId,
      c.planRef,
      c.links,
      port,
      proof.data,
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const { digest: _digest, ...rest } = c;
  const authorized: CardCommitIntent = freeze({
    ...rest,
    proof: proof.data,
    subject,
    schedule,
    state: structuredClone(state),
    planReviewId: active.review.receiptId,
    approvalProofId: active.approval.proofId,
  });
  return freeze({ kind: "eligible" as const, intent: authorized });
}

export async function prepareCardCommit(raw: unknown, port: CardCommitPort) {
  const decision = decideCardCommit(raw, port);
  if (decision.kind !== "eligible") return decision;
  const c = decision.intent;
  const result = await port.apply(c);
  return result.kind === "recorded"
    ? freeze({
        kind: "prepared" as const,
        planRef: c.planRef,
        eventId: c.eventId,
        evidenceIds: [
          ...c.intent.checkReceipts.map((binding) => binding.receiptId),
          c.review.id,
        ],
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}
