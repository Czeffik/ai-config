import { z } from "zod";
import {
  snapshot,
  same,
  sameOwner,
} from "../../domain/coordination/identity.js";
import {
  matchingCheckRecord,
  type CheckRecord,
} from "../../domain/conflicts/checks.js";
import type { OrdinaryCheckSubject } from "../../domain/coordination/ordinary-checks.js";
import { correctionRecheck } from "../../domain/delivery/correction-binding.js";
import { machineReceipt } from "../../domain/evidence.js";
import { summarizeUsage } from "../../domain/usage.js";
import {
  privateReport,
  type PrivateReportReader,
} from "../reports/private-report.js";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const reproduction = z.object({
  recipeId: z.string().min(1),
  artifact: z.string().min(1),
  expectedDigest: digest,
  expectedArtifactDigest: digest,
});
const probe = z.strictObject({
  exitCode: z.number().int().nullable(),
  outputDigest: digest.nullable(),
  passed: z.boolean(),
});

type ObservedCase = Readonly<{
  record: CheckRecord<OrdinaryCheckSubject>;
  probe: unknown;
}>;
type PreventionEvidence = Readonly<{
  findingId: string;
  sourceReviewId: string;
  /** Approved reproduction from the trusted checker manifest. */
  scenario: unknown;
  before: ObservedCase;
  after: ObservedCase;
  recheck: unknown;
}>;

const key = z.string().trim().min(1);
const probeObservation = z.strictObject({ receipt: machineReceipt, probe });
const findingCase = z.strictObject({
  runId: key,
  planRef: key,
  cardId: key,
  sourceReviewId: key,
  findingId: key,
  recheckId: key,
  before: probeObservation,
  after: probeObservation,
  scenario: reproduction,
});

export interface FindingReproductionReader {
  /** Read the verified finding, approved reproduction and both complete checker observations. */
  findingReproduction(
    key: Readonly<{
      runId: string;
      planRef: string;
      sourceReviewId: string;
      findingId: string;
    }>,
  ): unknown;
}

export function preventedDefect(
  evidence: PreventionEvidence,
  reader: FindingReproductionReader,
) {
  const input = validatePreventionInput(evidence);
  if (!input) return null;
  const { lookup, scenario, oldReceipt, newReceipt } = input;
  const stored = reader?.findingReproduction({ ...lookup });
  if (!matchesReproduction(stored, input) || !validDefectEvidence(input))
    return null;
  return snapshot({
    findingId: lookup.findingId,
    scenario: scenario.recipeId,
    before: oldReceipt.id,
    after: newReceipt.id,
    kind: "defect" as const,
  });
}

function attemptKey(identity: {
  runId: string;
  approvedRef: string;
  scope: string;
  scopeId: string;
  role: string;
  assignmentId: string;
  attemptId: string;
}) {
  const { runId, approvedRef, scope, scopeId, role, assignmentId, attemptId } =
    identity;
  return JSON.stringify([
    runId,
    approvedRef,
    scope,
    scopeId,
    role,
    assignmentId,
    attemptId,
  ]);
}

/** Reuse the private F2b report's authoritative session roster and reconciled
 * segments. Join execution costs to the same pseudonymous attempt identities. */
export async function reportRoleValue(
  selection: unknown,
  reader: PrivateReportReader,
  key: Uint8Array,
) {
  const report = await privateReport(selection, reader, key);
  if (report.kind !== "reported") return report;
  const byAttempt = new Map<string, (typeof report.segments)[number][]>();
  for (const segment of report.segments) {
    const key = attemptKey(segment.identity);
    const entries = byAttempt.get(key) ?? [];
    entries.push(segment);
    byAttempt.set(key, entries);
  }
  const attempts = report.attempts.map((attempt) => {
    const segments = byAttempt.get(attemptKey(attempt.identity)) ?? [];
    const amount = summarizeUsage({
      expectedPlanningSessions: [],
      expectedExecutionSessions: segments.map(
        ({ identity }) => identity.segmentId,
      ),
      observations: segments.map(({ identity, usage }) => ({
        sessionId: identity.segmentId,
        role: "execution",
        amountUsd: usage.chargeUsd,
      })),
    });
    return {
      ...attempt,
      chargeUsd:
        segments.length && amount.kind === "reported"
          ? amount.executionUsd
          : null,
    };
  });
  return snapshot({ ...report, attempts });
}

function validatePreventionInput(evidence: PreventionEvidence) {
  const { findingId, sourceReviewId, before, after } = evidence;
  const reproductionCase = reproduction.safeParse(evidence.scenario);
  const oldProbe = probe.safeParse(before.probe);
  const newProbe = probe.safeParse(after.probe);
  const correction = correctionRecheck.safeParse(evidence.recheck);
  const oldReceipt = before.record.execution.receipt;
  const newReceipt = after.record.execution.receipt;
  const oldSubject = before.record.attempt.subject;
  const newSubject = after.record.attempt.subject;
  if (
    !reproductionCase.success ||
    !oldProbe.success ||
    !newProbe.success ||
    !correction.success ||
    !findingId ||
    oldSubject.phase !== "ordinary-card" ||
    newSubject.phase !== "ordinary-card" ||
    oldReceipt.scope !== "card" ||
    newReceipt.scope !== "card"
  )
    return null;
  const scenario = reproductionCase.data;
  const checked = correction.data;
  const { runId, planRef } = oldSubject.owner;
  return {
    lookup: { runId, planRef, sourceReviewId, findingId },
    before,
    after,
    scenario,
    checked,
    oldReceipt,
    newReceipt,
    oldSubject,
    newSubject,
    oldProbe: oldProbe.data,
    newProbe: newProbe.data,
  };
}
type PreventionInput = NonNullable<ReturnType<typeof validatePreventionInput>>;

function matchesReproduction(
  raw: unknown,
  {
    lookup,
    checked,
    oldReceipt,
    newReceipt,
    oldProbe,
    newProbe,
    scenario,
  }: PreventionInput,
) {
  const bound = findingCase.safeParse(raw);
  return (
    bound.success &&
    same(bound.data, {
      runId: lookup.runId,
      planRef: lookup.planRef,
      cardId: oldReceipt.cardId,
      sourceReviewId: lookup.sourceReviewId,
      findingId: lookup.findingId,
      recheckId: checked.id,
      before: { receipt: oldReceipt, probe: oldProbe },
      after: { receipt: newReceipt, probe: newProbe },
      scenario,
    })
  );
}

function validDefectEvidence({
  lookup: { findingId },
  checked,
  oldSubject,
  newSubject,
  oldReceipt,
  newReceipt,
  oldProbe,
  newProbe,
  before,
  after,
  scenario,
}: PreventionInput) {
  if (
    !checked.requiredFindingIds.includes(findingId) ||
    new Set(checked.requiredFindingIds).size !==
      checked.requiredFindingIds.length ||
    checked.runId !== oldSubject.owner.runId ||
    checked.planRef !== oldSubject.owner.planRef ||
    checked.cardId !== oldReceipt.cardId ||
    checked.cardId !== newReceipt.cardId ||
    checked.originalTree !== oldSubject.tree ||
    checked.candidate !== newSubject.tree ||
    checked.attemptId !== newSubject.origin.attemptId ||
    checked.attemptId === oldSubject.origin.attemptId ||
    oldSubject.tree === newSubject.tree ||
    newSubject.generation <= oldSubject.generation ||
    !sameOwner(oldSubject.owner, newSubject.owner) ||
    !same(before.record.attempt.recipe, after.record.attempt.recipe) ||
    !same(before.record.attempt.checker, after.record.attempt.checker) ||
    oldReceipt.id === newReceipt.id ||
    oldReceipt.attemptId === newReceipt.attemptId ||
    oldReceipt.version !== 1 ||
    newReceipt.version !== 1 ||
    oldReceipt.observedExitCode !== 0 ||
    oldReceipt.passed ||
    oldReceipt.observedDigest !== null ||
    !newReceipt.passed ||
    newReceipt.recipeId !== scenario.recipeId ||
    newReceipt.assertions[1].path !== scenario.artifact ||
    newReceipt.assertions[1].digest !== scenario.expectedArtifactDigest ||
    oldProbe.passed ||
    oldProbe.exitCode !== 0 ||
    oldProbe.outputDigest === null ||
    oldProbe.outputDigest === scenario.expectedDigest ||
    !newProbe.passed ||
    newProbe.exitCode !== 0 ||
    newProbe.outputDigest !== scenario.expectedDigest ||
    before.record.recordedVersion > after.record.attempt.expectedVersion ||
    !matchingCheckRecord(
      oldSubject,
      oldReceipt,
      before.record.recordedVersion,
      before.record,
    ) ||
    !matchingCheckRecord(
      newSubject,
      newReceipt,
      after.record.recordedVersion,
      after.record,
    )
  )
    return false;
  return true;
}
