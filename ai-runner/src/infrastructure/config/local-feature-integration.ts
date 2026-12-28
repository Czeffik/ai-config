import { randomUUID } from "node:crypto";
import { same } from "../../domain/coordination/identity.js";
import {
  authorizeIntegration,
  previewIntegration,
  type IntegrationPair,
} from "../../domain/local-feature-integration.js";
import type { Check } from "../../domain/local.js";
import { CliError } from "../../interfaces/cli/cli.js";
import {
  integrationText,
  type IntegrationReport,
} from "../../interfaces/cli/local-feature-integration.js";
import { requireGit } from "../git/files.js";
import {
  advanceIntegration,
  observeIntegration,
} from "../git/local-feature-integration.js";
import { linkedWorkspace } from "./local-feature.js";
import { settleIntegration } from "./local-feature-effect.js";
import { inspectFeature } from "./local-feature-inspection.js";
import {
  reopenTask,
  summary,
  verifiedIntegrationIntent,
  tip,
  type FeatureWriter,
} from "./local-feature-state.js";

type Terminal = Readonly<{
  show(report: IntegrationReport): void;
  exclusive(): Promise<boolean>;
  confirm(pair: IntegrationPair): Promise<IntegrationPair | null>;
}>;

function inspect(task: FeatureWriter, check: Check | null) {
  const { state } = task;
  const { binding, phase, evidence } = state;
  requireGit(
    binding &&
      phase === "ready" &&
      evidence &&
      state.integration === null &&
      state.writerPid === null &&
      state.assignment === null &&
      state.active === null &&
      state.pending === null &&
      state.reopened === false,
    "Review local-status before requesting integration.",
  );
  const clean = inspectFeature(task);
  const observed = observeIntegration(task.open().git, binding);
  const progress = summary(state);
  const decision = previewIntegration(state, {
    ...observed,
    clean:
      !!clean &&
      clean.head === observed.feature &&
      clean.tree === observed.tree,
    custody: true,
    ownerUid: process.getuid!(),
    version: state.version,
    pending: progress.pending,
    check,
    image: state.input.image,
  });
  task.verify();
  const report: IntegrationReport = {
    kind: "local-integration",
    taskId: progress.taskId,
    repository: progress.repository,
    version: state.version,
    main: observed.main,
    feature: observed.feature,
    tree: observed.tree,
    ref: progress.ref,
    digest: evidence.digest,
    diff: state.patch,
    checks: progress.revisions.map(
      (r) => r.taskId + " #" + r.attempt + " " + r.check,
    ),
    check: check ? (check.passed ? "pass" : "fail") : "not run",
    review: progress.cumulativeReview,
    pending: progress.pending,
    risks: progress.risks,
    result: decision.kind === "preview" ? "preview" : "blocked",
    reason: decision.kind === "blocked" ? decision.reason : null,
  };
  return { observed, decision, report };
}

function reply(data: IntegrationReport) {
  return {
    data,
    text: integrationText(data),
    exit: data.result === "declined" || data.result === "blocked" ? 1 : 0,
  };
}

async function integrate(task: FeatureWriter, terminal: Terminal | null) {
  const first = inspect(task, null);
  if (
    first.decision.kind !== "blocked" ||
    first.decision.reason !== "fresh-check-required"
  )
    return reply(first.report);
  if (!terminal)
    return reply({
      ...first.report,
      result: "preview",
      reason:
        "Use an interactive terminal for the fresh Java check and separate approvals.",
    });
  const check = linkedWorkspace(task, tip(task.state)).check();
  const reviewed = inspect(task, check);
  requireGit(
    same(first.observed, reviewed.observed),
    "Integration inputs changed during verification.",
  );
  const { decision, report, observed: before } = reviewed;
  if (decision.kind === "blocked") return reply(report);
  const { pair } = decision;
  terminal.show(report);
  const exclusive = await terminal.exclusive();
  const confirmed = exclusive === true ? await terminal.confirm(pair) : null;
  const consent = { ownerUid: process.getuid!(), exclusive, confirmed };
  if (authorizeIntegration(pair, pair, consent).kind !== "authorized")
    return reply({
      ...report,
      result: "declined",
      reason:
        "The maintenance window and exact pair require separate confirmation.",
    });

  using guard = task.repositoryGuard();
  const current = inspect(task, check);
  const { binding } = task.state;
  requireGit(
    binding &&
      same(current.observed, before) &&
      current.decision.kind === "preview" &&
      authorizeIntegration(pair, current.decision.pair, consent).kind ===
        "authorized",
    "Integration preview changed.",
  );
  const writerId = randomUUID();
  guard.verify();
  task.save({
    phase: "integrating",
    writerPid: process.pid,
    integration: { pair, writerId, check, before, consent, after: null },
  });
  const actual = task.open();
  advanceIntegration(
    actual.git,
    binding,
    before,
    writerId,
    () => {
      requireGit(
        verifiedIntegrationIntent(task.state),
        "Unverified integration intent.",
      );
      inspectFeature(task);
    },
    () => {
      task.verify();
      guard.verify();
    },
  );
  const result = settleIntegration(task, guard);
  return reply({
    ...report,
    result: "integrated",
    main: result.main,
    version: task.state.version,
    pending: [],
  });
}

export async function integrateFeature(
  home: string,
  id: string,
  terminal: Terminal | null,
) {
  try {
    using task = reopenTask(home, id);
    return await integrate(task, terminal);
  } catch {
    throw new CliError(
      "recovery-required",
      "Cannot verify local integration. Inspect local-status, both refs and worktrees. Use local-recover for an interrupted transaction. No rollback was attempted.",
    );
  }
}
