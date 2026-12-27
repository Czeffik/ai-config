import {
  aggregateCommand,
  comparisonCommand,
  externalCommand,
  historicalTrace,
  reconcileCommand,
  recordCommand,
} from "./validation.js";

/** Pure accounting of independently supplied evidence; no outcome is an acceptance receipt. */
export type Identity = Readonly<{
  runId: string;
  approvedRef: string;
  scope: "card" | "stage" | "planning";
  scopeId: string;
  role:
    | "planner"
    | "coordinator"
    | "setup"
    | "manual"
    | "implementer"
    | "reviewer"
    | "correction"
    | "conflict-resolution";
  assignmentId: string;
  attemptId: string;
  segmentId: string;
}>;
type Count = number | null;
export type Observation = Readonly<{
  identity: Identity;
  receiptId: string;
  mode: "incremental" | "cumulative";
  epoch: string;
  sequence: number;
  input: Count;
  cachedInput: Count;
  output: Count;
  reasoning: Count;
  context: Count;
  chargeUsd: string | null;
}>;
type Segment = Readonly<{
  identity: Identity;
  input: Count;
  cachedInput: Count;
  output: Count;
  reasoning: Count;
  contextHighWater: Count;
  observedContextHighWater: Count;
  chargeUsd: string | null;
  knownChargeUsd: string | null;
}>;
const rejected = Object.freeze({ kind: "rejected" as const });
const amountPattern = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
function addAmounts(values: readonly string[]): string {
  const scale = Math.max(0, ...values.map((v) => v.split(".")[1]?.length ?? 0));
  const total = values.reduce((sum, value) => {
    const [whole = "0", fraction = ""] = value.split(".");
    return sum + BigInt(whole + fraction.padEnd(scale, "0"));
  }, 0n);
  return decimal(total, scale);
}
function decimal(value: bigint, scale: number): string {
  if (!scale) return value.toString();
  const digits = value.toString().padStart(scale + 1, "0");
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return digits.slice(0, -scale) + (fraction ? `.${fraction}` : "");
}
function validCount(value: Count): boolean {
  return value === null || (Number.isSafeInteger(value) && value >= 0);
}
function identityKey(identity: Identity): string {
  return JSON.stringify([
    identity.runId,
    identity.approvedRef,
    identity.scope,
    identity.scopeId,
    identity.role,
    identity.assignmentId,
    identity.attemptId,
    identity.segmentId,
  ]);
}
function fingerprint(value: Observation): string {
  return JSON.stringify([
    identityKey(value.identity),
    value.mode,
    value.epoch,
    value.sequence,
    value.input,
    value.cachedInput,
    value.output,
    value.reasoning,
    value.context,
    value.chargeUsd === null ? null : addAmounts([value.chargeUsd]),
  ]);
}
const fields = ["input", "cachedInput", "output", "reasoning"] as const;

type SegmentObservations = [Observation, ...Observation[]];

function validateReconciliationInput(
  command: Readonly<{ observations: readonly Observation[] }>,
) {
  if (!reconcileCommand.safeParse(command).success) return rejected;
  const receipts = new Map<string, string>();
  const groups = new Map<string, SegmentObservations>();
  for (const o of command.observations) {
    if (
      !o.receiptId ||
      !o.epoch ||
      !Number.isSafeInteger(o.sequence) ||
      o.sequence < 0 ||
      Object.values(o.identity).some((v) => !v) ||
      !fields.every((f) => validCount(o[f])) ||
      !validCount(o.context) ||
      (o.chargeUsd !== null && !amountPattern.test(o.chargeUsd)) ||
      (o.cachedInput !== null && o.input !== null && o.cachedInput > o.input) ||
      (o.reasoning !== null && o.output !== null && o.reasoning > o.output)
    )
      return rejected;
    const signature = fingerprint(o);
    const previous = receipts.get(o.receiptId);
    if (previous !== undefined) {
      if (previous !== signature) return rejected;
      continue;
    }
    receipts.set(o.receiptId, signature);
    const key = identityKey(o.identity);
    const group = groups.get(key);
    if (group) group.push(o);
    else groups.set(key, [o]);
  }
  return { kind: "validated" as const, groups };
}

const components = [
  ["input", "cachedInput"],
  ["output", "reasoning"],
] as const;

function cumulativeTotalsRegressed(prior: Observation, current: Observation) {
  return (
    fields.some((field) => {
      const before = prior[field];
      const after = current[field];
      return before !== null && after !== null && after < before;
    }) ||
    components.some(([whole, component]) => {
      const before = prior[whole];
      const after = current[whole];
      const partBefore = prior[component];
      const partAfter = current[component];
      return (
        before !== null &&
        after !== null &&
        partBefore !== null &&
        partAfter !== null &&
        partAfter - partBefore > after - before
      );
    }) ||
    components.some(([whole, component]) => {
      const part = prior[component];
      const total = current[whole];
      return part !== null && total !== null && part > total;
    }) ||
    (prior.chargeUsd !== null &&
      current.chargeUsd !== null &&
      compareAmounts(current.chargeUsd, prior.chargeUsd) < 0)
  );
}

function validateSegmentEpochs(observations: readonly Observation[]) {
  const epochs = new Map<string, Observation[]>();
  const seenSequences = new Set<number>();
  let lastEpoch = "";
  const closedEpochs = new Set<string>();
  for (const o of observations) {
    if (seenSequences.has(o.sequence)) return rejected;
    seenSequences.add(o.sequence);
    if (lastEpoch && o.epoch !== lastEpoch) closedEpochs.add(lastEpoch);
    if (closedEpochs.has(o.epoch)) return rejected;
    lastEpoch = o.epoch;
    const group = epochs.get(o.epoch) ?? [];
    if (group.length && group[0]?.mode !== o.mode) return rejected;
    if (
      o.mode === "cumulative" &&
      (violatesComponentBounds([...group, o]) ||
        group.some((prior) => cumulativeTotalsRegressed(prior, o)))
    )
      return rejected;
    group.push(o);
    epochs.set(o.epoch, group);
  }
  return { kind: "validated" as const, epochs };
}

function segmentTotals(
  observations: Readonly<SegmentObservations>,
  epochs: ReadonlyMap<string, readonly Observation[]>,
): Segment {
  function total(field: (typeof fields)[number]): Count {
    let sum = 0;
    for (const group of epochs.values()) {
      if (group[0]?.mode === "cumulative") {
        const final = group.at(-1)?.[field] ?? null;
        if (final === null) return null;
        sum += final;
      } else {
        for (const observation of group) {
          const value = observation[field];
          if (value === null) return null;
          sum += value;
        }
      }
    }
    return Number.isSafeInteger(sum) ? sum : null;
  }
  const charges: string[] = [];
  let unknownCharge = false;
  for (const group of epochs.values()) {
    if (
      group[0]?.mode === "cumulative"
        ? group.at(-1)?.chargeUsd === null
        : group.some((o) => o.chargeUsd === null)
    )
      unknownCharge = true;
    const known = group
      .map((o) => o.chargeUsd)
      .filter((value): value is string => value !== null);
    if (group[0]?.mode === "cumulative") {
      const latest = known.at(-1);
      if (latest !== undefined) charges.push(latest);
    } else charges.push(...known);
  }
  const contexts = observations.map((o) => o.context);
  return Object.freeze({
    identity: Object.freeze({ ...observations[0].identity }),
    input: total("input"),
    cachedInput: total("cachedInput"),
    output: total("output"),
    reasoning: total("reasoning"),
    contextHighWater: !contexts.every((n) => n !== null)
      ? null
      : Math.max(...contexts),
    observedContextHighWater: contexts.some((n) => n !== null)
      ? Math.max(...contexts.filter((n): n is number => n !== null))
      : null,
    chargeUsd: unknownCharge ? null : addAmounts(charges),
    knownChargeUsd: charges.length ? addAmounts(charges) : null,
  });
}

export function reconcileSegments(
  command: Readonly<{ observations: readonly Observation[] }>,
): Readonly<
  { kind: "rejected" } | { kind: "reconciled"; segments: readonly Segment[] }
> {
  const input = validateReconciliationInput(command);
  if (input.kind === "rejected") return input;
  const segments: Segment[] = [];
  for (const observations of input.groups.values()) {
    observations.sort((a, b) => a.sequence - b.sequence);
    const result = validateSegmentEpochs(observations);
    if (result.kind === "rejected") return result;
    segments.push(segmentTotals(observations, result.epochs));
  }
  return Object.freeze({
    kind: "reconciled",
    segments: Object.freeze(segments),
  });
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
    .join(",")}}`;
}
function normalized<T extends { chargeUsd: string | null }>(value: T): T {
  return {
    ...value,
    chargeUsd: value.chargeUsd === null ? null : addAmounts([value.chargeUsd]),
  };
}
/** A cumulative component and its complement cannot decrease, including across unknown readings. */
function violatesComponentBounds(
  observations: readonly Observation[],
): boolean {
  return components.some(([whole, component]) => {
    let highestWhole = 0;
    let componentMinimum = 0;
    let complementMinimum = 0;
    for (const observation of observations) {
      const total = observation[whole];
      const part = observation[component];
      if (total !== null) highestWhole = Math.max(highestWhole, total);
      if (part !== null) {
        componentMinimum = Math.max(componentMinimum, part);
        complementMinimum = Math.max(complementMinimum, highestWhole - part);
      }
      if (
        total !== null &&
        BigInt(componentMinimum) + BigInt(complementMinimum) > BigInt(total)
      )
        return true;
    }
    return false;
  });
}
function compareAmounts(a: string, b: string): number {
  const scale = Math.max(
    a.split(".")[1]?.length ?? 0,
    b.split(".")[1]?.length ?? 0,
  );
  const integer = (v: string) => {
    const [whole = "0", fraction = ""] = v.split(".");
    return BigInt(whole + fraction.padEnd(scale, "0"));
  };
  return integer(a) < integer(b) ? -1 : integer(a) > integer(b) ? 1 : 0;
}
const rates: Readonly<Record<string, readonly [number, number, number]>> = {
  "gpt-6.3-astra": [800, 40, 4000],
  "gpt-6.2-astra": [800, 40, 4000],
  "gpt-6.2-sol": [200, 10, 1000],
  "gpt-6-astra": [1000, 100, 5000],
  "gpt-6.1-terra": [100, 5, 500],
  "gpt-6-luna": [10, 1, 50],
};
type HistoricalTrace = Readonly<{
  model: string;
  turns: number;
  delegated: boolean;
  input: Count;
  cachedInput: Count;
  output: Count;
  cacheWriteInput: Count;
}>;

function validateHistoricalInput(trace: HistoricalTrace) {
  if (!historicalTrace.safeParse(trace).success) return null;
  const rate = Object.hasOwn(rates, trace.model)
    ? rates[trace.model]
    : undefined;
  const { input, cachedInput, output, cacheWriteInput } = trace;
  if (
    !rate ||
    trace.turns !== 1 ||
    trace.delegated ||
    input === null ||
    cachedInput === null ||
    output === null ||
    cacheWriteInput !== 0 ||
    ![input, cachedInput, output].every(validCount) ||
    cachedInput > input ||
    input > 100000
  )
    return null;
  return { input, cachedInput, output, rate };
}

export function estimateHistorical(
  trace: HistoricalTrace,
): Readonly<
  | { kind: "unavailable" }
  | { kind: "estimated"; amountUsd: string; asOf: string; basis: string }
> {
  const validated = validateHistoricalInput(trace);
  if (!validated) return Object.freeze({ kind: "unavailable" });
  const { input, cachedInput, output, rate } = validated;
  const units =
    BigInt(input - cachedInput) * BigInt(rate[0]) +
    BigInt(cachedInput) * BigInt(rate[1]) +
    BigInt(output) * BigInt(rate[2]);
  return Object.freeze({
    kind: "estimated",
    amountUsd: decimal(units, 8),
    asOf: "2026-12-13",
    basis:
      "OpenAI Standard short-context API equivalent, 2026-11-29 (GPT-6.3 Astra 2026-12-13)",
  });
}
type Run = Readonly<{
  id: string;
  status: "failed" | "abandoned" | "accepted" | "in-progress";
  chargeUsd: string | null;
  receiptId: string;
  acceptedHead: string | null;
  verified: boolean;
  ownerAccepted: boolean;
}>;
export type ComparisonEvidence = Readonly<{
  acceptance: (runId: string, head: string) => boolean;
  comparableGates: (runIds: readonly string[]) => boolean;
  charge: (runId: string, receiptId: string, amountUsd: string) => boolean;
}>;
type ComparisonCommand = Readonly<{
  expectedRunIds: readonly string[];
  runs: readonly Run[];
  equalGates: boolean;
}>;

function validateComparisonInput(
  command: ComparisonCommand,
  evidence: ComparisonEvidence,
) {
  if (
    !comparisonCommand.safeParse(command).success ||
    !evidence ||
    typeof evidence.acceptance !== "function" ||
    typeof evidence.comparableGates !== "function" ||
    typeof evidence.charge !== "function"
  )
    return rejected;
  const expected = new Set(command.expectedRunIds);
  if (
    expected.size !== command.expectedRunIds.length ||
    [...expected].some((id) => !id)
  )
    return rejected;
  const runs = new Map<string, Run>();
  const receipts = new Map<string, string>();
  for (const run of command.runs) {
    if (
      !expected.has(run.id) ||
      !run.receiptId ||
      (run.chargeUsd !== null && !amountPattern.test(run.chargeUsd)) ||
      (run.acceptedHead !== null && !run.acceptedHead) ||
      (run.ownerAccepted &&
        (run.acceptedHead === null ||
          !run.verified ||
          run.status !== "accepted"))
    )
      return rejected;
    const signature = JSON.stringify([
      run.id,
      run.status,
      run.chargeUsd === null ? null : addAmounts([run.chargeUsd]),
      run.acceptedHead,
      run.verified,
      run.ownerAccepted,
    ]);
    if (
      (receipts.has(run.receiptId) &&
        receipts.get(run.receiptId) !== signature) ||
      (runs.has(run.id) &&
        canonical(normalized(runs.get(run.id)!)) !== canonical(normalized(run)))
    )
      return rejected;
    receipts.set(run.receiptId, signature);
    runs.set(run.id, run);
  }
  return { kind: "validated" as const, runs, expected };
}

export function reportComparison(
  command: ComparisonCommand,
  evidence: ComparisonEvidence,
): Readonly<
  | { kind: "rejected" }
  | {
      kind: "reported";
      totalUsd: string | null;
      accepted: number;
      costPerAcceptanceUsd: string | null;
      costPerAcceptance: Readonly<{
        totalUsd: string;
        accepted: number;
      }> | null;
      savingsEligible: boolean;
      failures: number | null;
      abandoned: number | null;
    }
> {
  const input = validateComparisonInput(command, evidence);
  if (input.kind === "rejected") return input;
  const { runs, expected } = input;
  const complete =
    runs.size === expected.size &&
    [...runs.values()].every(
      (run) =>
        run.chargeUsd !== null &&
        evidence.charge(run.id, run.receiptId, addAmounts([run.chargeUsd])),
    );
  const totalUsd = complete
    ? addAmounts([...runs.values()].map((run) => run.chargeUsd!))
    : null;
  const acceptance = new Map<string, boolean>();
  for (const run of runs.values()) {
    if (run.acceptedHead !== null && run.verified && run.ownerAccepted)
      acceptance.set(run.id, evidence.acceptance(run.id, run.acceptedHead));
  }
  const heads = [...runs.values()]
    .filter((run) => acceptance.get(run.id) === true)
    .map((run) => run.acceptedHead!);
  if (new Set(heads).size !== heads.length) return rejected;
  const accepted = heads.length;
  const costPerAcceptanceUsd =
    totalUsd !== null && accepted ? divideAmount(totalUsd, accepted) : null;
  return Object.freeze({
    kind: "reported",
    totalUsd,
    accepted,
    costPerAcceptanceUsd,
    costPerAcceptance:
      totalUsd !== null && accepted
        ? Object.freeze({ totalUsd, accepted })
        : null,
    savingsEligible:
      complete &&
      command.equalGates &&
      accepted > 0 &&
      [...runs.values()].every(
        (run) =>
          run.status !== "in-progress" &&
          (run.status !== "accepted" ||
            (run.ownerAccepted &&
              run.verified &&
              run.acceptedHead !== null &&
              acceptance.get(run.id) === true)),
      ) &&
      evidence.comparableGates([...expected]),
    failures:
      runs.size === expected.size
        ? [...runs.values()].filter((run) => run.status === "failed").length
        : null,
    abandoned:
      runs.size === expected.size
        ? [...runs.values()].filter((run) => run.status === "abandoned").length
        : null,
  });
}
function divideAmount(amount: string, divisor: number): string | null {
  const [whole = "0", fraction = ""] = amount.split(".");
  let numerator = BigInt(whole + fraction);
  let denominator = BigInt(divisor);
  let scale = fraction.length;
  while (numerator % denominator !== 0n && scale < fraction.length + 30) {
    numerator *= 10n;
    scale++;
  }
  return numerator % denominator === 0n
    ? decimal(numerator / denominator, scale)
    : null;
}

type ExternalEntry = Readonly<{
  sessionId: string;
  segmentId: string;
  runId: string;
  planningRevision: string;
  approvedRef: string | null;
  attemptId: string;
  source: string;
  start: number;
  end: number;
  category:
    | "planning"
    | "plan-review"
    | "coordination"
    | "setup"
    | "manual"
    | "execution";
  chargeUsd: string | null;
  runnerReceiptId: string | null;
}>;
type ExternalIdentity = Omit<ExternalEntry, "chargeUsd" | "runnerReceiptId">;
type Window = Readonly<{ start: number; end: number }>;
type ExternalInventoryCommand = Readonly<{
  inventory: readonly ExternalIdentity[];
  verifiedPlans: readonly Readonly<{
    runId: string;
    planningRevision: string;
    approvedRef: string;
  }>[];
  entries: readonly ExternalEntry[];
  coordinator: "absent" | "present" | "unknown";
  allIn: Window;
  approvalToAcceptance: Window;
}>;
type ExternalEvidence = Readonly<{
  execution: (entry: ExternalEntry) => boolean;
}>;

function validateExternalInventoryInput(
  command: ExternalInventoryCommand,
  evidence: ExternalEvidence,
) {
  if (
    !externalCommand.safeParse(command).success ||
    !evidence ||
    typeof evidence.execution !== "function"
  )
    return rejected;
  if (
    !Array.isArray(command.inventory) ||
    !Array.isArray(command.entries) ||
    !Array.isArray(command.verifiedPlans) ||
    !["absent", "present", "unknown"].includes(command.coordinator)
  )
    return rejected;
  const categories: readonly string[] = [
    "planning",
    "plan-review",
    "coordination",
    "setup",
    "manual",
    "execution",
  ];
  if (
    command.inventory.some(
      (entry) => !entry || !categories.includes(entry.category),
    ) ||
    command.entries.some(
      (entry) => !entry || !categories.includes(entry.category),
    )
  )
    return rejected;
  const { allIn, approvalToAcceptance } = command;
  const validWindow = (w: Window) =>
    Number.isSafeInteger(w.start) &&
    Number.isSafeInteger(w.end) &&
    w.start < w.end;
  if (
    !validWindow(allIn) ||
    !validWindow(approvalToAcceptance) ||
    approvalToAcceptance.start < allIn.start ||
    approvalToAcceptance.end > allIn.end
  )
    return rejected;
  const plans = new Map<string, string>();
  for (const plan of command.verifiedPlans) {
    const key = JSON.stringify([plan.runId, plan.planningRevision]);
    if (
      !plan.runId ||
      !plan.planningRevision ||
      !plan.approvedRef ||
      plans.has(key)
    )
      return rejected;
    plans.set(key, plan.approvedRef);
  }
  const expected = new Map<string, ExternalIdentity>();
  for (const entry of command.inventory) {
    if (
      !entry.segmentId ||
      !entry.sessionId ||
      !entry.runId ||
      !entry.planningRevision ||
      !entry.attemptId ||
      !entry.source ||
      entry.approvedRef === "" ||
      !validWindow(entry) ||
      entry.start < allIn.start ||
      entry.end > allIn.end ||
      expected.has(entry.segmentId)
    )
      return rejected;
    const plan = plans.get(
      JSON.stringify([entry.runId, entry.planningRevision]),
    );
    if ((plan ?? null) !== entry.approvedRef) return rejected;
    expected.set(entry.segmentId, entry);
  }
  const declared = [...expected.values()];
  for (let i = 0; i < declared.length; i++)
    for (let j = i + 1; j < declared.length; j++) {
      const a = declared[i]!;
      const b = declared[j]!;
      if (a.sessionId === b.sessionId && a.start < b.end && b.start < a.end)
        return rejected;
    }
  return {
    kind: "validated" as const,
    declared,
    expected,
    approvalToAcceptance,
  };
}

function validateExternalEntries(
  command: ExternalInventoryCommand,
  evidence: ExternalEvidence,
  expected: ReadonlyMap<string, ExternalIdentity>,
  declared: readonly ExternalIdentity[],
) {
  const identitySignature = (e: ExternalIdentity) =>
    JSON.stringify([
      e.sessionId,
      e.segmentId,
      e.runId,
      e.planningRevision,
      e.approvedRef,
      e.attemptId,
      e.source,
      e.start,
      e.end,
      e.category,
    ]);
  const entries = new Map<string, ExternalEntry>();
  const runnerReceipts = new Map<string, string>();
  for (const entry of command.entries) {
    const declaration = expected.get(entry.segmentId);
    if (
      !declaration ||
      (entry.chargeUsd !== null && !amountPattern.test(entry.chargeUsd)) ||
      (entry.category !== "execution" && entry.runnerReceiptId !== null) ||
      (entry.category === "execution" &&
        (entry.source !== "runner" ||
          entry.approvedRef === null ||
          !entry.runnerReceiptId ||
          !evidence.execution(normalized(entry)))) ||
      identitySignature(declaration) !== identitySignature(entry) ||
      (entry.chargeUsd !== null && !amountPattern.test(entry.chargeUsd))
    )
      return rejected;
    if (entry.category === "execution" && entry.runnerReceiptId !== null) {
      const existing = runnerReceipts.get(entry.runnerReceiptId);
      if (existing !== undefined && existing !== entry.segmentId)
        return rejected;
      runnerReceipts.set(entry.runnerReceiptId, entry.segmentId);
    }
    const prior = entries.get(entry.segmentId);
    if (prior && canonical(normalized(prior)) !== canonical(normalized(entry)))
      return rejected;
    entries.set(entry.segmentId, entry);
  }
  const observations = [...entries.values()];
  if (
    command.coordinator === "absent" &&
    declared.some((e) => e.category === "coordination")
  )
    return rejected;
  if (
    command.coordinator === "present" &&
    !declared.some((e) => e.category === "coordination")
  )
    return rejected;
  return { kind: "validated" as const, entries, observations };
}

export function reportExternalInventory(
  command: ExternalInventoryCommand,
  evidence: ExternalEvidence,
): Readonly<
  | { kind: "rejected" }
  | {
      kind: "reported";
      allInUsd: string | null;
      planningUsd: string | null;
      executionUsd: string | null;
      coordinationUsd: string | null;
      setupUsd: string | null;
      manualUsd: string | null;
      approvalToAcceptanceUsd: string | null;
    }
> {
  const input = validateExternalInventoryInput(command, evidence);
  if (input.kind === "rejected") return input;
  const { declared, expected, approvalToAcceptance } = input;
  const verified = validateExternalEntries(
    command,
    evidence,
    expected,
    declared,
  );
  if (verified.kind === "rejected") return verified;
  const { entries, observations } = verified;
  const complete = entries.size === expected.size;
  function subtotal(selected: ExternalEntry[], known: boolean): string | null {
    return known && selected.every((e) => e.chargeUsd !== null)
      ? addAmounts(selected.map((e) => e.chargeUsd!))
      : null;
  }
  function categoryTotal(category: ExternalEntry["category"]): string | null {
    const group = declared.filter((e) => e.category === category);
    if (category === "coordination" && command.coordinator === "unknown")
      return null;
    return subtotal(
      observations.filter((e) => e.category === category),
      group.every((e) => entries.has(e.segmentId)),
    );
  }
  const planning = observations.filter(
    (e) => e.category === "planning" || e.category === "plan-review",
  );
  const within = observations.filter(
    (e) =>
      e.start >= approvalToAcceptance.start &&
      e.end <= approvalToAcceptance.end,
  );
  const crosses = declared.some(
    (e) =>
      e.start < approvalToAcceptance.end &&
      e.end > approvalToAcceptance.start &&
      !(
        e.start >= approvalToAcceptance.start &&
        e.end <= approvalToAcceptance.end
      ),
  );
  return Object.freeze({
    kind: "reported",
    allInUsd: subtotal(
      observations,
      complete && command.coordinator !== "unknown",
    ),
    planningUsd: subtotal(
      planning,
      declared
        .filter(
          (e) => e.category === "planning" || e.category === "plan-review",
        )
        .every((e) => entries.has(e.segmentId)),
    ),
    executionUsd: categoryTotal("execution"),
    coordinationUsd: categoryTotal("coordination"),
    setupUsd: categoryTotal("setup"),
    manualUsd: categoryTotal("manual"),
    approvalToAcceptanceUsd: subtotal(
      within,
      command.coordinator !== "unknown" &&
        !crosses &&
        declared
          .filter(
            (e) =>
              e.start >= approvalToAcceptance.start &&
              e.end <= approvalToAcceptance.end,
          )
          .every((e) => entries.has(e.segmentId)),
    ),
  });
}

type Settings = Readonly<{ model: string | null; effort: string | null }>;
type Durations = Readonly<{
  run: Count;
  role: Count;
  queue: Count;
  model: Count;
  check: Count;
  humanWait: Count;
  operatorEffort: Count;
}>;
type Tools = Readonly<{
  read: Count;
  write: Count;
  execute: Count;
  other: Count;
}>;
export type UsageRecord = Readonly<{
  identity: Identity;
  requested: Settings;
  observed: Settings;
  durations: Durations;
  tools: Tools;
  contextHighWater: Count;
}>;
function validateUsageRecordInput(command: Readonly<{ record: UsageRecord }>) {
  if (!recordCommand.safeParse(command).success) return null;
  const { record } = command;
  if (
    Object.keys(record.tools).sort().join(",") !== "execute,other,read,write" ||
    Object.values(record.identity).some((value) => !value) ||
    [
      ...Object.values(record.durations),
      ...Object.values(record.tools),
      record.contextHighWater,
    ].some((value) => !validCount(value)) ||
    [
      ...Object.values(record.requested),
      ...Object.values(record.observed),
    ].some((value) => value === "")
  )
    return null;
  return record;
}

export function recordUsage(
  command: Readonly<{ record: UsageRecord }>,
): Readonly<{ kind: "rejected" } | { kind: "recorded"; record: UsageRecord }> {
  const record = validateUsageRecordInput(command);
  if (!record) return rejected;
  return Object.freeze({
    kind: "recorded",
    record: Object.freeze({
      identity: Object.freeze({ ...record.identity }),
      requested: Object.freeze({ ...record.requested }),
      observed: Object.freeze({ ...record.observed }),
      durations: Object.freeze({ ...record.durations }),
      tools: Object.freeze({ ...record.tools }),
      contextHighWater: record.contextHighWater,
    }),
  });
}

type RollupEntry = Readonly<{
  record: UsageRecord;
  input: Count;
  cachedInput: Count;
  output: Count;
  reasoning: Count;
  chargeUsd: string | null;
  knownChargeUsd: string | null;
  observedContextHighWater: Count;
  estimate: Readonly<{
    kind?: "estimated";
    amountUsd: string;
    basis: string;
    asOf: string;
  }> | null;
}>;
type Rollup = Readonly<{
  key: string;
  input: Count;
  cachedInput: Count;
  output: Count;
  reasoning: Count;
  chargeUsd: string | null;
  contextHighWater: Count;
  observedContextHighWater: Count;
  knownChargeUsd: string | null;
  estimateComplete: boolean;
  historicalEstimates: readonly Readonly<{
    basis: string;
    asOf: string;
    knownUsd: string;
    observations: number;
  }>[];
  runDuration: Count;
  role: Count;
  queue: Count;
  model: Count;
  check: Count;
  humanWait: Count;
  operatorEffort: Count;
  read: Count;
  write: Count;
  execute: Count;
  other: Count;
}>;
type AggregateCommand = Readonly<{
  expected: readonly Identity[];
  entries: readonly RollupEntry[];
}>;

function validateAggregateInput(command: AggregateCommand) {
  if (!aggregateCommand.safeParse(command).success) return rejected;
  const expected = new Map<string, Identity>();
  for (const id of command.expected) {
    const key = identityKey(id);
    if (Object.values(id).some((v) => !v) || expected.has(key)) return rejected;
    expected.set(key, id);
  }
  const signature = (entry: RollupEntry) =>
    canonical(
      normalized({
        ...entry,
        knownChargeUsd:
          entry.knownChargeUsd === null
            ? null
            : addAmounts([entry.knownChargeUsd]),
        estimate:
          entry.estimate === null
            ? null
            : {
                basis: entry.estimate.basis,
                asOf: entry.estimate.asOf,
                amountUsd: addAmounts([entry.estimate.amountUsd]),
              },
      }),
    );
  const entries = new Map<string, RollupEntry>();
  for (const e of command.entries) {
    const key = identityKey(e.record.identity);
    if (
      !expected.has(key) ||
      recordUsage({ record: e.record }).kind === "rejected" ||
      !validCount(e.observedContextHighWater) ||
      (e.knownChargeUsd !== null && !amountPattern.test(e.knownChargeUsd)) ||
      (e.chargeUsd !== null && !amountPattern.test(e.chargeUsd)) ||
      (e.chargeUsd !== null &&
        (e.knownChargeUsd === null ||
          compareAmounts(e.chargeUsd, e.knownChargeUsd) !== 0)) ||
      (e.record.contextHighWater !== null &&
        e.observedContextHighWater !== e.record.contextHighWater) ||
      !validCount(e.input) ||
      !validCount(e.cachedInput) ||
      !validCount(e.reasoning) ||
      (e.input !== null && e.cachedInput !== null && e.cachedInput > e.input) ||
      (e.output !== null && e.reasoning !== null && e.reasoning > e.output) ||
      !validCount(e.output) ||
      (e.chargeUsd !== null && !amountPattern.test(e.chargeUsd)) ||
      (e.estimate !== null &&
        (!amountPattern.test(e.estimate.amountUsd) ||
          !e.estimate.basis ||
          !/^\d{4}-\d{2}-\d{2}$/.test(e.estimate.asOf)))
    )
      return rejected;
    const prior = entries.get(key);
    if (prior && signature(prior) !== signature(e)) return rejected;
    entries.set(key, e);
  }
  return { kind: "validated" as const, expected, entries };
}

function historicalTotals(known: readonly RollupEntry[]) {
  const estimateGroups = new Map<
    string,
    { basis: string; asOf: string; amounts: string[] }
  >();
  for (const e of known)
    if (e.estimate) {
      const key = JSON.stringify([e.estimate.basis, e.estimate.asOf]);
      const group = estimateGroups.get(key) ?? {
        basis: e.estimate.basis,
        asOf: e.estimate.asOf,
        amounts: [],
      };
      group.amounts.push(e.estimate.amountUsd);
      estimateGroups.set(key, group);
    }
  return Object.freeze(
    [...estimateGroups.values()].map((group) =>
      Object.freeze({
        basis: group.basis,
        asOf: group.asOf,
        knownUsd: addAmounts(group.amounts),
        observations: group.amounts.length,
      }),
    ),
  );
}

function totalRunDuration(known: readonly RollupEntry[], complete: boolean) {
  if (!complete) return null;
  const uniqueRuns = new Map<string, number>();
  for (const entry of known) {
    const id = entry.record.identity.runId;
    const value = entry.record.durations.run;
    if (value === null || (uniqueRuns.has(id) && uniqueRuns.get(id) !== value))
      return null;
    uniqueRuns.set(id, value);
  }
  const total = [...uniqueRuns.values()].reduce((sum, value) => sum + value, 0);
  return Number.isSafeInteger(total) ? total : null;
}

function summarizeRollup(
  key: string,
  ids: readonly Identity[],
  entries: ReadonlyMap<string, RollupEntry>,
): Rollup {
  const values = ids.map((id) => entries.get(identityKey(id)));
  const complete = values.every((v) => v !== undefined);
  const known = values.filter((v): v is RollupEntry => v !== undefined);
  const sum = (getter: (e: RollupEntry) => Count): Count => {
    const numbers = known.map(getter);
    if (!complete || !numbers.every((n) => n !== null)) return null;
    const result = numbers.reduce((a, b) => a + b, 0);
    return Number.isSafeInteger(result) ? result : null;
  };
  const contexts = known.map((e) => e.record.contextHighWater);
  const observedContexts = known
    .map((e) => e.observedContextHighWater)
    .filter((n): n is number => n !== null);
  const knownCharges = known
    .map((e) => e.knownChargeUsd)
    .filter((n): n is string => n !== null);
  const historicalEstimates = historicalTotals(known);
  const runDuration = totalRunDuration(known, complete);
  const charges = known.map((entry) => entry.chargeUsd);
  return Object.freeze({
    key,
    input: sum((e) => e.input),
    cachedInput: sum((e) => e.cachedInput),
    reasoning: sum((e) => e.reasoning),
    output: sum((e) => e.output),
    chargeUsd:
      !complete || !charges.every((amount) => amount !== null)
        ? null
        : addAmounts(charges),
    knownChargeUsd: knownCharges.length ? addAmounts(knownCharges) : null,
    observedContextHighWater: observedContexts.length
      ? Math.max(...observedContexts)
      : null,
    estimateComplete: complete && known.every((e) => e.estimate !== null),
    historicalEstimates,
    contextHighWater:
      !complete || !contexts.every((n) => n !== null)
        ? null
        : Math.max(...contexts),
    runDuration,
    role: sum((e) => e.record.durations.role),
    queue: sum((e) => e.record.durations.queue),
    model: sum((e) => e.record.durations.model),
    check: sum((e) => e.record.durations.check),
    humanWait: sum((e) => e.record.durations.humanWait),
    operatorEffort: sum((e) => e.record.durations.operatorEffort),
    read: sum((e) => e.record.tools.read),
    write: sum((e) => e.record.tools.write),
    execute: sum((e) => e.record.tools.execute),
    other: sum((e) => e.record.tools.other),
  });
}

/** Durations other than runDuration are summed segment work, not wall-clock elapsed time. */
export function aggregateUsage(command: AggregateCommand): Readonly<
  | { kind: "rejected" }
  | {
      kind: "aggregated";
      segments: readonly Rollup[];
      roles: readonly Rollup[];
      scopes: readonly Rollup[];
      runs: readonly Rollup[];
      comparison: Rollup | null;
    }
> {
  const input = validateAggregateInput(command);
  if (input.kind === "rejected") return input;
  const { entries, expected } = input;
  const roll = (keyOf: (id: Identity) => string): readonly Rollup[] => {
    const groups = new Map<string, Identity[]>();
    for (const id of expected.values()) {
      const key = keyOf(id);
      groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    return Object.freeze(
      [...groups].map(([key, ids]) => summarizeRollup(key, ids, entries)),
    );
  };
  return Object.freeze({
    kind: "aggregated",
    segments: roll(identityKey),
    roles: roll((i) =>
      JSON.stringify([i.runId, i.approvedRef, i.scope, i.scopeId, i.role]),
    ),
    scopes: roll((i) =>
      JSON.stringify([i.runId, i.approvedRef, i.scope, i.scopeId]),
    ),
    runs: roll((i) => i.runId),
    comparison: roll(() => "comparison")[0] ?? null,
  });
}
