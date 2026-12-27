import {
  readSchedule,
  checkedSubject,
  type Schedule,
  type ScheduleLookup,
} from "./schedule.js";
import {
  readSubject,
  sameReviewedSubject,
  type Subject,
  type SubjectLookup,
} from "./subject.js";
import { z } from "zod";
import { checkRecipeId, freeze, type DeepReadonly } from "../contracts.js";
import {
  checkAttemptsByRecipe,
  checksEvidenceComplete,
  machineReceipt,
} from "../evidence.js";
import { reviewEvidence } from "../operations.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
import {
  readContributors,
  includesAuthors,
  type ContributorLookup,
  type Contributor,
} from "./contributors.js";
import {
  passingCodeReview,
  reviewReceipt,
  type CodeReviewLookup,
} from "./review-binding.js";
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
  observedTree: gitObject,
  observedRef: id,
  clean: z.boolean(),
  candidate: gitObject,
  links: z.array(deliveryLink),
  workerEffects: z.array(workerEffect),
  checkBindings: z.array(
    z.strictObject({ recipeId: checkRecipeId, receiptId: id }),
  ),
  checkReceipts: z.array(machineReceipt),
  attempts: checkAttemptsByRecipe,
  review: reviewEvidence,
  verificationId: id,
  eventId: id,
});
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type Input = z.infer<typeof command>;
export type StageVerificationIntent = DeepReadonly<
  Omit<Input, "digest" | "state"> & {
    state: State;
    subject: Subject;
    schedule: Schedule;
    contributors: Contributor[];
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS the full plan, chain, worker state, phase and Git observations. Verify trusted
 * check provenance and passing F7a review bound to the exact run, stage and tree;
 * atomically record the verification and event, never synthesize check/review receipts. */
export interface StageVerificationPort
  extends
    SubjectLookup,
    ScheduleLookup,
    CodeReviewLookup,
    IntegrationLookup,
    ContributorLookup {
  apply(
    intent: StageVerificationIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export function decideStageVerification(
  raw: unknown,
  port: Omit<StageVerificationPort, "apply">,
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
    c.authority.actor !== c.operator ||
    c.workerEffects.length !== 0
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const chain = validateDeliveryChain(
    active,
    state.runId,
    c.planRef,
    c.links,
    port,
  );
  if (
    !chain ||
    chain.head !== c.observedHead ||
    !c.clean ||
    c.observedRef !== active.profile.target.branch ||
    c.review.reviewedRef !== c.observedRef ||
    c.observedTree !== c.candidate ||
    c.links.at(-1)?.candidate !== c.observedTree ||
    chain.cards.length !== active.plan.cards.length ||
    !checksEvidenceComplete(
      active.profile,
      { scope: "stage" },
      c.checkBindings,
      c.checkReceipts,
      {
        runId: state.runId,
        planRef: c.planRef,
        candidate: c.candidate,
        attempts: c.attempts,
      },
    )
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const schedule = readSchedule(
    port,
    state.runId,
    c,
    active.plan.cards,
    chain.cards,
  );
  if (
    !schedule ||
    !checkedSubject(schedule, active.plan.cards, chain.cards, null)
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
  const subject = readSubject(port, state.runId, c.planRef, c.phase);
  const stored = reviewReceipt.safeParse(port.codeReview(c.review.id));
  const receipts = [
    c.review.id,
    c.verificationId,
    ...c.checkReceipts.map((check) => check.id),
  ];
  const attempts = [
    c.review.attemptId,
    ...c.checkReceipts.map((check) => check.attemptId),
  ];
  if (
    !contributors ||
    !stored.success ||
    !subject ||
    !sameReviewedSubject(subject, stored.data, null) ||
    new Set(receipts).size !== receipts.length ||
    receipts.some((id) => chain.receipts.includes(id)) ||
    new Set(attempts).size !== attempts.length ||
    attempts.some((id) => chain.attempts.includes(id)) ||
    !passingCodeReview(stored.data, {
      runId: state.runId,
      planRef: c.planRef,
      cardId: null,
      head: chain.head,
      candidate: c.candidate,
      review: c.review,
      checkReceipts: c.checkReceipts,
      contributors,
    }) ||
    !includesAuthors(contributors, chain.authors)
  )
    return freeze({
      kind: "rejected" as const,
      reason: "reviewer-not-independent" as const,
    });
  const { digest: _digest, ...rest } = c;
  const authorized: StageVerificationIntent = freeze({
    ...rest,
    state: structuredClone(state),
    contributors,
    subject,
    schedule,
    planReviewId: active.review.receiptId,
    approvalProofId: active.approval.proofId,
  });
  return freeze({ kind: "eligible" as const, intent: authorized });
}

export async function verifyStage(raw: unknown, port: StageVerificationPort) {
  const decision = decideStageVerification(raw, port);
  if (decision.kind !== "eligible") return decision;
  const c = decision.intent;
  const result = await port.apply(c);
  return result.kind === "recorded"
    ? freeze({
        kind: "verified" as const,
        planRef: c.planRef,
        verificationId: c.verificationId,
        evidenceIds: [
          ...c.checkBindings.map((binding) => binding.receiptId),
          c.review.id,
        ],
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}
