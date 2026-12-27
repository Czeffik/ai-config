import { z } from "zod";
import { freeze } from "../contracts.js";
import {
  card,
  selectWork,
  workerEffect,
  workersAdmissible,
} from "./selection.js";
import {
  decideReview,
  type ReviewReservationPort,
} from "./review-reservation.js";
import { decideCardCommit, type CardCommitPort } from "./evidence.js";
import {
  decideStageVerification,
  type StageVerificationPort,
} from "./stage.js";
export { selectWork };
const id = z.string().refine((value) => value.trim().length > 0);
const command = z.strictObject({
  runId: id,
  planRef: id,
  reviewedPlanRef: id,
  approvedPlanRef: id,
  owner: id,
  observedOwner: id,
  expectedHead: id,
  observedHead: id,
  uncertain: z.boolean(),
  phase: z.enum([
    "implementing",
    "fixing",
    "checked",
    "reviewed",
    "verified",
    "ready",
    "accepted",
  ]),
  cards: z.array(card),
  workerEffects: z.array(workerEffect).default([]),
  corrections: z.array(id).optional(),
});
type Proposal =
  | {
      kind: "review";
      command: unknown;
      facts: Omit<ReviewReservationPort, "apply">;
    }
  | { kind: "commit"; command: unknown; facts: Omit<CardCommitPort, "apply"> }
  | {
      kind: "stage";
      command: unknown;
      facts: Omit<StageVerificationPort, "apply">;
    };

/** Reuse the full command checks. Preview cannot reserve an attempt, prepare
 * a commit, or verify a stage. Execution repeats the decision against fresh facts. */
function eligibleProposal(c: z.infer<typeof command>, proposal?: Proposal) {
  if (!proposal?.facts) return false;
  const result =
    proposal.kind === "review"
      ? decideReview(proposal.command, proposal.facts)
      : proposal.kind === "commit"
        ? decideCardCommit(proposal.command, proposal.facts)
        : proposal.kind === "stage"
          ? decideStageVerification(proposal.command, proposal.facts)
          : null;
  if (result?.kind !== "eligible") return false;
  const { state, operator, planRef, phase, observedHead, links, schedule } =
    result.intent;
  const active = state.history.at(-1);
  return (
    !!active &&
    state.runId === c.runId &&
    operator === c.owner &&
    planRef === c.planRef &&
    observedHead === c.observedHead &&
    phase === c.phase &&
    JSON.stringify(schedule.workerEffects) ===
      JSON.stringify(c.workerEffects) &&
    (!c.corrections ||
      JSON.stringify(schedule.corrections) === JSON.stringify(c.corrections)) &&
    c.cards.length === active.plan.cards.length &&
    active.plan.cards.every((card) =>
      c.cards.some(
        (item) =>
          item.id === card.id &&
          item.blocked === schedule.blockedCards.includes(card.id) &&
          item.recorded === links.some((link) => link.cardId === card.id) &&
          item.definesContract === (card.definesContract ?? false) &&
          JSON.stringify(item.dependsOn) === JSON.stringify(card.dependsOn) &&
          JSON.stringify(item.editConflicts ?? []) ===
            JSON.stringify(card.editConflicts ?? []),
      ),
    )
  );
}

export function selectAction(raw: unknown, proposal?: Proposal) {
  const input = validateActionInput(raw);
  if (input.kind === "rejected") return input;
  const { c } = input;
  if (c.phase === "checked" || c.phase === "reviewed") {
    if (!eligibleProposal(c, proposal))
      return freeze({
        kind: "rejected" as const,
        reason: "invalid-state" as const,
      });
    return c.phase === "checked"
      ? freeze({ kind: "review" as const })
      : freeze({ kind: "record" as const });
  }
  if (c.phase === "verified") return freeze({ kind: "ready" as const });
  if (c.phase === "ready")
    return freeze({
      kind: "wait" as const,
      reason: "human-acceptance" as const,
    });
  if (c.phase === "accepted") return freeze({ kind: "finished" as const });
  return selectWork(c);
}

function validateActionInput(raw: unknown) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  if (
    c.planRef !== c.reviewedPlanRef ||
    c.planRef !== c.approvedPlanRef ||
    c.owner !== c.observedOwner ||
    c.expectedHead !== c.observedHead ||
    !workersAdmissible(c.cards, c.workerEffects) ||
    c.uncertain
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, c };
}
