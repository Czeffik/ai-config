import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { freeze } from "../../domain/contracts.js";
import { reportExternalInventory } from "../../domain/usage/accounting.js";
import type { ExternalDisposition } from "../../domain/usage/external-comparison.js";
import { externalCommand } from "../../domain/usage/validation.js";

type ExternalReport = Parameters<typeof reportExternalInventory>[0];
type Entry = ExternalReport["entries"][number];
type ExecutionEntry = Entry &
  Readonly<{ category: "execution"; runnerReceiptId: string }>;
const externalActor = z.enum([
  "planning",
  "plan-review",
  "coordination",
  "setup",
  "manual",
]);
type ExternalActor = z.infer<typeof externalActor>;
const actorRoster = z.partialRecord(
  externalActor,
  z.enum(["absent", "present", "unknown"]),
);
type TeamBinding = Readonly<{
  runId: string;
  verifiedPlans: ExternalReport["verifiedPlans"];
  actorRoster?: Readonly<z.infer<typeof actorRoster>>;
  allIn: ExternalReport["allIn"];
  approvalToAcceptance: ExternalReport["approvalToAcceptance"];
  inventory: ExternalReport["inventory"];
}>;
const allowedSources = ["client-export", "provider-export"] as const;
export type OperatorUsageBinding = TeamBinding &
  Readonly<{
    plan: ExternalReport["verifiedPlans"][number];
    source: Readonly<{
      kind: (typeof allowedSources)[number];
      id: string;
      digest: string;
    }>;
    segments: readonly Readonly<{
      segmentId: string;
      assignmentId: string;
      pricingSource: string | null;
    }>[];
    executionAssignments: readonly string[];
  }>;
export type ImportedUsage = Omit<
  Entry,
  "runnerReceiptId" | "category" | "approvedRef"
> &
  Readonly<{
    category: Exclude<Entry["category"], "execution">;
    approvedRef: string;
    assignmentId: string;
    sourceKind: OperatorUsageBinding["source"]["kind"];
    sourceDigest: string;
    observedAt: string;
    verifiedPricingSource: string | null;
  }>;

export interface ReportingUsageStore {
  /** Check ownership of the scoped external segment/session/attempt identities and append the
   * complete batch atomically. An exact replay is idempotent. Conflicting identity or payload
   * must leave every row unchanged. This port cannot write delivery or spending authority. */
  append(
    entries: readonly ImportedUsage[],
  ): Promise<"recorded" | "duplicate" | "conflict">;
}
type Authorize = (
  operator: string,
) => OperatorUsageBinding | null | Promise<OperatorUsageBinding | null>;
const maxBytes = 1024 * 1024;
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const instant = z.iso.datetime();
const amount = z.string().regex(/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,12})?$/);
const executionRow = externalCommand.shape.entries.element.extend({
  category: z.literal("execution"),
  source: z.literal("runner"),
  approvedRef: label,
  runnerReceiptId: label,
});
const rowSchema = z.strictObject({
  runId: label,
  planningRevision: label,
  approvedRef: label,
  sessionId: label,
  segmentId: label,
  attemptId: label,
  assignmentId: label,
  start: instant,
  end: instant,
  observedAt: instant,
  pricingSource: label.nullable(),
  chargeUsd: amount.nullable(),
});
const exportSchema = z.strictObject({
  version: z.literal(1),
  source: z.strictObject({ kind: z.enum(allowedSources), id: label }),
  rows: z.array(rowSchema).min(1).max(1024),
  totalUsd: amount.nullable(),
});
type Export = z.infer<typeof exportSchema>;

type Rejection =
  | "unauthorized"
  | "unreadable"
  | "digest-mismatch"
  | "invalid-evidence"
  | "conflict";
function rejected(reason: Rejection) {
  return Object.freeze({ kind: "rejected" as const, reason });
}

async function selectedBytes(file: string): Promise<Buffer | null> {
  if (!isAbsolute(file)) return null;
  try {
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maxBytes) return null;
      const bytes = Buffer.alloc(maxBytes + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (!bytesRead) return bytes.subarray(0, offset);
        offset += bytesRead;
      }
      return null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

function importRows(
  raw: Export,
  binding: OperatorUsageBinding,
): readonly ImportedUsage[] | null {
  if (
    raw.source.kind !== binding.source.kind ||
    raw.source.id !== binding.source.id
  )
    return null;
  const declarations = new Map(
    binding.inventory.map((entry) => [entry.segmentId, entry]),
  );
  const bound = new Map(
    binding.segments.map((entry) => [entry.segmentId, entry]),
  );
  const execution = binding.inventory.filter(
    ({ category }) => category === "execution",
  );
  const sessions = new Set(execution.map(({ sessionId }) => sessionId));
  const attempts = new Set(execution.map(({ attemptId }) => attemptId));
  const assignments = new Set(binding.executionAssignments);
  if (
    declarations.size !== binding.inventory.length ||
    bound.size !== binding.segments.length ||
    !hasTeamScope(binding) ||
    !binding.verifiedPlans.some(
      (plan) =>
        plan.runId === binding.plan.runId &&
        plan.planningRevision === binding.plan.planningRevision &&
        plan.approvedRef === binding.plan.approvedRef,
    ) ||
    reportExternalInventory(
      {
        ...reportWindow(binding),
        entries: [],
      },
      { execution: () => false },
    ).kind === "rejected"
  )
    return null;
  for (const [segmentId, linkage] of bound) {
    const declaration = declarations.get(segmentId);
    if (
      !declaration ||
      declaration.category === "execution" ||
      declaration.source !== binding.source.id ||
      declaration.approvedRef !== binding.plan.approvedRef ||
      declaration.planningRevision !== binding.plan.planningRevision ||
      sessions.has(declaration.sessionId) ||
      attempts.has(declaration.attemptId) ||
      assignments.has(linkage.assignmentId)
    )
      return null;
  }
  const normalized = new Map<string, { entry: ImportedUsage; raw: string }>();
  for (const row of raw.rows) {
    const declaration = declarations.get(row.segmentId);
    const linkage = bound.get(row.segmentId);
    const chargeUsd = row.chargeUsd === null ? null : decimal(row.chargeUsd);
    if (
      !declaration ||
      declaration.category === "execution" ||
      !linkage ||
      row.runId !== declaration.runId ||
      row.approvedRef !== declaration.approvedRef ||
      row.planningRevision !== declaration.planningRevision ||
      row.sessionId !== declaration.sessionId ||
      row.attemptId !== declaration.attemptId ||
      row.assignmentId !== linkage.assignmentId ||
      Date.parse(row.start) !== declaration.start ||
      Date.parse(row.end) !== declaration.end ||
      Date.parse(row.observedAt) < declaration.end
    )
      return null;
    const verifiedPricingSource =
      linkage.pricingSource === row.pricingSource
        ? linkage.pricingSource
        : null;
    const entry: ImportedUsage = {
      ...declaration,
      category: declaration.category,
      approvedRef: row.approvedRef,
      chargeUsd: verifiedPricingSource === null ? null : chargeUsd,
      assignmentId: row.assignmentId,
      observedAt: row.observedAt,
      verifiedPricingSource,
      sourceKind: raw.source.kind,
      sourceDigest: binding.source.digest,
    };
    const signature = JSON.stringify({ ...row, chargeUsd });
    const previous = normalized.get(row.segmentId);
    if (previous && previous.raw !== signature) return null;
    normalized.set(row.segmentId, { entry, raw: signature });
  }
  if (!totalsMatch(raw, new Set(normalized.keys()))) return null;
  return freeze([...normalized.values()].map(({ entry }) => entry));
}

function decimal(amount: string) {
  const [whole, fraction = ""] = amount.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole!;
}

function totalsMatch(raw: Export, segments: Set<string>) {
  if (raw.totalUsd === null) return true;
  const entries = raw.rows.filter((row) => segments.delete(row.segmentId));
  if (entries.some((entry) => entry.chargeUsd === null)) return false;
  const units = (amount: string) => {
    const [whole, fraction = ""] = amount.split(".");
    return BigInt(whole + fraction.padEnd(12, "0"));
  };
  return (
    entries.reduce((sum, entry) => sum + units(entry.chargeUsd!), 0n) ===
    units(raw.totalUsd)
  );
}

function validateUsageExport(bytes: Buffer, binding: OperatorUsageBinding) {
  if (
    createHash("sha256").update(bytes).digest("hex") !== binding.source.digest
  )
    return rejected("digest-mismatch");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return rejected("invalid-evidence");
  }
  const parsed = exportSchema.safeParse(value);
  if (!parsed.success) return rejected("invalid-evidence");
  const entries = importRows(parsed.data, binding);
  if (!entries) return rejected("invalid-evidence");
  return { kind: "validated" as const, entries };
}

/** The trusted local admission layer supplies the operator and independently verified binding.
 * The selected file supplies observations only. No path discovery, alternate source or retries. */
export async function importLocalUsage(
  command: Readonly<{ file: string; operator: string }>,
  authorize: Authorize,
  store: ReportingUsageStore,
) {
  const binding = await authorize(command.operator);
  if (!binding) return rejected("unauthorized");
  const bytes = await selectedBytes(command.file);
  if (!bytes) return rejected("unreadable");
  const validated = validateUsageExport(bytes, binding);
  if (validated.kind === "rejected") return validated;
  const { entries } = validated;
  const result = await store.append(entries);
  return result === "conflict"
    ? rejected("conflict")
    : Object.freeze({
        kind: "imported" as const,
        status: result,
        segments: entries.length,
      });
}

function actorCoverage(
  binding: TeamBinding,
  inventory: TeamBinding["inventory"],
) {
  const unknown = new Set<ExternalActor>();
  for (const actor of externalActor.options) {
    const status = binding.actorRoster?.[actor];
    const declared = inventory.some((entry) => entry.category === actor);
    if (status === "absent" && declared) return null;
    if (
      status === undefined ||
      status === "unknown" ||
      (status === "present" && !declared)
    )
      unknown.add(actor);
  }
  return unknown;
}

function reportWindow(binding: TeamBinding, inventory = binding.inventory) {
  const coordination = binding.actorRoster?.coordination;
  const coordinator: ExternalReport["coordinator"] =
    coordination === "absent"
      ? "absent"
      : coordination === "present" &&
          inventory.some(({ category }) => category === "coordination")
        ? "present"
        : "unknown";
  return {
    verifiedPlans: binding.verifiedPlans,
    inventory,
    coordinator,
    allIn: binding.allIn,
    approvalToAcceptance: binding.approvalToAcceptance,
  };
}

function hasTeamScope(binding: TeamBinding) {
  return (
    !!binding.runId &&
    binding.verifiedPlans.length > 0 &&
    binding.verifiedPlans.every(({ runId }) => runId === binding.runId) &&
    binding.inventory.every(({ runId }) => runId === binding.runId) &&
    actorRoster.safeParse(binding.actorRoster ?? {}).success &&
    actorCoverage(binding, binding.inventory) !== null
  );
}

function externalEntry(entry: ImportedUsage): Entry {
  return {
    runId: entry.runId,
    planningRevision: entry.planningRevision,
    approvedRef: entry.approvedRef,
    sessionId: entry.sessionId,
    segmentId: entry.segmentId,
    attemptId: entry.attemptId,
    source: entry.source,
    start: entry.start,
    end: entry.end,
    category: entry.category,
    chargeUsd: entry.verifiedPricingSource === null ? null : entry.chargeUsd,
    runnerReceiptId: null,
  };
}

function matchesDeclaration(
  entry: Entry,
  expected: TeamBinding["inventory"][number],
): boolean {
  return (
    entry.runId === expected.runId &&
    entry.planningRevision === expected.planningRevision &&
    entry.approvedRef === expected.approvedRef &&
    entry.sessionId === expected.sessionId &&
    entry.attemptId === expected.attemptId &&
    entry.source === expected.source &&
    entry.start === expected.start &&
    entry.end === expected.end &&
    entry.category === expected.category
  );
}

interface ExecutionEvidence {
  /** Trusted terminal absences still reserve their runner identities. */
  readonly verifiedUnstartedSegments?: readonly string[];
  readonly entries: readonly ExecutionEntry[];
  readonly assignmentIds?: readonly string[];
  execution(entry: ExecutionEntry): boolean;
}

function validateExecutionEntries(
  evidence: ExecutionEvidence,
  inventory: TeamBinding["inventory"],
  binding: TeamBinding,
) {
  const declarations = new Map(
    inventory.map((entry) => [entry.segmentId, entry]),
  );
  const verified = new Map<string, ExecutionEntry[]>();
  const plans = new Map(
    binding.verifiedPlans.map(({ planningRevision, approvedRef }) => [
      planningRevision,
      approvedRef,
    ]),
  );
  const entries: ExecutionEntry[] = [];
  const observed: ExecutionEntry[] = [];
  let incomplete = false;
  let inventoryMismatch = false;
  for (const raw of evidence.entries) {
    const parsed = executionRow.safeParse(raw);
    if (!parsed.success) {
      incomplete = true;
      continue;
    }
    const row = parsed.data;
    const declaration = declarations.get(row.segmentId);
    const exact = Object.freeze({
      ...row,
      chargeUsd: row.chargeUsd === null ? null : decimal(row.chargeUsd),
    });
    if (
      exact.runId !== binding.runId ||
      plans.get(exact.planningRevision) !== exact.approvedRef ||
      exact.start < binding.allIn.start ||
      exact.end > binding.allIn.end ||
      exact.start >= exact.end ||
      !evidence.execution(exact)
    ) {
      incomplete = true;
      continue;
    }
    const matches = verified.get(row.runnerReceiptId) ?? [];
    matches.push(exact);
    verified.set(row.runnerReceiptId, matches);
    observed.push(exact);
    if (!declaration || !matchesDeclaration(exact, declaration))
      inventoryMismatch = true;
    else entries.push(exact);
  }
  return {
    entries,
    observed,
    incomplete,
    inventoryMismatch,
    confirms(entry: Entry) {
      return (
        entry.runnerReceiptId !== null &&
        (verified
          .get(entry.runnerReceiptId)
          ?.some(
            (row) =>
              entry.segmentId === row.segmentId &&
              entry.chargeUsd === row.chargeUsd &&
              matchesDeclaration(entry, row),
          ) ??
          false)
      );
    },
  };
}

function observedExecutionSubtotal(
  binding: TeamBinding,
  receipts: ReturnType<typeof validateExecutionEntries>,
) {
  const observed = receipts.observed;
  if (!observed.length) return null;
  const declarations = new Map(
    observed.map(
      ({ chargeUsd: _charge, runnerReceiptId: _receipt, ...identity }) =>
        [identity.segmentId, identity] as const,
    ),
  );
  const report = (
    entries: readonly ExecutionEntry[],
    inventory: TeamBinding["inventory"],
  ) =>
    reportExternalInventory(
      { ...reportWindow(binding, inventory), coordinator: "absent", entries },
      { execution: receipts.confirms },
    );
  // Validate all receipt identities before computing the independently observed portion.
  const verified = report(observed, [...declarations.values()]);
  if (verified.kind === "rejected") return null;
  if (verified.executionUsd !== null) return verified.executionUsd;
  const priced = observed.filter(({ chargeUsd }) => chargeUsd !== null);
  if (!priced.length) return null;
  const pricedIds = new Set(priced.map(({ segmentId }) => segmentId));
  const known = report(
    priced,
    [...declarations.values()].filter(({ segmentId }) =>
      pricedIds.has(segmentId),
    ),
  );
  return known.kind === "reported" ? known.executionUsd : null;
}

function invalidProjection(
  summary: Readonly<{ kind: "rejected" }> = rejected("invalid-evidence"),
) {
  return {
    summary,
    external: [],
    declaredExternal: [],
    quarantinedExternal: [],
  };
}

function validateImportedEntry(
  imported: ImportedUsage,
  declarations: ReadonlyMap<string, TeamBinding["inventory"][number]>,
) {
  const entry = externalEntry(imported);
  const declaration = declarations.get(entry.segmentId);
  if (
    !declaration ||
    !matchesDeclaration(entry, declaration) ||
    !label.safeParse(imported.assignmentId).success
  )
    return null;
  return entry;
}

// A later trusted execution can claim an identity that was free at import time.
function reconcileImports(
  declarations: ReadonlyMap<string, TeamBinding["inventory"][number]>,
  imports: readonly ImportedUsage[],
  runnerIdentities: TeamBinding["inventory"],
  assignmentIds: ExecutionEvidence["assignmentIds"],
) {
  const runnerSessions = new Set(
    runnerIdentities.map(({ sessionId }) => sessionId),
  );
  const runnerSegments = new Set(
    runnerIdentities.map(({ segmentId }) => segmentId),
  );
  const runnerAttempts = new Set(
    runnerIdentities.map(({ attemptId }) => attemptId),
  );
  const runnerAssignments = new Set(assignmentIds);
  const quarantined = new Set<string>();
  for (const entry of declarations.values()) {
    if (
      runnerSegments.has(entry.segmentId) ||
      runnerSessions.has(entry.sessionId) ||
      runnerAttempts.has(entry.attemptId)
    )
      quarantined.add(entry.segmentId);
  }

  const entries: Entry[] = [];
  for (const imported of imports) {
    const entry = validateImportedEntry(imported, declarations);
    if (!entry) return null;
    if (
      assignmentIds === undefined ||
      runnerAssignments.has(imported.assignmentId)
    )
      quarantined.add(entry.segmentId);
    entries.push(entry);
  }
  return { entries, quarantined };
}

function validateProjectionInput(
  binding: TeamBinding,
  execution: ExecutionEvidence,
) {
  if (!hasTeamScope(binding)) return null;
  const runner = binding.inventory.filter(
    ({ category }) => category === "execution",
  );
  const external = binding.inventory.filter(
    ({ category }) => category !== "execution",
  );
  const plans = new Map(
    binding.verifiedPlans.map(({ planningRevision, approvedRef }) => [
      planningRevision,
      approvedRef,
    ]),
  );
  const declarations = new Map(
    external.map((entry) => [entry.segmentId, entry]),
  );
  if (
    declarations.size !== external.length ||
    external.some(
      (entry) =>
        (plans.get(entry.planningRevision) ?? null) !== entry.approvedRef,
    ) ||
    !Array.isArray(execution.entries) ||
    !z.array(label).safeParse(execution.assignmentIds ?? []).success
  )
    return null;

  return { runner, external, declarations };
}

export function projectTeamUsageWithRows(
  binding: TeamBinding,
  imports: readonly ImportedUsage[],
  execution: ExecutionEvidence,
  comparison?: ReadonlyMap<string, ExternalDisposition>,
) {
  const input = validateProjectionInput(binding, execution);
  if (!input) return invalidProjection();
  const { runner, external, declarations } = input;
  const verifiedUnstarted = new Set(execution.verifiedUnstartedSegments);
  const expectedRunner = runner.filter(
    ({ segmentId }) => !verifiedUnstarted.has(segmentId),
  );
  const receipts = validateExecutionEntries(execution, expectedRunner, binding);
  const reconciled = reconcileImports(
    declarations,
    imports,
    [...runner, ...receipts.observed],
    execution.assignmentIds,
  );
  if (!reconciled) return invalidProjection();
  const { entries, quarantined } = reconciled;
  const quarantinedExternal = external.filter(({ segmentId }) =>
    quarantined.has(segmentId),
  );
  // Validate claims omitted from billing against the independent external inventory.
  if (quarantinedExternal.length) {
    const validation = reportExternalInventory(
      { ...reportWindow(binding, external), entries },
      { execution: () => false },
    );
    if (validation.kind === "rejected") return invalidProjection(validation);
  }
  const independentlyDeclared = external.filter(
    ({ segmentId }) => !quarantined.has(segmentId),
  );
  const billed = (segmentId: string) =>
    !quarantined.has(segmentId) && !comparison?.has(segmentId);
  const eligible = [
    ...expectedRunner,
    ...independentlyDeclared.filter(({ segmentId }) => billed(segmentId)),
  ];
  const result = reportExternalInventory(
    {
      ...reportWindow(binding, eligible),
      entries: [
        ...entries.filter(({ segmentId }) => billed(segmentId)),
        ...receipts.entries,
      ],
    },
    { execution: receipts.confirms },
  );
  if (result.kind === "rejected") return invalidProjection(result);
  const missing = actorCoverage(binding, independentlyDeclared)!;
  const unpriced = new Set(
    entries
      .filter(({ chargeUsd }) => chargeUsd === null)
      .map(({ segmentId }) => segmentId),
  );
  for (const { category, segmentId } of external) {
    if (category === "execution") continue;
    const disposition = comparison?.get(segmentId);
    if (
      quarantined.has(segmentId) ||
      disposition === "quarantined" ||
      (disposition === "duplicate" && unpriced.has(segmentId))
    )
      missing.add(category);
  }
  const knownExecutionUsd = observedExecutionSubtotal(binding, receipts);
  const externalRows = imports.filter(({ segmentId }) => billed(segmentId));
  // Disputed claims still require coverage, so expose them without measurement.
  const declaredExternal = independentlyDeclared.filter(
    ({ segmentId }) => comparison?.get(segmentId) !== "duplicate",
  );
  const rows = {
    external: externalRows,
    declaredExternal,
    quarantinedExternal,
  };
  if (!missing.size && !receipts.incomplete && !receipts.inventoryMismatch)
    return {
      summary: Object.freeze({ ...result, knownExecutionUsd }),
      ...rows,
    };
  const summary = Object.freeze({
    ...result,
    allInUsd: null,
    approvalToAcceptanceUsd: null,
    executionUsd:
      receipts.inventoryMismatch ||
      (receipts.incomplete && !expectedRunner.length)
        ? null
        : result.executionUsd,
    knownExecutionUsd,
    planningUsd:
      missing.has("planning") || missing.has("plan-review")
        ? null
        : result.planningUsd,
    coordinationUsd: missing.has("coordination")
      ? null
      : result.coordinationUsd,
    setupUsd: missing.has("setup") ? null : result.setupUsd,
    manualUsd: missing.has("manual") ? null : result.manualUsd,
  });
  return { summary, ...rows };
}

export function projectTeamUsage(
  binding: TeamBinding,
  imports: readonly ImportedUsage[],
  execution: ExecutionEvidence,
) {
  return projectTeamUsageWithRows(binding, imports, execution).summary;
}
