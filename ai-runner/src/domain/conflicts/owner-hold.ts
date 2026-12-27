import {
  gitObject,
  id,
  same,
  sameOwner,
  snapshot,
  validVersion,
  type Owner,
  type SyncBinding,
} from "../coordination/identity.js";

type StoppedConflict = Readonly<{
  reservationId: string;
  attemptId: string;
  observationId: string;
}>;

export type ConflictOwnerHold = Readonly<
  {
    owner: Owner;
    binding: SyncBinding;
    expectedVersion: number;
    eventId: string;
  } & (
    | {
        reason: "resolver-question";
        stop: StoppedConflict;
        question: Readonly<{
          text: string;
          consequences: string;
          recommendation: string;
        }>;
      }
    | {
        reason: "resolution-unverified";
        stop: StoppedConflict;
        question: null;
      }
    | {
        reason: "ambiguous-conflict";
        stop: null;
        question: null;
      }
  )
>;

export type ConflictHoldFacts = Readonly<{
  owner: Owner;
  version: number;
  binding: SyncBinding | null;
  phase: string;
  stop: StoppedConflict | null;
  previous: ConflictOwnerHold | null;
}>;

function isConflictHoldReplay(
  hold: ConflictOwnerHold,
  facts: ConflictHoldFacts,
) {
  const { owner, binding, stop } = hold;
  return (
    !!facts.previous &&
    same(facts.previous, hold) &&
    sameOwner(facts.owner, owner) &&
    same(facts.binding, binding) &&
    same(facts.stop, stop) &&
    facts.phase === "paused"
  );
}

function validateConflictHoldInput(
  hold: ConflictOwnerHold,
  facts: ConflictHoldFacts,
) {
  const { owner, binding, stop, question, expectedVersion, eventId } = hold;
  if (
    !sameOwner(facts.owner, owner) ||
    !same(facts.binding, binding) ||
    binding.repository !== owner.repository ||
    binding.mainRef !== "refs/heads/main" ||
    binding.mainRef === binding.taskRef ||
    !gitObject.safeParse(binding.taskHead).success ||
    !gitObject.safeParse(binding.mainTip).success ||
    !id.safeParse(binding.previewId).success ||
    !id.safeParse(eventId).success ||
    !validVersion(expectedVersion) ||
    facts.version !== expectedVersion ||
    ![
      "implementing",
      "checking",
      "checked",
      "reviewed",
      "verified",
      "ready",
      "paused",
    ].includes(facts.phase) ||
    facts.previous !== null ||
    !same(facts.stop, stop) ||
    (stop !== null &&
      Object.values(stop).some((value) => !id.safeParse(value).success)) ||
    (question !== null &&
      Object.values(question).some((value) => !id.safeParse(value).success))
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "conflict-hold-unverified" as const,
    });
  return { kind: "validated" as const, hold };
}

/** The hold never grants a replacement attempt or changes a card's questions. */
export function decideConflictOwnerHold(
  hold: ConflictOwnerHold,
  facts: ConflictHoldFacts,
) {
  if (isConflictHoldReplay(hold, facts))
    return snapshot({ kind: "duplicate" as const });
  const input = validateConflictHoldInput(hold, facts);
  if (input.kind !== "validated") return input;
  return snapshot({
    kind: "eligible" as const,
    intent: { hold: input.hold, phase: "paused" as const },
  });
}
