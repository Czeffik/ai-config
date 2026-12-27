import { usageImport, type UsageImport } from "../../domain/operations.js";
import { same } from "../../domain/coordination/identity.js";
import { authority, currentRun, type Authority } from "./ledger.js";
import { requireCurrent, type Storage, type Transaction } from "./storage.js";

type ReportingRole = Extract<
  UsageImport["role"],
  "planning" | "plan-review" | "external-coordinator"
>;
export type ExternalUsageBinding = Readonly<{
  runId: string;
  planRef: string;
  planningRevision: string;
  sessionId: string;
  attemptId: string;
  role: ReportingRole;
  sourceId: string;
  sourceDigest: string;
}>;
const bindingKey = (b: ExternalUsageBinding) => [
  b.runId,
  b.planRef,
  b.sessionId,
  b.attemptId,
];

function validateBinding(
  tx: Transaction,
  binding: ExternalUsageBinding,
  proof: Authority,
) {
  const run = currentRun(tx, binding.runId);
  const plan = run?.state.history.find(
    (entry) => entry.ref === binding.planRef,
  );
  requireCurrent(
    run &&
      plan?.review &&
      plan.approval &&
      String(plan.revision) === binding.planningRevision &&
      run.state.owner === proof.actor &&
      same(proof, authority(tx, binding.runId, proof.proofId)) &&
      /^sha256:[a-f0-9]{64}$/.test(binding.sourceDigest) &&
      (binding.role === "planning" ||
        binding.role === "plan-review" ||
        binding.role === "external-coordinator") &&
      binding.sourceId.trim() &&
      binding.sessionId.trim() &&
      binding.attemptId.trim(),
  );
}

function validateUsageInput(
  tx: Transaction,
  observation: UsageImport,
  sourceDigest: string,
) {
  const result = usageImport.safeParse(observation);
  requireCurrent(result.success);
  const {
    runId,
    planRef,
    planningRevision,
    sessionId,
    attemptId,
    role,
    sourceId,
  } = result.data;
  const k = [runId, planRef, sessionId, attemptId];
  tx.expect("external-usage-binding", k, {
    runId,
    planRef,
    planningRevision,
    sessionId,
    attemptId,
    role,
    sourceId,
    sourceDigest,
  });
  return result.data;
}

export function externalUsage(store: Storage) {
  return {
    authorize(binding: ExternalUsageBinding, proof: Authority) {
      return store.write((tx) => {
        validateBinding(tx, binding, proof);
        const key = bindingKey(binding);
        const previous = tx.get("external-usage-binding", key);
        if (previous) requireCurrent(same(previous, binding));
        else tx.insert("external-usage-binding", key, binding);
      });
    },
    ingest(observation: UsageImport, sourceDigest: string) {
      return store.write((tx) => {
        const entry = validateUsageInput(tx, observation, sourceDigest);
        const { runId, segmentId } = entry;
        const previous = tx.get("external-usage", [runId, segmentId]);
        if (previous)
          requireCurrent(same(previous, { observation: entry, sourceDigest }));
        else
          tx.insert("external-usage", [runId, segmentId], {
            observation: entry,
            sourceDigest,
          });
      });
    },
    observations: (runId: string) =>
      store.read((tx) =>
        tx.all<Readonly<{ observation: UsageImport; sourceDigest: string }>>(
          "external-usage",
          [runId],
        ),
      ),
  };
}
