import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { containsCredential } from "../../domain/contract-values.js";
import { deliverLocal } from "../../domain/local.js";
import { CliError, type Request } from "../../interfaces/cli/cli.js";
import {
  approveLocal,
  requireLocalExecution,
  localOptions,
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
import { localCalls, localTotals } from "./local-calls.js";
import { localSettings } from "./local-settings.js";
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
    };
  }
  const branch = branchOption(request);
  const { repo, task, settings, image } = localOptions(request);
  return {
    repository: repositoryPath(repo),
    task,
    team: localSettings(settings),
    image,
    branch,
    saved: null,
  };
}

export async function localExperiment(
  request: Request,
  home: string,
  exists: boolean,
) {
  const started = performance.now();
  const start = new Date().toISOString();
  const { repository, task, image, team, branch, saved } = experimentInput(
    request,
    home,
  );
  if (isInside(realpathSync(homedir()), repository))
    throw new CliError(
      "git-state",
      "Keep the home directory outside the experiment checkout.",
    );
  if (branch && containsCredential(task))
    throw new CliError("preflight", "Possible credential in the task.");

  const workspace = branch
    ? null
    : uncommittedWorkspace(repository, image, task);
  let baseline = workspace?.baseline;
  const directory = mkdtempSync(join(homedir(), ".ai-runner-local-"));
  const reportPath = join(directory, "report.json");
  const { calls, ask } = localCalls(directory, team, localPrices(home, exists));
  process.stderr.write(
    terminalText(
      `Local ChatGPT experiment · account credits may apply\n${repository}\n${reportPath}\n`,
    ),
  );
  let approved = saved?.evidence?.decision?.kind === "accepted";
  let approvalMs = 0;
  let outcome;
  let feature;
  let failure: string | null = null;
  let patchComplete = !branch;
  let diff = "";
  let changed: readonly string[] = [];
  try {
    const roles = {
      ask: async (request: Parameters<typeof ask>[0]) => {
        try {
          return await ask(request);
        } catch (error) {
          failure =
            error instanceof Error && !containsCredential(error.message)
              ? error.message
              : "The Codex call failed.";
          throw error;
        }
      },
      approve: async (
        plan: import("../../domain/local-types.js").Plan,
        digest?: string,
      ) => {
        if (digest) process.stderr.write("Plan SHA-256 " + digest + "\n");
        const waiting = performance.now();
        approved = await approveLocal(plan, randomBytes(3).toString("hex"));
        approvalMs = Math.round(performance.now() - waiting);
        return approved;
      },
    };
    if (branch) {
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
    } else if (workspace) {
      outcome = await deliverLocal(task, {
        ...workspace.current,
        ask: roles.ask,
        approve: (plan) => roles.approve(plan),
      });
    }
  } catch (error) {
    failure =
      error instanceof Error ? error.message : "Local delivery interrupted.";
  }
  if (workspace)
    try {
      diff = workspace.current.diff();
      changed = workspace.current.changed();
    } catch {
      failure =
        "Repository changed or could not be verified. Inspect the worktree manually.";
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
    ...(branch ? { patchComplete } : {}),
    diff,
    calls,
    totals: localTotals(calls),
    reportPath,
  };
  const text = (feature ? localTaskText(feature) : "") + localText(data);
  writeFileSync(reportPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  writeFileSync(join(directory, "summary.txt"), text, { mode: 0o600 });
  writeFileSync(join(directory, "changes.patch"), diff, { mode: 0o600 });
  return { data, text, exit: ready ? 0 : 1 };
}

function uncommittedWorkspace(repository: string, image: string, task: string) {
  try {
    const current = localWorkspace(repository, image);
    if (containsCredential(task) || containsCredential(current.read()))
      throw Error(
        "Possible credential in the task or source files. Review the selected inputs before running.",
      );
    const baseline = current.check();
    if (!baseline.passed)
      throw Error(
        "Baseline Java checks failed before model launch.\n" + baseline.output,
      );
    return { current, baseline };
  } catch (error) {
    throw new CliError(
      "preflight",
      terminalText(
        error instanceof Error
          ? error.message
          : "Cannot open this Java checkout.",
      ),
    );
  }
}
