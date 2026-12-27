import { z } from "zod";
import { freeze, relativePath } from "../../domain/contracts.js";
import {
  conflictChainCurrent,
  type ConflictChainLookup,
  type ConflictChainObservation,
} from "../../domain/conflicts/chain.js";
import type { decideSyncPreview } from "../../domain/conflicts/sync.js";
import {
  validEffectReservation,
  type decideEffect,
  type EffectReservation,
  type EffectSlot,
} from "../../domain/coordination/effects.js";
import {
  gitObject,
  id,
  same,
  sameOwner,
  snapshot,
  syncBindingMatches,
  type SyncBinding,
} from "../../domain/coordination/identity.js";
import { pathsWithinScope } from "../../domain/coordination/worktrees.js";
import {
  conflictPacket,
  type ConflictPacket,
} from "../../domain/operations.js";
import {
  readConflictClarifications,
  type ReadConflictDecisions,
} from "./decision-context.js";
export type {
  ConflictDecisionSubject,
  ReadConflictDecisions,
} from "./decision-context.js";

const skill = "resolve-conflict";
const skillPath = `skills/${skill}/SKILL.md` as const;
const bindingId = z.string().min(1);
const binding = z.strictObject({
  planRef: bindingId,
  previewId: bindingId,
  assignmentId: bindingId,
  attemptId: bindingId,
  base: gitObject,
  taskHead: gitObject,
  mainTip: gitObject,
});
const resultFields = {
  version: z.literal(1),
  source: z.literal(skill),
  binding,
  rationale: id,
  mainCommits: z.array(gitObject),
};
const edit = z.discriminatedUnion("operation", [
  z.strictObject({
    path: relativePath,
    operation: z.literal("replace"),
    content: z.string(),
  }),
  z.strictObject({ path: relativePath, operation: z.literal("delete") }),
]);
const roleResult = z.discriminatedUnion("kind", [
  z.strictObject({
    ...resultFields,
    kind: z.literal("proposal"),
    compatibility: z.literal("compatible"),
    edits: z.array(edit).min(1),
  }),
  z.strictObject({
    ...resultFields,
    kind: z.literal("question"),
    reason: z.enum(["incompatible-business-rules", "insufficient-evidence"]),
    question: id,
    consequence: id,
    recommendation: id,
  }),
]);

const roleResponse = z.strictObject({ result: roleResult });
export const conflictRoleOutputSchema = freeze(z.toJSONSchema(roleResponse));

type ConflictEntry =
  ReturnType<typeof decideSyncPreview> | ReturnType<typeof decideEffect>;
type MainCommit = Readonly<{ commit: string; summary: string }>;
type ReadProcedure = (path: typeof skillPath) => Promise<string>;

function sameList(expected: readonly unknown[], received: unknown) {
  return (
    Array.isArray(received) &&
    expected.length === received.length &&
    same(expected, received)
  );
}

/** Derive the role envelope from an F8a reservation and its exact observed packet. */
function validateConflictEnvelope(
  reservation: EffectReservation,
  observed: unknown,
) {
  const { owner, target } = reservation;
  if (
    target.kind !== "model" ||
    target.assignment.role !== "conflict-resolution" ||
    !validEffectReservation(reservation)
  )
    return null;
  const { assignment, sync } = target;
  const parsed = conflictPacket.safeParse(observed);
  if (
    !sync ||
    !parsed.success ||
    !same(parsed.data, observed) ||
    !same(parsed.data, target.conflictPacket)
  )
    return null;
  const packet = parsed.data;
  if (
    owner.repository !== sync.repository ||
    owner.planRef !== packet.planRef ||
    !sameOwner(owner, assignment.worktree) ||
    assignment.worktree.attemptId !== assignment.attemptId ||
    assignment.worktree.generation !== assignment.generation ||
    assignment.scope.kind !== "sync" ||
    assignment.scope.previewId !== sync.previewId ||
    assignment.input !== packet.taskHead ||
    assignment.worktree.head !== packet.taskHead ||
    sync.taskHead !== packet.taskHead ||
    sync.mainTip !== packet.mainTip ||
    !sameList(packet.scope, assignment.files)
  )
    return null;
  const wireBinding = binding.safeParse({
    planRef: packet.planRef,
    previewId: sync.previewId,
    assignmentId: assignment.id,
    attemptId: assignment.attemptId,
    base: packet.base,
    taskHead: packet.taskHead,
    mainTip: packet.mainTip,
  });
  const files = [...new Set(packet.hunks.map(({ path }) => path))];
  if (!wireBinding.success || !pathsWithinScope(packet.scope, files))
    return null;
  return freeze({
    owner: { ...owner },
    sync: { ...sync },
    targetHistory: packet.targetHistory,
    input: {
      version: packet.version,
      binding: wireBinding.data,
      intent: packet.intent,
      approvedScope: packet.scope,
      files,
      hunks: packet.hunks,
    },
  });
}

function validateMainHistory(
  history: readonly MainCommit[],
  expectedCommits: readonly string[],
) {
  try {
    if (!Array.isArray(history) || history.length !== expectedCommits.length)
      return null;
    const snapshot: MainCommit[] = [];
    for (const [index, commit] of expectedCommits.entries()) {
      const entry = history[index];
      if (!entry || entry.commit !== commit) return null;
      const { summary } = entry;
      if (!id.safeParse(summary).success) return null;
      snapshot.push({ commit, summary });
    }
    return freeze(snapshot);
  } catch {
    return null;
  }
}

async function readInstructions(read: ReadProcedure) {
  try {
    const source = await read(skillPath);
    const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source);
    if (!header) return null;
    const fields = header[1]!.split(/\r?\n/);
    if (
      !fields.includes(`name: ${skill}`) ||
      !fields.includes("disable-model-invocation: true")
    )
      return null;
    return source.slice(header[0].length).trim() || null;
  } catch {
    return null;
  }
}

/** Prepare data for the caller that owns the durable F8a start. Only that caller
 * can claim the effect and launch a model using the profile's reservations. */
export async function prepareConflictRole(
  decision: ConflictEntry,
  mainHistory: readonly MainCommit[],
  read: ReadProcedure,
  readDecisions: ReadConflictDecisions,
) {
  const validated = validateConflictInput(decision, mainHistory);
  if (validated.kind !== "valid") return validated;
  const {
    reservation,
    target,
    subject: { owner, sync, input: envelope },
    active,
    approval,
    verifiedHistory,
    version,
  } = validated;

  const { files } = envelope;
  const affectedCards = active.plan.cards.flatMap(
    ({ id, outcome, allowedFiles }) => {
      const cardFiles = files.filter((path) =>
        pathsWithinScope(allowedFiles, [path]),
      );
      return cardFiles.length ? [{ id, outcome, files: cardFiles }] : [];
    },
  );
  const cardIds = affectedCards.map(({ id }) => id);
  const checks = active.profile.checks.filter(
    (check) => check.scope === "stage" || cardIds.includes(check.cardId),
  );
  const clarifications = await readConflictClarifications(
    readDecisions,
    freeze({
      owner,
      operator: approval.operator,
      reservationId: reservation.id,
      version,
      sync,
      base: envelope.binding.base,
      files,
      cardIds,
    }),
    approval.at,
    active.plan.cards.map(({ id }) => id),
  );
  if (!clarifications)
    return freeze({
      kind: "hold-for-owner" as const,
      reason: "decision-context-unverified" as const,
      owner,
      sync,
      files,
      question:
        "Can the applicable approved decisions for these conflict files be verified?",
    });
  const input = freeze(
    structuredClone({
      ...envelope,
      affectedCards,
      clarifications,
      limits: {
        conflictAttempts: active.profile.limits.conflictAttempts,
        timeoutSeconds: active.profile.limits.timeoutSeconds,
        outputBytes: active.profile.limits.outputBytes,
      },
      mainHistory: verifiedHistory,
      checks,
      constraints: active.plan.constraints,
      acceptance: active.plan.acceptance,
    }),
  );
  const instructions = await readInstructions(read);
  if (!instructions)
    return { kind: "rejected", reason: "procedure-unavailable" } as const;

  return freeze({
    kind: "prepared" as const,
    request: {
      reservation,
      input,
      settings: target.assignment.requested,
      access: "read-only" as const,
      outputSchema: conflictRoleOutputSchema,
      outputBytes: active.profile.limits.outputBytes,
      timeoutSeconds: active.profile.limits.timeoutSeconds,
      prompt: `${instructions}\n\n## Conflict input\n\n${JSON.stringify(input)}`,
    },
  });
}

type Request = Extract<
  Awaited<ReturnType<typeof prepareConflictRole>>,
  { kind: "prepared" }
>["request"];
/** Independently reread the active slot and F8a plan/receipt evidence for live
 * and restored completions. The trusted lookup recomputes the plan reference. */
export type CurrentConflict = Readonly<{
  slot: EffectSlot | null;
  sync: SyncBinding | null;
  packet: ConflictPacket | null;
  conflictChain: ConflictChainObservation | null;
  source: ConflictChainLookup;
}>;

function currentSubject(request: Request, current: CurrentConflict) {
  try {
    const { slot, packet, sync, conflictChain, source } = current;
    if (!slot || (slot.state !== "executing" && slot.state !== "observed"))
      return null;
    const reservation = snapshot(slot.reservation);
    if (!same(reservation, request.reservation)) return null;
    const subject = validateConflictEnvelope(reservation, packet);
    if (!subject || !syncBindingMatches(subject.sync, sync)) return null;

    const { input, targetHistory } = subject;
    const prepared = request.input;
    if (
      prepared.version !== input.version ||
      !same(input.binding, prepared.binding) ||
      prepared.intent !== input.intent ||
      !sameList(input.approvedScope, prepared.approvedScope) ||
      !sameList(input.files, prepared.files) ||
      !sameList(input.hunks, prepared.hunks) ||
      !validateMainHistory(prepared.mainHistory, targetHistory)
    )
      return null;

    const { target } = reservation;
    if (
      target.kind !== "model" ||
      !target.conflictChain ||
      !sameOwner(subject.owner, target.conflictChain.owner) ||
      !conflictChain
    )
      return null;
    const observed = snapshot(conflictChain);
    const active = observed.state.history.at(-1);
    if (
      !active ||
      active.profile.id !== target.assignment.profileId ||
      !conflictChainCurrent(
        target.conflictChain,
        subject.sync,
        observed,
        source,
      )
    )
      return null;
    return { ...subject, outputBytes: active.profile.limits.outputBytes };
  } catch {
    return null;
  }
}

/** Decode untrusted text. A proposal still needs isolated application and an
 * independent observation before it can enter F8a's resolution gate. */
export function decodeConflictRoleResult(
  request: Request,
  current: CurrentConflict,
  text: string,
) {
  const subject = currentSubject(request, current);
  if (!subject)
    return { kind: "rejected", reason: "stale-conflict-input" } as const;
  const { owner, sync, targetHistory, input, outputBytes } = subject;
  if (Buffer.byteLength(text, "utf8") > outputBytes)
    return { kind: "rejected", reason: "output-limit" } as const;

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "rejected", reason: "invalid-result" } as const;
  }
  const parsed = roleResponse.safeParse(raw);
  if (!parsed.success)
    return { kind: "rejected", reason: "invalid-result" } as const;
  const { result } = parsed.data;
  if (input.version !== result.version || !same(input.binding, result.binding))
    return { kind: "rejected", reason: "stale-conflict-input" } as const;
  const knownCommits = new Set(targetHistory);
  if (
    new Set(result.mainCommits).size !== result.mainCommits.length ||
    result.mainCommits.some((commit) => !knownCommits.has(commit))
  )
    return { kind: "rejected", reason: "unknown-main-source" } as const;
  if (result.kind === "question")
    return freeze({
      kind: "hold-for-owner" as const,
      owner,
      sync,
      question: result,
    });

  const paths = new Set(result.edits.map(({ path }) => path));
  if (
    paths.size !== result.edits.length ||
    paths.size !== input.files.length ||
    input.files.some((path) => !paths.has(path)) ||
    !pathsWithinScope(input.approvedScope, [...paths])
  )
    return { kind: "rejected", reason: "invalid-edit-scope" } as const;
  if (!result.mainCommits.length)
    return { kind: "rejected", reason: "unknown-main-source" } as const;
  return freeze({ kind: "proposal" as const, proposal: result });
}

function validateConflictInput(
  decision: ConflictEntry,
  mainHistory: readonly MainCommit[],
) {
  if (
    decision.kind !== "eligible" ||
    decision.intent.disposition !== "start" ||
    decision.intent.next !== "executing"
  )
    return { kind: "skipped" } as const;
  const { reservation, conflictChain } = decision.intent.expected;
  const { target } = reservation;
  if (
    target.kind !== "model" ||
    target.assignment.role !== "conflict-resolution"
  )
    return { kind: "skipped" } as const;

  const subject = validateConflictEnvelope(reservation, target.conflictPacket);
  const active = conflictChain?.state.history.at(-1);
  if (!subject || !active?.approval)
    return { kind: "rejected", reason: "conflict-source-unverified" } as const;
  const verifiedHistory = validateMainHistory(
    mainHistory,
    subject.targetHistory,
  );
  if (!verifiedHistory)
    return { kind: "rejected", reason: "main-history-unverified" } as const;

  return {
    kind: "valid" as const,
    reservation,
    target,
    subject,
    active,
    approval: active.approval,
    verifiedHistory,
    version: decision.intent.expected.version,
  };
}
