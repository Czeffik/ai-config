import type { ReviewObservation } from "./observations.js";

export type Origin = Readonly<{
  id: string;
  reportId: string;
  round: number;
  ordinal: number;
  finding: ReviewObservation["findings"][number];
}>;
type RoundSource = Readonly<{
  scope: Readonly<{
    runId: string;
    milestone: string;
    artifact: "plan" | "code";
  }>;
  round: number;
}>;
function refuse() {
  return Object.freeze({
    kind: "refused" as const,
    reason: "conflicting-finding-alias" as const,
  });
}
function findingOrigin(
  { scope, round }: RoundSource,
  finding: ReviewObservation["findings"][number],
  index: number,
): Origin {
  const ordinal = index + 1;
  const source = JSON.stringify([
    scope.runId,
    scope.milestone,
    scope.artifact,
    round,
    ordinal,
  ]);
  return {
    id: `finding:${source}`,
    reportId: `report:${source}`,
    round,
    ordinal,
    finding,
  };
}

function claimedAliases(origin: Origin) {
  return [origin.id, origin.finding.id, origin.finding.duplicateKey].filter(
    (alias): alias is string => alias !== undefined,
  );
}

export function indexAliases(origins: readonly Origin[]) {
  const aliases = new Map<string, Origin>();
  for (const origin of origins) {
    for (const alias of claimedAliases(origin)) {
      const bound = aliases.get(alias);
      if (bound && bound.id !== origin.id) return refuse();
      if (!bound) aliases.set(alias, origin);
    }
  }
  return { kind: "indexed" as const, aliases };
}

export function reportKey(finding: Origin["finding"]) {
  const { id: _id, duplicateKey: _duplicateKey, ...report } = finding;
  return JSON.stringify(
    Object.entries(report).sort(([a], [b]) => a.localeCompare(b)),
  );
}

function contradicts(first: Origin, next: Origin) {
  return (
    first.finding.priority !== next.finding.priority ||
    (first.round === next.round &&
      (first.finding.issue !== next.finding.issue ||
        first.finding.fix !== next.finding.fix)) ||
    (["severity", "kind", "milestone", "rule"] as const).some(
      (key) =>
        first.finding[key] !== undefined &&
        next.finding[key] !== undefined &&
        first.finding[key] !== next.finding[key],
    )
  );
}

export function assignFindings(
  packet: RoundSource,
  prior: readonly Origin[],
  findings: ReviewObservation["findings"],
) {
  const indexed = indexAliases(prior);
  if (indexed.kind === "refused") return indexed;
  const { aliases } = indexed;
  const reports = new Map(
    prior.map((origin) => [reportKey(origin.finding), origin]),
  );
  const byId = new Map<string, Origin[]>();
  for (const origin of prior) {
    const same = byId.get(origin.id) ?? [];
    same.push(origin);
    byId.set(origin.id, same);
  }
  const origins: Origin[] = [];
  for (const [index, finding] of findings.entries()) {
    const origin = findingOrigin(packet, finding, index);
    const duplicate = reports.get(reportKey(finding));
    const matches = [
      ...claimedAliases(origin).map((alias) => aliases.get(alias)),
      duplicate,
    ].filter((match): match is Origin => match !== undefined);
    const match = matches[0];
    if (
      matches.some((bound) => bound.id !== match?.id) ||
      (match && byId.get(match.id)?.some((bound) => contradicts(bound, origin)))
    )
      return refuse();
    if (
      [finding.id, finding.duplicateKey].some(
        (alias) =>
          alias?.startsWith("report:") ||
          (alias?.startsWith("finding:") && !aliases.has(alias)),
      )
    )
      return refuse();
    const assigned = match ? { ...origin, id: match.id } : origin;
    origins.push(assigned);
    const same = byId.get(assigned.id) ?? [];
    same.push(assigned);
    byId.set(assigned.id, same);
    for (const alias of claimedAliases(assigned))
      if (!aliases.has(alias)) aliases.set(alias, assigned);
    reports.set(reportKey(finding), assigned);
  }
  return { kind: "assigned" as const, origins };
}
