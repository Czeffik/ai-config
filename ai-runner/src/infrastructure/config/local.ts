import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { containsCredential } from "../../domain/contract-values.js";
import { maxLocalTasks } from "../../domain/local-budget.js";
import { turnTotals } from "../../domain/usage/turn-totals.js";
import { type Check, type Outcome, type Ports } from "../../domain/local.js";
import { containsHistoryCredential } from "../../domain/review/history/bounds.js";
import { verifyPolicyEvidence } from "../../domain/review/history/workflow.js";
import { CliError, type Request } from "../../interfaces/cli/cli.js";
import {
  approveLocal,
  approveBranch,
  requireLocalExecution,
  localBudgetText,
  localContextOptions,
  localContextText,
  localOptions,
  localSettingsPath,
  localText,
  terminalText,
} from "../../interfaces/cli/local.js";
import {
  localTaskText,
  branchOption,
} from "../../interfaces/cli/local-feature.js";
import { readTask } from "./local-feature-state.js";
import { runFeature, resumeFeature } from "./local-feature.js";
import { bundledRates } from "./api-pricing.js";
import { reportPrices } from "./comparison-prices.js";
import { privateReports } from "../review-history/store.js";
import { captureLocalHistory, runLocalWorkflow } from "./local-history.js";
import { localCalls, type LocalTeam } from "./local-calls.js";
import { prepareLocalExperimentContext } from "./local-context.js";
import { localConfiguration } from "./local-settings.js";
import { localWorkspace } from "./local-workspace.js";
import { isInside, repositoryPath } from "./repository.js";
import { openCliStore } from "./store.js";

function localPrices(home: string, exists: boolean) {
  if (!exists) return bundledRates;
  try {
    using store = openCliStore(home, "read-only");
    return store.inspect(reportPrices);
  } catch {
    return bundledRates;
  }
}
type ExperimentContext = ReturnType<typeof prepareLocalExperimentContext>;

function localManifest({ prepared, budget }: ExperimentContext) {
  return { ...prepared.preview, budget };
}

export function previewLocalExperiment(request: Request) {
  if (request.flags.repo !== undefined) {
    const context = prepareLocalExperimentContext(localContextOptions(request));
    return {
      data: localManifest(context),
      text:
        localContextText(context.prepared.preview) +
        localBudgetText(context.budget) +
        "\n",
    };
  }
  const { team, budget } = localConfiguration(localSettingsPath(request));
  return {
    data: {
      kind: "local-preview",
      team,
      budget,
      assumptions: { implementationTasks: maxLocalTasks },
    },
    text: `${localBudgetText(budget)}\nToken usage unknown · API-equivalent USD unknown.\n`,
  };
}

function experimentInput(request: Request, home: string) {
  if (request.operation === "local-resume") {
    requireLocalExecution(request);
    const saved = readTask(home, request.args[0]!);
    const { repository, task, team, image, type, description } = saved.input;
    if (!team)
      throw new CliError("preflight", "Missing recorded role settings.");
    return {
      repository,
      task,
      team,
      image,
      branch: { type, description },
      saved,
      context: null,
    };
  }
  const branch = branchOption(request);
  const options = localOptions(request);
  const { repo, task, settings, image } = options;
  if (!branch) {
    const context = prepareLocalExperimentContext(options, "inspection");
    return {
      repository: context.repository,
      task,
      image,
      team: context.settings,
      context,
      branch: null,
      saved: null,
    };
  }
  const { team } = localConfiguration(settings, "branch");
  return {
    repository: repositoryPath(repo),
    task,
    team,
    image,
    branch,
    saved: null,
    context: null,
  };
}

export function startLocalExperimentRecording(
  directory: string,
  context: ExperimentContext,
  rates: ReturnType<typeof localPrices>,
  verifyWorkspace: () => void,
  run?: Parameters<typeof localCalls>[3],
) {
  const write = localPreflight(() => privateReports(directory));
  const contextManifestPath = join(directory, "context.json");
  writeFileSync(
    contextManifestPath,
    JSON.stringify(localManifest(context), null, 2),
    { mode: 0o600, flag: "wx", flush: true },
  );
  const { calls, launchRole } = localCalls(
    directory,
    context.settings,
    rates,
    run,
    { context, verifyWorkspace, write },
  );
  return { contextManifestPath, calls, launchRole };
}

export async function localExperiment(
  request: Request,
  home: string,
  exists: boolean,
) {
  // Node’s monotonic clock starts before CLI decoding and workspace preflight.
  const started = 0;
  const start = new Date(performance.timeOrigin).toISOString();
  const { repository, task, image, team, branch, saved, context } =
    experimentInput(request, home);
  if (isInside(realpathSync(homedir()), repository))
    throw new CliError(
      "git-state",
      "Keep the home directory outside the experiment checkout.",
    );
  if (branch && containsCredential(task))
    throw new CliError("preflight", "Possible credential in the task.");
  const workspace =
    context && uncommittedWorkspace(repository, image, task, team);
  const directory = mkdtempSync(join(homedir(), ".ai-runner-local-"));
  const reportPath = join(directory, "report.json");
  const rates = localPrices(home, exists);
  process.stderr.write(
    terminalText(
      `Local ChatGPT experiment · account credits may apply\n${repository}\n${reportPath}\n`,
    ),
  );
  if (context && workspace) {
    context.verifyInitial();
    const { calls, launchRole, contextManifestPath } =
      startLocalExperimentRecording(directory, context, rates, workspace.read);
    return executeLocalExperiment(
      {
        repository,
        task,
        image,
        team,
        start,
        started,
        directory,
        limits: context.limits,
        contextManifestPath,
      },
      workspace,
      {
        launchRole,
        approve: (plan, presentation, historyRef) =>
          approveLocal(
            plan,
            presentation,
            randomBytes(3).toString("hex"),
            historyRef,
          ),
      },
      calls,
    );
  }
  if (!branch) throw Error("Missing local workspace.");
  const { calls, askBranch } = localCalls(directory, team, rates);
  let approved = saved?.evidence?.decision?.kind === "accepted";
  let approvalMs = 0;
  let outcome;
  let feature;
  let failure: string | null = null;
  let patchComplete = false;
  let baseline;
  let diff = "";
  let changed: readonly string[] = [];
  try {
    const roles = {
      ask: async (request: Parameters<typeof askBranch>[0]) => {
        try {
          return await askBranch(request);
        } catch (error) {
          failure =
            error instanceof Error && !containsCredential(error.message)
              ? error.message
              : "The Codex call failed.";
          throw error;
        }
      },
      approve: async (
        plan: Parameters<typeof approveBranch>[0],
        digest?: string,
      ) => {
        if (digest) process.stderr.write("Plan SHA-256 " + digest + "\n");
        const waiting = performance.now();
        approved = await approveBranch(plan, randomBytes(3).toString("hex"));
        approvalMs = Math.round(performance.now() - waiting);
        return approved;
      },
    };

    const execution = {
      ...roles,
      notice: (text: string) => {
        process.stderr.write(text);
      },
    };
    const result = saved
      ? await resumeFeature(
          home,
          request.args[0]!,
          execution,
          true,
          saved.version,
        )
      : await runFeature(
          {
            home,
            repository,
            task,
            image,
            ...branch,
            gitAuthorized: true,
            team,
          },
          execution,
        );
    const {
      feature: progress,
      baseline: initial,
      patchComplete: complete,
      diff: patch,
      changed: paths,
      ...delivery
    } = result;
    outcome = delivery;
    feature = progress;
    baseline = initial ?? undefined;
    patchComplete = complete;
    diff = patch;
    changed = paths;
  } catch (error) {
    failure =
      error instanceof Error ? error.message : "Local delivery interrupted.";
  }
  const ready = !failure && outcome?.kind === "ready";
  const data = {
    kind: "local-experiment",
    ...(feature ? { feature } : {}),
    ready,
    repository,
    task,
    image,
    team,
    baseline,
    start,
    end: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    approvalMs,
    approved,
    outcome,
    failure,
    changed,
    patchComplete,
    diff,
    calls,
    totals: turnTotals(calls),
    reportPath,
  };
  const text = (feature ? localTaskText(feature) : "") + localText(data);
  writeFileSync(reportPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  writeFileSync(join(directory, "summary.txt"), text, { mode: 0o600 });
  writeFileSync(join(directory, "changes.patch"), diff, { mode: 0o600 });
  return { data, text, exit: ready ? 0 : 1 };
}

function localPreflight<T>(prepare: () => T) {
  try {
    return prepare();
  } catch (error) {
    throw new CliError(
      "preflight",
      terminalText(
        error instanceof Error && !containsHistoryCredential(error.message)
          ? error.message
          : "Cannot open this Java checkout.",
      ),
    );
  }
}

function uncommittedWorkspace(
  repository: string,
  image: string,
  task: string,
  team: LocalTeam,
) {
  return localPreflight(() => {
    const workspace = localWorkspace(repository, image);
    if (
      containsHistoryCredential([
        task,
        repository,
        image,
        team,
        workspace.read(),
      ])
    )
      throw Error(
        "Possible credential in the task or source files. Review the selected inputs before running.",
      );
    return workspace;
  });
}

function stoppedReport(outcome: Outcome, failure: string): Outcome {
  return {
    ...outcome,
    kind: "stopped",
    summary: failure,
    inspectionReady: false,
    currentCandidateRef: null,
    demonstratedFlow: null,
    releaseRequirements: {
      ...outcome.releaseRequirements,
      status:
        outcome.releaseRequirements.status === "blocked"
          ? "blocked"
          : "unverified",
    },
  };
}

export async function executeLocalExperiment(
  {
    directory,
    started,
    limits,
    nowMs = () => performance.now(),
    baseline,
    ...context
  }: {
    directory: string;
    started: number;
    limits?: unknown;
    nowMs?: () => number;
    repository: string;
    task: string;
    image: string;
    team: LocalTeam;
    contextManifestPath?: string;
    baseline?: Check;
    start: string;
  },
  workspace: ReturnType<typeof localWorkspace>,
  {
    ask,
    approve,
    launchRole,
  }: Pick<Ports, "approve" | "launchRole"> & Partial<Pick<Ports, "ask">>,
  calls: readonly ReturnType<typeof localCalls>["calls"][number][],
) {
  const write = localPreflight(() => privateReports(directory));
  const journal = localPreflight(() =>
    captureLocalHistory(
      directory,
      workspace,
      context.image,
      {
        requested: (role) => ({
          model: context.team[role].model,
          effort: context.team[role].effort ?? null,
        }),
        usageKnown: (attemptId) =>
          calls.find(({ attemptId: id }) => id === attemptId)?.usageKnown ??
          null,
      },
      write,
      baseline ? () => baseline : undefined,
    ),
  );
  let reviewedPlanRef: string | null = null;
  let approved = false;
  let approvalMs = 0;
  let failure: string | null = null;
  let changes: { diff: string; changed: readonly string[] } = {
    diff: "",
    changed: [],
  };
  const outcome = await runLocalWorkflow(
    context.task,
    journal,
    {
      ...workspace,
      ...(launchRole && { launchRole }),
      ask: async (request) => {
        try {
          if (!ask) throw Error("No local role launcher was configured.");
          return await ask(request);
        } catch (error) {
          failure =
            error instanceof Error && !containsHistoryCredential(error.message)
              ? error.message
              : "The Codex call failed.";
          throw error;
        }
      },
      approve: async (plan, presentation, historyRef) => {
        reviewedPlanRef = historyRef ?? null;
        const waiting = nowMs();
        try {
          const selected = await approve(plan, presentation, historyRef);
          approved = selected !== false;
          return selected;
        } finally {
          approvalMs = Math.round(nowMs() - waiting);
        }
      },
      recordDemonstration: async (decision) => {
        try {
          await writeFile(
            join(directory, "demonstration.json"),
            JSON.stringify(decision, null, 2),
            { mode: 0o600, flag: "wx", flush: true },
          );
        } catch (error) {
          failure = "The demonstration decision could not be recorded.";
          throw error;
        }
      },
    },
    { limits, nowMs, startedAtMs: started },
  );
  try {
    const observed = { diff: workspace.diff(), changed: workspace.changed() };
    if (containsHistoryCredential(observed)) throw Error("unsafe-evidence");
    changes = observed;
  } catch {
    failure =
      "Repository changed or could not be verified. Inspect the worktree manually.";
  }
  failure ??=
    calls.find(({ recordingFailure }) => recordingFailure)?.recordingFailure ??
    null;
  const evidence = journal.read();
  if (evidence.kind === "refused") failure ??= evidence.reason;
  else if (!failure && outcome.kind === "ready") {
    if (!approved || !reviewedPlanRef)
      failure = "Plan approval could not be verified.";
    else {
      const result = verifyPolicyEvidence(
        {
          checkpoint: evidence.checkpoint,
          current: workspace.historyObservation(),
          planRef: reviewedPlanRef,
        },
        journal.history.sha256,
      );
      if (result.kind === "refused") failure = result.reason;
    }
  }
  const ready = failure === null && outcome.kind === "ready";
  const reportPath = join(directory, "report.json");
  const historyPath = join(directory, "review-history.txt");
  const data = {
    kind: "local-experiment",
    ready,
    ...context,
    baseline: journal.baseline(),
    historyPath,
    history: {
      runId: journal.history.identity.runId,
      checkpointPath: join(directory, "review-history.json"),
      cursor: evidence.kind === "verified" ? evidence.checkpoint.cursor : null,
      reviewedPlanRef,
    },
    end: new Date().toISOString(),
    durationMs: Math.round(nowMs() - started),
    approvalMs,
    approved,
    outcome: failure === null ? outcome : stoppedReport(outcome, failure),
    failure,
    ...changes,
    calls,
    totals: turnTotals(calls),
    reportPath,
  };
  if (containsHistoryCredential(data))
    throw new CliError(
      "preflight",
      "Unsafe local report. Inspect the private history and worktree.",
    );
  const text = localText(data);
  write("changes.patch", data.diff);
  write("summary.txt", text);
  write("report.json", JSON.stringify(data, null, 2));
  return { data, text, exit: ready ? 0 : 1 };
}
