type ExternalObservation = Readonly<{
  at: number;
  pricingSource: string | null;
  chargeUsd: string | null;
}>;

export type ExternalClaim = Readonly<{
  runId: string;
  source: string;
  sourceKind: "client-export" | "provider-export";
  category: "planning" | "plan-review" | "coordination" | "setup" | "manual";
  sessionId: string;
  segmentId: string;
  attemptId: string;
  assignmentId: string;
  start: number;
  end: number;
  observation: ExternalObservation | null;
  locallyQuarantined?: true;
}>;

type ExecutionIdentity = Readonly<
  Pick<ExternalClaim, "sessionId" | "segmentId" | "attemptId" | "assignmentId">
>;

export type ExternalDisposition = "duplicate" | "quarantined";

function sharedSignature(claim: ExternalClaim): string | null {
  const { observation } = claim;
  if (
    !observation ||
    (claim.category !== "planning" && claim.category !== "plan-review")
  )
    return null;
  // Admission has verified each file's digest against its scoped binding.
  return JSON.stringify([
    claim.sourceKind,
    claim.source,
    claim.category,
    claim.sessionId,
    claim.attemptId,
    claim.assignmentId,
    claim.start,
    claim.end,
    observation.at,
    observation.pricingSource,
    observation.chargeUsd,
  ]);
}

/** Reconcile independently verified, normalized claims for the selected runs.
 * A duplicate keeps one existing binding. Quarantine makes disputed work unknown. */
export function reconcileExternalClaims(
  claims: readonly ExternalClaim[],
  execution: readonly ExecutionIdentity[],
): ReadonlyMap<ExternalClaim, ExternalDisposition> {
  const disposition = new Map<ExternalClaim, ExternalDisposition>();
  const bySegment = new Map<string, ExternalClaim[]>();
  const bySession = new Map<string, ExternalClaim[]>();
  for (const claim of claims) {
    const segment = bySegment.get(claim.segmentId) ?? [];
    segment.push(claim);
    bySegment.set(claim.segmentId, segment);
    const session = bySession.get(claim.sessionId) ?? [];
    session.push(claim);
    bySession.set(claim.sessionId, session);
  }

  for (const group of bySegment.values()) {
    if (group.length < 2) continue;
    const representative = group.reduce((first, claim) =>
      claim.runId < first.runId ? claim : first,
    );
    const signature = sharedSignature(representative);
    if (
      signature !== null &&
      new Set(group.map(({ runId }) => runId)).size === group.length &&
      group.every((claim) => sharedSignature(claim) === signature)
    ) {
      for (const claim of group)
        if (claim !== representative) disposition.set(claim, "duplicate");
    } else {
      for (const claim of group) disposition.set(claim, "quarantined");
    }
  }

  // Among intervals ordered by start, the prior interval with the furthest
  // end is enough to detect whether each interval overlaps another.
  for (const group of bySession.values()) {
    const intervals = group
      .filter((claim) => disposition.get(claim) !== "duplicate")
      .sort((a, b) => a.start - b.start);
    let furthest: ExternalClaim | undefined;
    for (const claim of intervals) {
      if (furthest && claim.start < furthest.end) {
        disposition.set(furthest, "quarantined");
        disposition.set(claim, "quarantined");
      }
      if (!furthest || furthest.end < claim.end) furthest = claim;
    }
  }

  const sessions = new Set(execution.map(({ sessionId }) => sessionId));
  const segments = new Set(execution.map(({ segmentId }) => segmentId));
  const attempts = new Set(execution.map(({ attemptId }) => attemptId));
  const assignments = new Set(
    execution.map(({ assignmentId }) => assignmentId),
  );
  for (const group of bySegment.values())
    if (
      group.some(
        (claim) =>
          claim.locallyQuarantined ||
          disposition.get(claim) === "quarantined" ||
          sessions.has(claim.sessionId) ||
          segments.has(claim.segmentId) ||
          attempts.has(claim.attemptId) ||
          assignments.has(claim.assignmentId),
      )
    )
      for (const claim of group) disposition.set(claim, "quarantined");
  return disposition;
}
