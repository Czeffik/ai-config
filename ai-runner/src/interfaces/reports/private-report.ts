import { createHmac } from "node:crypto";
import { z } from "zod";
import { freeze } from "../../domain/contracts.js";
import { summarizeReview } from "../../domain/review/contract.js";
import {
  aggregateUsage,
  estimateHistorical,
  reconcileSegments,
  reportComparison,
  reportExternalInventory,
  type ComparisonEvidence,
  type Identity,
  type Observation,
  type UsageRecord,
} from "../../domain/usage/accounting.js";
import {
  utcPriceDate,
  type RateSnapshot,
} from "../../domain/usage/api-equivalent.js";
import { projectApiEquivalent } from "./api-equivalent-report.js";

const role = z.enum([
  "planner",
  "coordinator",
  "setup",
  "manual",
  "implementer",
  "reviewer",
  "correction",
  "conflict-resolution",
]);
const opaqueId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/);
const attemptIdentity = z.object({
  runId: opaqueId,
  approvedRef: opaqueId,
  scope: z.enum(["card", "stage", "planning"]),
  scopeId: opaqueId,
  role,
  assignmentId: opaqueId,
  attemptId: opaqueId,
});
const segmentIdentity = attemptIdentity.extend({ segmentId: opaqueId });
const selectionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("session"),
    runId: opaqueId,
    sessionId: opaqueId,
  }),
  z.strictObject({
    kind: z.literal("card"),
    runId: opaqueId,
    cardId: opaqueId,
  }),
  z.strictObject({ kind: z.literal("role"), runId: opaqueId, role }),
  z.strictObject({ kind: z.literal("run"), runId: opaqueId }),
  z.strictObject({
    kind: z.literal("inventory"),
    runIds: z.array(opaqueId).min(1).max(1024),
  }),
]);
type Selection = Readonly<z.infer<typeof selectionSchema>>;
type Expected = Readonly<{
  identity: Identity;
  sessionId: string;
  attemptStartedAt?: string | null;
}>;
type AttemptIdentity = Omit<Identity, "segmentId">;
type Attempt = Readonly<{
  identity: AttemptIdentity;
  sessionId?: string;
  verifiedUnstarted?: true;
  result: "completed" | "failed" | "uncertain" | null;
  retry: boolean | null;
  followUpTo: string | null;
}>;
type TeamSummary = Extract<
  ReturnType<typeof reportExternalInventory>,
  { kind: "reported" }
> &
  Readonly<{ knownExecutionUsd?: string | null }>;
const amount = z
  .string()
  .regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/)
  .nullable();
const teamSummary = z.object({
  kind: z.literal("reported"),
  allInUsd: amount,
  planningUsd: amount,
  executionUsd: amount,
  knownExecutionUsd: amount.optional(),
  coordinationUsd: amount,
  setupUsd: amount,
  manualUsd: amount,
  approvalToAcceptanceUsd: amount,
});
const attemptResult = z.enum(["completed", "failed", "uncertain"]).nullable();

type CheckCorrection = Readonly<{
  identity: AttemptIdentity;
  recipeId: string;
  before: string;
  after: string;
}>;

export interface ReportSnapshot {
  readonly expected: readonly Expected[];
  readonly quarantined?: readonly Expected[];
  readonly rates?: readonly RateSnapshot[];
  readonly observations: readonly Observation[];
  readonly records: readonly UsageRecord[];
  readonly attempts: readonly Attempt[];
  readonly reviews: readonly Readonly<{
    identity: AttemptIdentity;
    facts: unknown;
  }>[];
  readonly checkCorrections?: readonly CheckCorrection[];
  readonly team?: readonly Readonly<{ runId: string; summary: TeamSummary }>[];
  readonly historical: readonly Readonly<{
    identity: Identity;
    trace: Parameters<typeof estimateHistorical>[0];
  }>[];
  readonly comparisonCoverage?: Readonly<{
    sharedRuns: readonly string[];
    quarantinedSegments: number;
  }>;
  readonly comparison?: Readonly<{
    command: Parameters<typeof reportComparison>[0];
    evidence: ComparisonEvidence;
  }>;
}
/** Supply one trusted snapshot and all declared ownership claims for its selected receipts.
 * A narrow output selection must still be able to detect conflicts beyond that selection. */
export interface PrivateReportReader {
  read(selection: Selection): Promise<ReportSnapshot | null>;
}

const rejected = Object.freeze({
  version: 1 as const,
  kind: "rejected" as const,
});
type Alias = (kind: string, value: string) => string;

function identity(i: Identity): Identity {
  return {
    runId: i.runId,
    approvedRef: i.approvedRef,
    scope: i.scope,
    scopeId: i.scopeId,
    role: i.role,
    assignmentId: i.assignmentId,
    attemptId: i.attemptId,
    segmentId: i.segmentId,
  };
}

function identityKey(i: Identity) {
  return JSON.stringify(Object.values(identity(i)));
}

function safeAttempt(i: AttemptIdentity, alias: Alias): AttemptIdentity {
  return {
    runId: alias("run", i.runId),
    approvedRef: alias("plan", i.approvedRef),
    scope: i.scope,
    scopeId: alias(i.scope, i.scopeId),
    role: i.role,
    assignmentId: alias("assignment", i.assignmentId),
    attemptId: alias("attempt", i.attemptId),
  };
}

function safeIdentity(i: Identity, alias: Alias): Identity {
  return { ...safeAttempt(i, alias), segmentId: alias("segment", i.segmentId) };
}

function selected(
  selection: Selection,
  i: AttemptIdentity,
  sessionId?: string,
) {
  if (selection.kind === "inventory") return selection.runIds.includes(i.runId);
  if (i.runId !== selection.runId) return false;
  switch (selection.kind) {
    case "session":
      return sessionId === selection.sessionId;
    case "card":
      return i.scope === "card" && i.scopeId === selection.cardId;
    case "role":
      return i.role === selection.role;
    case "run":
      return true;
  }
}

function observedRecord(
  i: Identity,
  source: UsageRecord | undefined,
  contextHighWater: number | null,
): UsageRecord {
  const requested = source?.requested;
  const observed = source?.observed;
  const duration = source?.durations;
  const tools = source?.tools;
  return {
    identity: i,
    requested: {
      model: requested?.model ?? null,
      effort: requested?.effort ?? null,
    },
    observed: {
      model: observed?.model ?? null,
      effort: observed?.effort ?? null,
    },
    durations: {
      run: duration?.run ?? null,
      role: duration?.role ?? null,
      queue: duration?.queue ?? null,
      model: duration?.model ?? null,
      check: duration?.check ?? null,
      humanWait: duration?.humanWait ?? null,
      operatorEffort: duration?.operatorEffort ?? null,
    },
    tools: {
      read: tools?.read ?? null,
      write: tools?.write ?? null,
      execute: tools?.execute ?? null,
      other: tools?.other ?? null,
    },
    contextHighWater,
  };
}

function collectReview(value: ReportSnapshot["reviews"][number], alias: Alias) {
  const review = summarizeReview(value.identity.attemptId, {
    observations: () => value.facts,
  });
  if (review.kind !== "recorded") return null;
  const sourceReview = attemptKey(value.identity);
  const finding = (id: string) =>
    alias("finding", JSON.stringify([sourceReview, id]));
  return {
    identity: safeAttempt(value.identity, alias),
    firstPass: review.firstPass,
    ...(review.reviewOutcome !== undefined && {
      reviewOutcome: review.reviewOutcome,
    }),
    corrections: review.corrections,
    ...(review.dispositions && {
      dispositions: review.dispositions.map(({ id, decision, evidenceId }) => ({
        finding: finding(id),
        decision,
        evidence: evidenceId === null ? null : alias("evidence", evidenceId),
      })),
    }),
    confirmed: review.confirmed.map(finding),
    rejected: review.rejected.map(finding),
    escaped: review.escaped.map(finding),
    prevented: review.prevented.map((item) => ({
      finding: finding(item.findingId),
      kind: item.kind,
      evidence: item.sources.map(({ before, after }) => ({
        before: alias("evidence", before),
        after: alias("evidence", after),
      })),
    })),
  };
}

type Rollup = Extract<
  ReturnType<typeof aggregateUsage>,
  { kind: "aggregated" }
>["segments"][number];
const unknownUsage = {
  chargeUsd: null,
  input: null,
  cachedInput: null,
  output: null,
  reasoning: null,
  contextHighWater: null,
  estimateComplete: false,
  runDuration: null,
  role: null,
  queue: null,
  model: null,
  check: null,
  humanWait: null,
  operatorEffort: null,
  read: null,
  write: null,
  execute: null,
  other: null,
} as const;

function unmeasured(key: string): Rollup {
  return {
    key,
    ...unknownUsage,
    knownChargeUsd: null,
    observedContextHighWater: null,
    historicalEstimates: [],
  };
}

function incompleteGroups(
  rollups: readonly Rollup[],
  missingKeys: readonly string[],
) {
  const unknown = new Set(missingKeys);
  const known = rollups.map((rollup) =>
    unknown.delete(rollup.key) ? { ...rollup, ...unknownUsage } : rollup,
  );
  return [...known, ...[...unknown].map(unmeasured)];
}

function comparison(selection: Selection, snapshot: ReportSnapshot) {
  if (selection.kind !== "inventory") return null;
  const proof = snapshot.comparison;
  if (!proof || snapshot.comparisonCoverage?.quarantinedSegments)
    return { status: "inconclusive" as const };
  const expected = new Set(proof.command.expectedRunIds);
  if (
    expected.size !== selection.runIds.length ||
    !selection.runIds.every((id) => expected.has(id))
  ) {
    return { status: "inconclusive" as const };
  }
  const summary = reportComparison(proof.command, proof.evidence);
  if (summary.kind !== "reported") return { status: "inconclusive" as const };
  return {
    status: summary.savingsEligible
      ? ("comparable" as const)
      : ("inconclusive" as const),
    chargeUsd: summary.totalUsd,
    accepted: summary.accepted,
    costPerAcceptanceUsd: summary.costPerAcceptanceUsd,
    costPerAcceptance: summary.costPerAcceptance,
    failures: summary.failures,
    abandoned: summary.abandoned,
  };
}

function collectTeam(
  selection: Selection,
  snapshot: ReportSnapshot,
  alias: Alias,
) {
  const runs =
    selection.kind === "run"
      ? [selection.runId]
      : selection.kind === "inventory"
        ? selection.runIds
        : [];
  const data = validateTeamSummaries(runs, snapshot);
  if (!data) return null;
  return runs.map((runId) => {
    const summary = data.get(runId);
    return {
      runId: alias("run", runId),
      allInUsd: summary?.allInUsd ?? null,
      planningUsd: summary?.planningUsd ?? null,
      executionUsd: summary?.executionUsd ?? null,
      knownExecutionUsd: summary?.knownExecutionUsd ?? null,
      coordinationUsd: summary?.coordinationUsd ?? null,
      setupUsd: summary?.setupUsd ?? null,
      manualUsd: summary?.manualUsd ?? null,
      approvalToAcceptanceUsd: summary?.approvalToAcceptanceUsd ?? null,
    };
  });
}

function collectReviews(
  values: readonly ReportSnapshot["reviews"][number][],
  roster: ReadonlyMap<string, Attempt>,
  alias: Alias,
) {
  const reviews = new Map<
    string,
    NonNullable<ReturnType<typeof collectReview>>
  >();
  for (const value of values) {
    const key = attemptKey(value.identity);
    const attempt = roster.get(key);
    if (!attempt) continue;
    if (roleKey(attempt.identity) !== roleKey(value.identity)) return null;
    const review = collectReview(value, alias);
    if (!review) continue;
    if (
      reviews.has(key) &&
      JSON.stringify(reviews.get(key)) !== JSON.stringify(review)
    )
      return null;
    reviews.set(key, review);
  }
  return [...reviews.values()];
}

function attemptKey(i: AttemptIdentity) {
  return JSON.stringify([i.runId, i.approvedRef, i.assignmentId, i.attemptId]);
}

function linkedSegmentKey(i: Identity) {
  return JSON.stringify([attemptKey(i), i.segmentId]);
}

function identitiesAreValid(snapshot: ReportSnapshot) {
  const segments = [
    snapshot.expected,
    snapshot.observations,
    snapshot.records,
    snapshot.historical,
  ];
  const attempts = [
    snapshot.attempts,
    snapshot.reviews,
    snapshot.checkCorrections ?? [],
  ];
  return (
    segments.every((rows) =>
      rows.every(({ identity }) => segmentIdentity.safeParse(identity).success),
    ) &&
    attempts.every((rows) =>
      rows.every(({ identity }) => attemptIdentity.safeParse(identity).success),
    ) &&
    snapshot.expected.every(
      ({ sessionId }) => opaqueId.safeParse(sessionId).success,
    ) &&
    snapshot.attempts.every(
      ({ sessionId, followUpTo, verifiedUnstarted }) =>
        (sessionId === undefined || opaqueId.safeParse(sessionId).success) &&
        (verifiedUnstarted === undefined || verifiedUnstarted === true) &&
        (followUpTo === null || opaqueId.safeParse(followUpTo).success),
    )
  );
}

function scopeKey(i: AttemptIdentity) {
  return JSON.stringify([i.runId, i.approvedRef, i.scope, i.scopeId]);
}
function roleKey(i: AttemptIdentity) {
  return JSON.stringify([i.runId, i.approvedRef, i.scope, i.scopeId, i.role]);
}

function indexDeclarations(declarations: readonly Expected[]) {
  const byIdentity = new Map<string, Map<string, Expected>>();
  const byAttempt = new Map<
    string,
    { scopes: Set<string>; declarations: Expected[]; starts: Set<string> }
  >();
  for (const entry of declarations) {
    const { identity: i, sessionId, attemptStartedAt = null } = entry;
    const key = identityKey(i);
    const attempt = attemptKey(i);
    const linked = byAttempt.get(attempt) ?? {
      scopes: new Set<string>(),
      declarations: [],
      starts: new Set<string>(),
    };
    if (attemptStartedAt !== null && utcPriceDate(attemptStartedAt) !== null)
      linked.starts.add(new Date(attemptStartedAt).toISOString());
    const owners = byIdentity.get(key) ?? new Map<string, Expected>();
    if (owners.has(sessionId)) continue;
    owners.set(sessionId, entry);
    byIdentity.set(key, owners);
    linked.scopes.add(roleKey(i));
    linked.declarations.push(entry);
    byAttempt.set(attempt, linked);
  }
  return {
    byIdentity,
    byAttempt,
    owner(i: Identity) {
      const owners = byIdentity.get(identityKey(i));
      if (owners?.size !== 1 || byAttempt.get(attemptKey(i))?.scopes.size !== 1)
        return null;
      return owners.values().next().value ?? null;
    },
    startedAt(i: Identity) {
      const starts = byAttempt.get(attemptKey(i))?.starts;
      return starts?.size === 1 ? (starts.values().next().value ?? null) : null;
    },
  };
}

function projectAttempts(
  selection: Selection,
  snapshot: ReportSnapshot,
  expected: readonly Expected[],
  authority: ReturnType<typeof indexDeclarations>,
  alias: Alias,
) {
  const validated = validateAttemptRoster(
    selection,
    snapshot,
    expected,
    authority,
  );
  if (!validated) return null;
  const { segments, roster } = validated;
  const lineage = new Set(
    [...snapshot.attempts, ...snapshot.expected].map(({ identity }) =>
      JSON.stringify([scopeKey(identity), identity.attemptId]),
    ),
  );
  const unmetered = [];
  let withoutSegments = 0;
  const attempts = [];
  for (const [key, attempt] of roster) {
    const { identity, result, retry, followUpTo, verifiedUnstarted } = attempt;
    const safe = safeAttempt(identity, alias);
    if (!segments.has(key)) {
      withoutSegments++;
      if (!verifiedUnstarted) unmetered.push(safe);
    }
    attempts.push({
      identity: safe,
      result,
      retry,
      followUpTo:
        followUpTo !== null &&
        followUpTo !== identity.attemptId &&
        lineage.has(JSON.stringify([scopeKey(identity), followUpTo]))
          ? alias("attempt", followUpTo)
          : null,
    });
  }
  return { roster, attempts, unmetered, withoutSegments };
}

type SegmentSelection = Readonly<{
  expected: readonly Expected[];
  inSelection: (entry: { identity: Identity }) => boolean;
  authority: ReturnType<typeof indexDeclarations>;
}>;

function selectSegments(
  command: Selection,
  snapshot: ReportSnapshot,
): SegmentSelection | null {
  const authority = indexDeclarations(snapshot.expected);
  const scope = new Map<string, Expected>();
  for (const claim of snapshot.expected) {
    if (!selected(command, claim.identity, claim.sessionId)) continue;
    const owner = authority.owner(claim.identity);
    if (!owner) return null;
    scope.set(identityKey(owner.identity), owner);
  }
  const expected = [...scope.values()];
  const inSelection = (entry: { identity: Identity }) =>
    scope.has(identityKey(entry.identity));
  const linked = new Map(
    expected.map(({ identity }) => [
      linkedSegmentKey(identity),
      roleKey(identity),
    ]),
  );
  const isConflicting = ({ identity }: { identity: Identity }) => {
    const declaredRole = linked.get(linkedSegmentKey(identity));
    return declaredRole !== undefined && roleKey(identity) !== declaredRole;
  };
  if (
    [snapshot.observations, snapshot.records, snapshot.historical].some(
      (rows) => rows.some(isConflicting),
    )
  )
    return null;
  return { expected, inSelection, authority };
}

function reconcileSelectedReceipts(
  entries: readonly Observation[],
  { inSelection, authority }: SegmentSelection,
) {
  const selectedReceipts = new Set(
    entries.filter(inSelection).map(({ receiptId }) => receiptId),
  );
  const observations = [];
  const receiptOwners = new Map<string, Expected>();
  // Check all declared owners of each selected receipt, even outside the slice.
  for (const o of entries) {
    if (
      !selectedReceipts.has(o.receiptId) ||
      !authority.byIdentity.has(identityKey(o.identity))
    )
      continue;
    const owner = authority.owner(o.identity);
    const prior = receiptOwners.get(o.receiptId);
    if (!owner || (prior && prior !== owner)) return null;
    receiptOwners.set(o.receiptId, owner);
    observations.push({
      identity: identity(owner.identity),
      receiptId: o.receiptId,
      mode: o.mode,
      epoch: o.epoch,
      sequence: o.sequence,
      input: o.input,
      cachedInput: o.cachedInput,
      output: o.output,
      reasoning: o.reasoning,
      context: o.context,
      chargeUsd: o.chargeUsd,
    });
  }
  const usage = reconcileSegments({ observations });
  if (usage.kind !== "reconciled") return null;
  return new Map(
    usage.segments
      .filter(inSelection)
      .map((value) => [identityKey(value.identity), value]),
  );
}

function summarizeSegments(
  selection: SegmentSelection,
  snapshot: ReportSnapshot,
  alias: Alias,
) {
  const { expected, inSelection, authority } = selection;
  const byKey = reconcileSelectedReceipts(snapshot.observations, selection);
  if (!byKey) return null;
  const records = new Map<string, UsageRecord>();
  for (const value of snapshot.records.filter(inSelection)) {
    const key = identityKey(value.identity);
    const record = observedRecord(
      identity(value.identity),
      value,
      value.contextHighWater,
    );
    if (
      records.has(key) &&
      JSON.stringify(records.get(key)) !== JSON.stringify(record)
    )
      return null;
    records.set(key, record);
  }
  const estimates = new Map<
    string,
    Extract<ReturnType<typeof estimateHistorical>, { kind: "estimated" }>
  >();
  for (const value of snapshot.historical.filter(inSelection)) {
    const key = identityKey(value.identity);
    const estimate = estimateHistorical(value.trace);
    if (estimate.kind !== "estimated") continue;
    if (
      estimates.has(key) &&
      JSON.stringify(estimates.get(key)) !== JSON.stringify(estimate)
    )
      return null;
    estimates.set(key, estimate);
  }
  const input = [];
  for (const { identity: i } of expected) {
    const key = identityKey(i);
    const segment = byKey.get(key);
    const record = records.get(key);
    const ownContext = record?.contextHighWater ?? null;
    const partialContext = segment?.observedContextHighWater ?? null;
    if (
      ownContext !== null &&
      partialContext !== null &&
      ownContext < partialContext
    )
      return null;
    const context = ownContext ?? segment?.contextHighWater ?? null;
    input.push({
      record: observedRecord(safeIdentity(i, alias), record, context),
      input: segment?.input ?? null,
      cachedInput: segment?.cachedInput ?? null,
      output: segment?.output ?? null,
      reasoning: segment?.reasoning ?? null,
      chargeUsd: segment?.chargeUsd ?? null,
      knownChargeUsd: segment?.knownChargeUsd ?? null,
      observedContextHighWater: context ?? partialContext,
      estimate: estimates.get(key) ?? null,
    });
  }
  const totals = aggregateUsage({
    expected: expected.map(({ identity }) => safeIdentity(identity, alias)),
    entries: input,
  });
  if (totals.kind !== "aggregated") return null;
  const pricing = projectApiEquivalent(
    expected.map(({ identity }) => {
      const key = identityKey(identity);
      const record = records.get(key);
      return {
        identity,
        segment: byKey.get(key),
        attemptStartedAt: authority.startedAt(identity),
        observedModel: record?.observed.model ?? null,
        requestedModel: record?.requested.model ?? null,
      };
    }),
    snapshot.rates ?? [],
    alias,
  );
  return { totals, pricing, observedSegments: byKey.size };
}

export async function privateReport(
  rawSelection: unknown,
  reader: PrivateReportReader,
  key: Uint8Array,
) {
  const selection = validateReportInput(rawSelection, key);
  if (!selection) return rejected;
  const privateKey = Buffer.from(key);
  const alias: Alias = (kind, value) =>
    createHmac("sha256", privateKey)
      .update(kind)
      .update("\0")
      .update(value)
      .digest("hex")
      .slice(0, 32);
  const snapshot = await reader.read(selection);
  if (!snapshot || !identitiesAreValid(snapshot)) return rejected;
  const command = resolveSession(selection, snapshot, alias);
  if (!command) return rejected;
  const segments = selectSegments(command, snapshot);
  if (!segments) return rejected;
  const usage = summarizeSegments(segments, snapshot, alias);
  if (!usage) return rejected;

  const { expected, authority } = segments;
  const { totals, observedSegments, pricing } = usage;
  const result = projectAttempts(command, snapshot, expected, authority, alias);
  if (!result) return rejected;
  const { attempts, roster, unmetered, withoutSegments } = result;
  const reviews = collectReviews(snapshot.reviews, roster, alias);
  const team = collectTeam(command, snapshot, alias);
  if (!reviews || !team) return rejected;
  const checkCorrections = projectCheckCorrections(snapshot, roster, alias);
  const requested =
    command.kind === "inventory" ? command.runIds : [command.runId];
  const inventoryCoverage =
    command.kind === "inventory" ? snapshot.comparisonCoverage : undefined;
  const present = new Set([
    ...[...roster.values()].map(({ identity }) => identity.runId),
    ...(inventoryCoverage?.sharedRuns ?? []),
  ]);
  const missingRuns = requested.filter((id) => !present.has(id)).length;
  const incompleteTeam = new Set(
    snapshot.team !== undefined
      ? team
          .filter(({ allInUsd }) => allInUsd === null)
          .map(({ runId }) => runId)
      : [],
  );
  const overall =
    totals.comparison && incompleteTeam.size
      ? { ...totals.comparison, chargeUsd: null }
      : totals.comparison;
  const runTotals = new Map(
    totals.runs.map((run) => [
      run.key,
      incompleteTeam.has(run.key) ? { ...run, chargeUsd: null } : run,
    ]),
  );
  // A run with only shared unpriced evidence still has an unknown subtotal.
  for (const runId of inventoryCoverage?.sharedRuns ?? []) {
    const key = alias("run", runId);
    if (incompleteTeam.has(key) && !runTotals.has(key))
      runTotals.set(key, unmeasured(key));
  }
  const outcomeComplete =
    missingRuns === 0 && attempts.every((attempt) => attempt.result !== null);
  const retryComplete =
    missingRuns === 0 && attempts.every((attempt) => attempt.retry !== null);
  const pricingComplete =
    pricing.complete &&
    missingRuns === 0 &&
    unmetered.length === 0 &&
    !snapshot.quarantined?.some(({ identity, sessionId }) =>
      selected(command, identity, sessionId),
    ) &&
    !inventoryCoverage?.quarantinedSegments;
  return freeze({
    version: 1 as const,
    kind: "reported" as const,
    selection: command.kind,
    coverage: {
      expectedSegments: expected.length,
      observedSegments,
      missingRuns,
      attemptsWithoutSegments: withoutSegments,
      ...(inventoryCoverage?.quarantinedSegments
        ? { quarantinedSegments: inventoryCoverage.quarantinedSegments }
        : {}),
    },
    totals:
      missingRuns || unmetered.length
        ? overall === null
          ? attempts.length
            ? unmeasured("comparison")
            : null
          : { ...overall, ...unknownUsage }
        : overall,
    apiEquivalent: {
      ...pricing.summary,
      complete: pricingComplete,
      totalUsd: pricingComplete ? pricing.totalUsd : null,
    },
    segments: expected.map((value, index) => ({
      identity: safeIdentity(value.identity, alias),
      sessionId: alias("session", value.sessionId),
      usage: totals.segments[index]!,
      apiEquivalent: pricing.segments[index] ?? null,
    })),
    roles: incompleteGroups(totals.roles, unmetered.map(roleKey)),
    scopes: incompleteGroups(totals.scopes, unmetered.map(scopeKey)),
    runs: incompleteGroups(
      [...runTotals.values()],
      unmetered.map(({ runId }) => runId),
    ),
    outcomes: {
      failed: outcomeComplete
        ? attempts.filter((a) => a.result === "failed").length
        : null,
      uncertain: outcomeComplete
        ? attempts.filter((a) => a.result === "uncertain").length
        : null,
      retries: retryComplete
        ? attempts.filter((a) => a.retry === true).length
        : null,
      corrections:
        missingRuns === 0
          ? attempts.filter((a) => a.identity.role === "correction").length
          : null,
    },
    attempts,
    reviews,
    checkCorrections,
    team,
    comparison: comparison(command, snapshot),
  });
}

export function serializePrivateReport(
  report: Awaited<ReturnType<typeof privateReport>>,
): string {
  return JSON.stringify(report) + "\n";
}

function validateTeamSummaries(
  runs: readonly string[],
  snapshot: ReportSnapshot,
) {
  const selected = new Set(runs);
  const data = new Map<string, z.infer<typeof teamSummary>>();
  for (const { runId, summary } of snapshot.team ?? []) {
    if (!selected.has(runId)) continue;
    const parsed = teamSummary.safeParse(summary);
    if (!parsed.success) return null;
    if (
      data.has(runId) &&
      JSON.stringify(data.get(runId)) !== JSON.stringify(parsed.data)
    )
      return null;
    data.set(runId, parsed.data);
  }
  return data;
}

function validateAttemptRoster(
  selection: Selection,
  snapshot: ReportSnapshot,
  expected: readonly Expected[],
  authority: ReturnType<typeof indexDeclarations>,
) {
  const segments = new Map(
    expected.map((entry) => [attemptKey(entry.identity), entry]),
  );
  const roster = new Map<string, Attempt>();
  for (const candidate of snapshot.attempts) {
    const i = candidate.identity;
    const key = attemptKey(i);
    if (!segments.has(key) && !selected(selection, i, candidate.sessionId))
      continue;
    if (
      !attemptResult.safeParse(candidate.result).success ||
      (candidate.retry !== null && typeof candidate.retry !== "boolean")
    )
      return null;
    const prior = roster.get(key);
    if (
      prior &&
      (prior.result !== candidate.result ||
        prior.retry !== candidate.retry ||
        prior.followUpTo !== candidate.followUpTo ||
        prior.sessionId !== candidate.sessionId ||
        prior.verifiedUnstarted !== candidate.verifiedUnstarted ||
        roleKey(prior.identity) !== roleKey(i))
    )
      return null;
    const linked = authority.byAttempt.get(key);
    if (
      linked &&
      (candidate.verifiedUnstarted ||
        linked.scopes.size !== 1 ||
        !linked.scopes.has(roleKey(i)))
    )
      return null;
    if (
      linked &&
      candidate.sessionId !== undefined &&
      !linked.declarations.some(
        (entry) =>
          entry.sessionId === candidate.sessionId &&
          authority.owner(entry.identity),
      )
    )
      return null;
    roster.set(key, candidate);
  }
  for (const [key, { identity }] of segments)
    if (!roster.has(key))
      roster.set(key, {
        identity,
        result: null,
        retry: null,
        followUpTo: null,
      });
  return { segments, roster };
}

function validateReportInput(rawSelection: unknown, key: Uint8Array) {
  const selection = selectionSchema.safeParse(rawSelection);
  if (!selection.success || key.byteLength < 32) return null;
  const command = selection.data;
  if (
    command.kind === "inventory" &&
    new Set(command.runIds).size !== command.runIds.length
  )
    return null;
  return command;
}

function resolveSession(
  command: Selection,
  snapshot: ReportSnapshot,
  alias: Alias,
) {
  if (command.kind === "session") {
    const { runId, sessionId } = command;
    const matches = new Set(
      [...snapshot.expected, ...snapshot.attempts].flatMap((entry) =>
        entry.identity.runId === runId &&
        entry.sessionId !== undefined &&
        (entry.sessionId === sessionId ||
          alias("session", entry.sessionId) === sessionId)
          ? [entry.sessionId]
          : [],
      ),
    );
    if (matches.size > 1) return null;
    const [resolved] = matches;
    if (resolved) return { ...command, sessionId: resolved };
  }
  return command;
}

function projectCheckCorrections(
  snapshot: ReportSnapshot,
  roster: ReadonlyMap<string, Attempt>,
  alias: Alias,
) {
  return (snapshot.checkCorrections ?? [])
    .filter(({ identity }) => {
      const attempt = roster.get(attemptKey(identity));
      return (
        attempt &&
        roleKey(attempt.identity) === roleKey(identity) &&
        identity.role === "correction"
      );
    })
    .map(({ identity, recipeId, before, after }) => ({
      identity: safeAttempt(identity, alias),
      recipe: alias("recipe", recipeId),
      before: alias("evidence", before),
      after: alias("evidence", after),
    }));
}
