import { readFileSync } from "node:fs";
import type { CheckRecord } from "../../../src/domain/conflicts/checks.js";
import type { OrdinaryCheckSubject } from "../../../src/domain/coordination/ordinary-checks.js";
import type { ReportSnapshot } from "../../../src/interfaces/reports/private-report.js";

type Record = CheckRecord<OrdinaryCheckSubject>;
type Captured = Readonly<{
  sourceCommit: string;
  sourceTree: string;
  harness: { probes: readonly unknown[] };
  observations: readonly Readonly<{
    attempt: Record["attempt"];
    execution: Record["execution"];
    probe: unknown;
    cleanup: "confirmed";
  }>[];
}>;
const bytes = readFileSync(new URL("./f6-observations.json", import.meta.url));
export const capture = JSON.parse(bytes.toString("utf8")) as Captured;
const [failed, passed] = capture.observations;
const stored = (observation: NonNullable<typeof failed>) => ({
  probe: observation.probe,
  record: {
    attempt: observation.attempt,
    execution: observation.execution,
    recordedVersion: observation.execution.observedVersion + 1,
  },
});

export function checkedDefect() {
  const before = stored(failed!);
  const after = stored(passed!);
  const findingId = "incorrect-refund";
  const { owner, origin } = after.record.attempt.subject;
  return {
    findingId,
    sourceReviewId: "review-refund",
    scenario: capture.harness.probes[0],
    before,
    after,
    recheck: {
      kind: "correction-recheck",
      id: "receipt-recheck-refund",
      runId: owner.runId,
      planRef: owner.planRef,
      cardId: origin?.cardId,
      attemptId: origin?.attemptId,
      originalTree: before.record.attempt.subject.tree,
      candidate: after.record.attempt.subject.tree,
      requiredFindingIds: [findingId],
      outcome: "passed",
    },
  };
}

export function reproductionReader(evidence = checkedDefect()) {
  const receipt = evidence.before.record.execution.receipt;
  return {
    findingReproduction: () => ({
      runId: receipt.runId,
      planRef: receipt.planRef,
      cardId: receipt.scope === "card" ? receipt.cardId : null,
      findingId: evidence.findingId,
      sourceReviewId: evidence.sourceReviewId,
      recheckId: evidence.recheck.id,
      before: { receipt, probe: evidence.before.probe },
      after: {
        receipt: evidence.after.record.execution.receipt,
        probe: evidence.after.probe,
      },
      scenario: evidence.scenario,
    }),
  };
}

export function reportSnapshot(
  prevention: unknown[],
  includeUsage = true,
): ReportSnapshot {
  const { owner, origin } = passed!.attempt.subject;
  const identities = [
    {
      role: "implementer" as const,
      attemptId: failed!.attempt.subject.origin!.attemptId,
      cost: "1.25",
    },
    { role: "reviewer" as const, attemptId: "review-attempt", cost: "0.75" },
    { role: "correction" as const, attemptId: origin!.attemptId, cost: "0.7" },
    {
      role: "reviewer" as const,
      attemptId: "fresh-review-attempt",
      cost: "0.3",
    },
  ].map(({ role, attemptId, cost }) => ({
    identity: {
      runId: owner.runId,
      approvedRef: owner.planRef,
      scope: "card" as const,
      scopeId: origin!.cardId,
      role,
      assignmentId: `assignment-${attemptId}`,
      attemptId,
    },
    sessionId: `session-${attemptId}`,
    cost,
  }));
  const expected = identities.map(({ identity, sessionId }) => ({
    identity: { ...identity, segmentId: "segment-1" },
    sessionId,
  }));
  const observations = expected.map(({ identity }, index) => ({
    identity,
    receiptId: `metered-${identity.attemptId}`,
    mode: "incremental" as const,
    epoch: "local",
    sequence: 0,
    input: 20,
    cachedInput: null,
    output: 5,
    reasoning: null,
    context: null,
    chargeUsd: identities[index]!.cost,
  }));
  const review = identities[1]!.identity;
  return {
    expected,
    observations: includeUsage
      ? [...observations, observations[0]!]
      : observations.slice(1),
    attempts: identities.map(({ identity, sessionId }, index) => ({
      identity,
      sessionId,
      result: "completed",
      retry: false,
      followUpTo: index ? identities[index - 1]!.identity.attemptId : null,
    })),
    reviews: [
      {
        identity: review,
        facts: {
          firstPass: "blocked",
          corrections: 1,
          confirmed: ["incorrect-refund"],
          rejected: [],
          escaped: [],
          roleUsage: [],
          prevention,
        },
      },
    ],
    records: [],
    historical: [],
  };
}
