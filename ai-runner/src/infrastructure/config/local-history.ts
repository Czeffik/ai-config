import { randomUUID } from "node:crypto";
import { deliverLocal, type Check, type Ports } from "../../domain/local.js";
import { containsHistoryCredential } from "../../domain/review/history/bounds.js";
import type { HistoryPort } from "../../domain/review/history/checkpoints.js";
import {
  requireSafeEvidence,
  type LocalHistoryPorts,
} from "../../domain/review/history/workflow.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { terminalText } from "../../interfaces/cli/local.js";
import { historyText } from "../../interfaces/cli/local-history.js";
import { reviewDiff, sha256 } from "../review-history/diff.js";
import {
  createReviewHistory,
  type PrivateReportWriter,
} from "../review-history/store.js";
import { WorkspaceError, type localWorkspace } from "./local-workspace.js";

export function captureLocalHistory(
  directory: string,
  workspace: ReturnType<typeof localWorkspace>,
  image: string,
  settings: Pick<LocalHistoryPorts, "requested" | "usageKnown">,
  write: PrivateReportWriter,
  baselineCheck = workspace.check,
) {
  const observed = workspace.historyObservation();
  if (observed.kind !== "observed") throw Error(observed.reason);
  const identity = { runId: randomUUID(), pin: observed.pin };
  const created = createReviewHistory(directory, identity);
  if (created.kind !== "created") throw Error(created.reason);
  const { initial, store } = created;
  const empty = store.read(initial);
  if (empty.kind === "refused") throw Error(empty.reason);
  write("review-history.txt", historyText(empty.checkpoint, reviewDiff));
  let latest = initial;
  let baseline: Check | null = null;
  let baselineFailure: string | null = null;
  const projecting: HistoryPort = {
    read: store.read,
    append(expected, event, snapshot) {
      const result = store.append(expected, event, snapshot);
      if (result.kind === "refused") return result;
      latest = result.checkpoint.cursor;
      // The durable checkpoint wins if inspection is interrupted. Stop before
      // any further effects when the companion view could not be published.
      try {
        write("review-history.txt", historyText(result.checkpoint, reviewDiff));
      } catch {
        return { kind: "refused", reason: "history-write-unverified" };
      }
      return result;
    },
  };
  const history: LocalHistoryPorts = {
    ...settings,
    identity,
    initial,
    store: projecting,
    image,
    sha256,
    diff: reviewDiff,
    observe: workspace.historyObservation,
    utc: () => new Date().toISOString(),
    baselineCheck() {
      let result: Check;
      try {
        result = baselineCheck();
      } catch (error) {
        // Keep the adapter diagnostic for stderr while history records an interrupted check.
        if (
          error instanceof WorkspaceError &&
          !containsHistoryCredential(error.message)
        )
          baselineFailure = error.message;
        throw error;
      }
      requireSafeEvidence(result);
      baseline = result;
      return result;
    },
  };
  return {
    history,
    read: () => store.read(latest),
    baseline: () => baseline,
    baselineFailure: () => baselineFailure,
  };
}

// Keep the original CLI preflight error channel after the baseline has been
// recorded in the private checkpoint. A failed check must not emit a report
// containing the task on stdout, even when the caller requests JSON.
export async function runLocalWorkflow(
  task: string,
  journal: ReturnType<typeof captureLocalHistory>,
  ports: Omit<Ports, "history">,
  options?: Parameters<typeof deliverLocal>[2],
) {
  const outcome = await deliverLocal(
    task,
    { ...ports, history: journal.history },
    options,
  );
  const baseline = journal.baseline();
  if (!baseline?.passed) {
    const reason = baseline
      ? "Baseline Java checks failed before model launch.\n" + baseline.output
      : (journal.baselineFailure() ?? outcome.summary);
    throw new CliError("preflight", terminalText(reason));
  }
  return outcome;
}
