import type {
  Identity,
  Observation,
  UsageRecord,
} from "../../../src/domain/usage/accounting.js";

export const reportKey = Buffer.alloc(32, 25);
export const identity: Identity = {
  runId: "private-run",
  approvedRef: "private-plan",
  scope: "card",
  scopeId: "private-card",
  role: "implementer",
  assignmentId: "private-assignment",
  attemptId: "private-attempt",
  segmentId: "private-segment",
};
export const observation: Observation = {
  identity,
  receiptId: "private-receipt",
  mode: "cumulative",
  epoch: "private-epoch",
  sequence: 1,
  input: 100,
  cachedInput: 20,
  output: 10,
  reasoning: null,
  context: null,
  chargeUsd: "3.00",
};
export const record: UsageRecord = {
  identity,
  requested: { model: "private-model-prompt", effort: "high" },
  observed: { model: null, effort: null },
  durations: {
    run: 250,
    role: 110,
    queue: 10,
    model: 90,
    check: 30,
    humanWait: 60,
    operatorEffort: null,
  },
  tools: { read: 3, write: 1, execute: 1, other: 0 },
  contextHighWater: null,
};
