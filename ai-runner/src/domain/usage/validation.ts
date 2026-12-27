import { z } from "zod";

const id = z.string().min(1);
const count = z.number().int().nonnegative().safe().nullable();
const amount = z
  .string()
  .regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/)
  .nullable();
const instant = z.number().int().safe();
const identity = z.strictObject({
  runId: id,
  approvedRef: id,
  scope: z.enum(["card", "stage", "planning"]),
  scopeId: id,
  role: z.enum([
    "planner",
    "coordinator",
    "setup",
    "manual",
    "implementer",
    "reviewer",
    "correction",
    "conflict-resolution",
  ]),
  assignmentId: id,
  attemptId: id,
  segmentId: id,
});
const observation = z.strictObject({
  identity,
  receiptId: id,
  mode: z.enum(["incremental", "cumulative"]),
  epoch: id,
  sequence: z.number().int().nonnegative().safe(),
  input: count,
  cachedInput: count,
  output: count,
  reasoning: count,
  context: count,
  chargeUsd: amount,
});
export const reconcileCommand = z.strictObject({
  observations: z.array(observation),
});
const run = z.strictObject({
  id,
  status: z.enum(["failed", "abandoned", "accepted", "in-progress"]),
  chargeUsd: amount,
  receiptId: id,
  acceptedHead: id.nullable(),
  verified: z.boolean(),
  ownerAccepted: z.boolean(),
});
export const comparisonCommand = z.strictObject({
  expectedRunIds: z.array(id),
  runs: z.array(run),
  equalGates: z.boolean(),
});
const category = z.enum([
  "planning",
  "plan-review",
  "coordination",
  "setup",
  "manual",
  "execution",
]);
const externalIdentity = z.strictObject({
  sessionId: id,
  segmentId: id,
  runId: id,
  planningRevision: id,
  approvedRef: id.nullable(),
  attemptId: id,
  source: id,
  start: instant,
  end: instant,
  category,
});
const externalEntry = externalIdentity.extend({
  chargeUsd: amount,
  runnerReceiptId: id.nullable(),
});
const window = z.strictObject({ start: instant, end: instant });
export const externalCommand = z.strictObject({
  inventory: z.array(externalIdentity),
  verifiedPlans: z.array(
    z.strictObject({ runId: id, planningRevision: id, approvedRef: id }),
  ),
  entries: z.array(externalEntry),
  coordinator: z.enum(["absent", "present", "unknown"]),
  allIn: window,
  approvalToAcceptance: window,
});
const settings = z.strictObject({
  model: id.nullable(),
  effort: id.nullable(),
});
const durations = z.strictObject({
  run: count,
  role: count,
  queue: count,
  model: count,
  check: count,
  humanWait: count,
  operatorEffort: count,
});
const tools = z.strictObject({
  read: count,
  write: count,
  execute: count,
  other: count,
});
const record = z.strictObject({
  identity,
  requested: settings,
  observed: settings,
  durations,
  tools,
  contextHighWater: count,
});
export const recordCommand = z.strictObject({ record });
const estimate = z.strictObject({
  kind: z.literal("estimated").optional(),
  amountUsd: amount.unwrap(),
  basis: id,
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const rollup = z.strictObject({
  record,
  input: count,
  cachedInput: count,
  output: count,
  reasoning: count,
  chargeUsd: amount,
  knownChargeUsd: amount,
  observedContextHighWater: count,
  estimate: estimate.nullable(),
});
export const aggregateCommand = z.strictObject({
  expected: z.array(identity),
  entries: z.array(rollup),
});
export const historicalTrace = z.strictObject({
  model: id,
  turns: z.number().int().nonnegative().safe(),
  delegated: z.boolean(),
  input: count,
  cachedInput: count,
  output: count,
  cacheWriteInput: count,
});

export {
  amount as usageAmount,
  count as usageCount,
  identity as usageIdentity,
};
