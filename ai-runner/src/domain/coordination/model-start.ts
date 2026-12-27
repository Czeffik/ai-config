import type { ApprovedProfile } from "../contracts.js";
import {
  recordEffect,
  type EffectIntent,
  type EffectPort,
  type EffectSlot,
} from "./effects.js";
import { same, snapshot, type Owner } from "./identity.js";
import type { OrdinaryRun } from "./ordinary-checks.js";

type ModelStartCommand = Extract<
  Parameters<typeof recordEffect>[0],
  { kind: "start" }
>;
type ModelStartFacts = NonNullable<Parameters<typeof recordEffect>[1]>;

export type ModelStartClassification = Readonly<{
  owner: Owner;
  profile: Pick<ApprovedProfile, "id" | "version">;
  version: number;
  slot: EffectSlot;
}>;

export interface OrdinaryModelStartLookup {
  /** Read the approved profile identity and held slot together at the current run version.
   * Resolve the profile from trusted custody, including for old assignments without a version. */
  currentOrdinaryModelStart(
    owner: Owner,
    attemptId: string,
  ): ModelStartClassification | null;
}

export interface OrdinaryModelStartPort {
  /** Compare the verified classification again in the same guard that applies
   * the effect intent. Persist the ordinary effect intent in its existing shape. */
  applyClassifiedStart(
    intent: EffectIntent,
    classification: ModelStartClassification,
  ): ReturnType<EffectPort["apply"]>;
}

function validateOrdinaryModelStart(
  command: ModelStartCommand,
  facts: ModelStartFacts | null,
) {
  const { owner, target } = command.reservation;
  if (
    command.kind !== "start" ||
    target.kind !== "model" ||
    target.assignment.role === "conflict-resolution" ||
    target.assignment.scope.kind === "sync" ||
    target.sync ||
    target.stageReview ||
    target.conflictPacket ||
    target.conflictChain ||
    target.conflictRecovery ||
    !facts?.slot ||
    command.expectedVersion !== facts.version ||
    !same(command.reservation, facts.reservation) ||
    !same(facts.reservation, facts.slot.reservation) ||
    facts.state !== facts.slot.state
  )
    return null;
  return { owner, assignment: target.assignment, slot: facts.slot, facts };
}

function matchesObservedProfile(
  run: OrdinaryRun | undefined,
  classification: ModelStartClassification,
) {
  if (!run) return true;
  const { owner, profile, version } = classification;
  const active = run.state.history.at(-1);
  return (
    run.version === version &&
    run.state.runId === owner.runId &&
    run.state.repository === owner.repository &&
    active?.ref === owner.planRef &&
    active.profile.id === profile.id &&
    active.profile.version === profile.version
  );
}

/** Separate entry point for classified ordinary starts. Composition supplies the
 * independent lookup and an effect port that compares the current run and slot
 * under the write guard. A model dispatch still requires its own authority. */
export async function recordOrdinaryModelStart(
  command: ModelStartCommand,
  facts: ModelStartFacts | null,
  port: OrdinaryModelStartPort,
  source?: OrdinaryModelStartLookup,
) {
  const input = validateOrdinaryModelStart(command, facts);
  const classification =
    input &&
    source?.currentOrdinaryModelStart(input.owner, input.assignment.attemptId);
  const profile = classification?.profile;
  if (
    !input ||
    !classification ||
    !profile ||
    !same(classification.owner, input.owner) ||
    profile.id !== input.assignment.profileId ||
    classification.version !== command.expectedVersion ||
    !same(classification.slot, input.slot) ||
    !matchesObservedProfile(input.facts.ordinaryCheck?.run, classification) ||
    (profile.version !== 1 && profile.version !== 2)
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "model-start-classification-unverified" as const,
    });

  if (profile.version === 2)
    return snapshot({
      kind: "rejected" as const,
      reason: "jvm-model-start-unqualified" as const,
    });

  const verified = snapshot(classification);
  return recordEffect(command, input.facts, {
    apply: (intent) => port.applyClassifiedStart(intent, verified),
  });
}
