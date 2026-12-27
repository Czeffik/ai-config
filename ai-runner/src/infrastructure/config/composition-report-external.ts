import type {
  Identity,
  Observation,
  UsageRecord,
} from "../../domain/usage/accounting.js";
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

export function externalReportRows(
  team: ReturnType<typeof projectTeamUsageWithRows>,
  owners: ReadonlyMap<string, ExternalOwner>,
  runDuration: number | null,
) {
  const observations = new Map(
    team.external.map((row) => [row.segmentId, row]),
  );
  return team.declaredExternal.flatMap((row) => {
    const owner = owners.get(row.segmentId);
    if (!owner || !row.approvedRef || row.category === "execution") return [];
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
    const seen = observations.get(row.segmentId);
    const observation: Observation | null =
      seen &&
      seen.assignmentId === owner.assignmentId &&
      seen.sourceKind === owner.sourceKind &&
      seen.sourceDigest === owner.sourceDigest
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
            chargeUsd:
              seen.verifiedPricingSource === null ? null : seen.chargeUsd,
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
    return [
      {
        expected: { identity, sessionId: row.sessionId },
        observation,
        record,
      },
    ];
  });
}
