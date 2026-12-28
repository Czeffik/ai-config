import { settleIntegration } from "./local-feature-effect.js";
import { decideLocalFeatureRecovery } from "../../domain/local-feature-recovery.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { localTaskText } from "../../interfaces/cli/local-feature.js";
import { requireGit } from "../git/files.js";
import { inspectFeature } from "./local-feature-inspection.js";
import {
  reopenTask,
  summary,
  writerStatus,
  type FeatureWriter,
  type FeatureState,
} from "./local-feature-state.js";

function consistentCheckpoint(state: FeatureState) {
  const {
    binding,
    phase,
    evidence,
    pending,
    assignment,
    baselineCheck,
    original,
    writerPid,
  } = state;
  if ((phase === "resumable" || phase === "absent") && writerPid !== null)
    return false;
  if (!binding && phase !== "reserved" && phase !== "absent") return false;
  if (!evidence) {
    if (
      pending !== null ||
      assignment !== null ||
      state.recorded.length ||
      state.patch ||
      state.changed.length
    )
      return false;
    const beforeCheck =
      baselineCheck === null && Object.keys(original).length === 0;
    const afterCheck =
      baselineCheck?.passed === true && Object.keys(original).length > 0;
    if (!binding) return beforeCheck;
    return (
      (phase === "linked" || phase === "planning" || phase === "resumable") &&
      ((beforeCheck && phase !== "planning") || afterCheck)
    );
  }
  if (!binding || evidence.decision?.kind !== "accepted") return false;
  if (phase === "committing") return !!pending && !!assignment;
  return (
    (phase === "implementing" || phase === "ready" || phase === "resumable") &&
    pending === null &&
    assignment === null
  );
}

function decide(task: FeatureWriter) {
  const { state } = task;
  requireGit(
    state.integration === null && consistentCheckpoint(state),
    "Inconsistent local checkpoint.",
  );
  const observation = inspectFeature(task);
  const decision = decideLocalFeatureRecovery(
    {
      ...state,
      active: state.active !== null,
      pending: state.pending?.intent ?? null,
    },
    {
      ownerUid: process.getuid!(),
      writer: writerStatus(state.writerPid),
      custody: true,
      allocation: observation ? "bound" : "absent",
      observation,
    },
  );
  if (state.phase === "ready")
    requireGit(
      decision.kind === "settled" && decision.complete,
      "Incomplete ready checkpoint.",
    );
  return decision;
}

export function beginResume(task: FeatureWriter) {
  using guard = task.repositoryGuard();
  const result = decide(task);
  requireGit(
    task.state.phase === "resumable" &&
      (result.kind === "allocated" ||
        (result.kind === "settled" && !result.complete)),
    "Inspect local status and reconcile the task before resuming.",
  );
  guard.verify();
  task.save({
    writerPid: process.pid,
    phase: result.kind === "allocated" ? "linked" : "implementing",
  });
}

export function recoverFeature(home: string, id: string) {
  try {
    using task = reopenTask(home, id);
    using guard = task.repositoryGuard();
    if (task.state.integration) {
      settleIntegration(task, guard);
      const data = {
        kind: "local-recovery",
        result: "integrated",
        task: summary(task.state),
      };
      return { data, text: localTaskText(data.task) };
    }
    const result = decide(task);
    const { state } = task;
    guard.verify();
    requireGit(result.kind !== "held", "Uncertain local effect.");
    const phase =
      result.kind === "absent"
        ? "absent"
        : result.kind === "settled" && result.complete
          ? "ready"
          : "resumable";
    if (result.kind === "recorded") {
      requireGit(state.pending, "Missing commit intent.");
      task.save({
        phase,
        writerPid: null,
        pending: null,
        assignment: null,
        attempts: [...state.attempts.slice(0, -1), result.revision],
        recorded: [...state.recorded, state.pending.intent],
      });
    } else if (state.phase !== phase || state.writerPid !== null)
      task.save({ phase, writerPid: null });
    task.verify();
    const data = {
      kind: "local-recovery",
      result: result.kind,
      task: summary(task.state),
    };
    return {
      data,
      text:
        localTaskText(data.task) +
        (phase === "resumable"
          ? "Review status before authorizing local-resume.\n"
          : "No execution requested.\n"),
    };
  } catch {
    throw new CliError(
      "recovery-required",
      "Cannot verify this checkpoint. Check local-status and inspect the journal and worktree manually.",
    );
  }
}
