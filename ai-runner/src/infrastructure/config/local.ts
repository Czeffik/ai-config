import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { containsCredential } from "../../domain/contract-values.js";
import { deliverLocal } from "../../domain/local.js";
import { CliError, type Request } from "../../interfaces/cli/cli.js";
import {
  approveLocal,
  localOptions,
  localText,
  terminalText,
} from "../../interfaces/cli/local.js";
import { branchOption } from "../../interfaces/cli/local-feature.js";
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
export async function localExperiment(
  request: Request,
  home: string,
  exists: boolean,
) {
  const started = performance.now();
  const start = new Date().toISOString();
  const branch = branchOption(request);
  const { repo, task, settings, image } = localOptions(request);
  if (branch)
    throw new CliError(
      "unsupported",
      "Interactive branch execution is not yet available.",
    );
  const repository = repositoryPath(repo);
  if (isInside(realpathSync(homedir()), repository))
    throw new CliError(
      "git-state",
      "Keep the home directory outside the experiment checkout.",
    );
  const team = localSettings(settings);
  let workspace;
  let baseline;
  try {
    workspace = localWorkspace(repository, image);
    if (containsCredential(task) || containsCredential(workspace.read()))
      throw Error(
        "Possible credential in the task or source files. Review the selected inputs before running.",
      );
    baseline = workspace.check();
    if (!baseline.passed)
      throw Error(
        "Baseline Java checks failed before model launch.\n" + baseline.output,
      );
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
  const directory = mkdtempSync(join(homedir(), ".ai-runner-local-"));
  const reportPath = join(directory, "report.json");
  const { calls, ask } = localCalls(directory, team, localPrices(home, exists));
  process.stderr.write(
    terminalText(
      `Local ChatGPT experiment · account credits may apply\n${repository}\n${reportPath}\n`,
    ),
  );
  let approved = false;
  let approvalMs = 0;
  let outcome;
  let failure: string | null = null;
  let diff = "";
  let changed: readonly string[] = [];
  try {
    outcome = await deliverLocal(task, {
      ...workspace,
      ask: async (request) => {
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
      approve: async (plan) => {
        const waiting = performance.now();
        approved = await approveLocal(plan, randomBytes(3).toString("hex"));
        approvalMs = Math.round(performance.now() - waiting);
        return approved;
      },
    });
  } catch (error) {
    failure =
      error instanceof Error ? error.message : "Local delivery interrupted.";
  }
  try {
    diff = workspace.diff();
    changed = workspace.changed();
  } catch {
    failure =
      "Repository changed or could not be verified. Inspect the worktree manually.";
  }
  const ready = !failure && outcome?.kind === "ready";
  const data = {
    kind: "local-experiment",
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
    diff,
    calls,
    totals: localTotals(calls),
    reportPath,
  };
  const text = localText(data);
  writeFileSync(reportPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  writeFileSync(join(directory, "summary.txt"), text, { mode: 0o600 });
  writeFileSync(join(directory, "changes.patch"), diff, { mode: 0o600 });
  return { data, text, exit: ready ? 0 : 1 };
}
