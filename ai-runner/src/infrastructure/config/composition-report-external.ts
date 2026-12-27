import type {
  Identity,
  Observation,
  UsageRecord,
} from "../../domain/usage/accounting.js";
import type { ExternalClaim } from "../../domain/usage/external-comparison.js";
import type {
  projectTeamUsageWithRows,
  ImportedUsage,
} from "../usage-import/local.js";

const roles: Readonly<Record<ImportedUsage["category"], Identity["role"]>> = {
  planning: "planner",
  "plan-review": "reviewer",
  coordination: "coordinator",
  setup: "setup",
  manual: "manual",
};

type ExternalOwner = Readonly<{
  assignmentId: string;
  sourceKind: ImportedUsage["sourceKind"];
  sourceDigest: string;
}>;

export function projectExternalReport(
  team: ReturnType<typeof projectTeamUsageWithRows>,
  owners: ReadonlyMap<string, ExternalOwner>,
  runDuration: number | null,
) {
  const observations = new Map(
    team.external.map((row) => [row.segmentId, row]),
  );
  const quarantined = new Set(
    team.quarantinedExternal.map(({ segmentId }) => segmentId),
  );
  const claims: ExternalClaim[] = [];
  const excluded: { identity: Identity; sessionId: string }[] = [];
  const rows: {
    expected: { identity: Identity; sessionId: string };
    observation: Observation | null;
    record: UsageRecord;
  }[] = [];
  for (const row of [...team.declaredExternal, ...team.quarantinedExternal]) {
    const owner = owners.get(row.segmentId);
    if (!owner || !row.approvedRef || row.category === "execution") continue;
    const locallyQuarantined = quarantined.has(row.segmentId);
    const seen = locallyQuarantined
      ? undefined
      : observations.get(row.segmentId);
    const admitted =
      seen &&
      seen.assignmentId === owner.assignmentId &&
      seen.sourceKind === owner.sourceKind &&
      seen.sourceDigest === owner.sourceDigest
        ? seen
        : null;
    const chargeUsd =
      admitted && admitted.verifiedPricingSource !== null
        ? admitted.chargeUsd
        : null;
    claims.push({
      runId: row.runId,
      source: row.source,
      sourceKind: owner.sourceKind,
      category: row.category,
      sessionId: row.sessionId,
      segmentId: row.segmentId,
      attemptId: row.attemptId,
      assignmentId: owner.assignmentId,
      start: row.start,
      end: row.end,
      observation: admitted
        ? {
            at: Date.parse(admitted.observedAt),
            pricingSource: admitted.verifiedPricingSource,
            chargeUsd,
          }
        : null,
      ...(locallyQuarantined ? { locallyQuarantined: true } : {}),
    });
    const identity: Identity = {
      runId: row.runId,
      approvedRef: row.approvedRef,
      scope: "planning",
      scopeId: row.approvedRef,
      role: roles[row.category],
      assignmentId: owner.assignmentId,
      attemptId: row.attemptId,
      segmentId: row.segmentId,
    };
    // Only track missing coverage. Colliding claims must stay outside the report inventory.
    if (locallyQuarantined) {
      excluded.push({ identity, sessionId: row.sessionId });
      continue;
    }
    const observation: Observation | null = admitted
      ? {
          identity,
          receiptId: JSON.stringify(["external", row.runId, row.segmentId]),
          mode: "cumulative",
          epoch: "external",
          sequence: 0,
          input: null,
          cachedInput: null,
          output: null,
          reasoning: null,
          context: null,
          chargeUsd,
        }
      : null;
    const record: UsageRecord = {
      identity,
      requested: { model: null, effort: null },
      observed: { model: null, effort: null },
      durations: {
        run: runDuration,
        role: observation ? row.end - row.start : null,
        queue: null,
        model: null,
        check: null,
        humanWait: null,
        operatorEffort: null,
      },
      tools: { read: null, write: null, execute: null, other: null },
      contextHighWater: null,
    };
    rows.push({
      expected: { identity, sessionId: row.sessionId },
      observation,
      record,
    });
  }
  return { rows, claims, quarantined: excluded };
}
