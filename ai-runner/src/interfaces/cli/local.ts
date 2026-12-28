import type {
  LocalContextMode,
  LocalContextPreview,
} from "../../domain/local-context.js";
import type {
  Plan as BranchPlan,
  Outcome as BranchOutcome,
} from "../../domain/local-types.js";
import {
  maxLocalTasks,
  type LocalBudgetSnapshot,
} from "../../domain/local-budget.js";
import { createInterface } from "node:readline/promises";
import type {
  ApprovalChoice,
  ApprovalPresentation,
  Outcome,
  Plan,
} from "../../domain/local.js";
import { CliError, required, type Request } from "./cli.js";

export function localSettingsPath(request: Request) {
  return request.flags.settings === undefined
    ? undefined
    : required(request, "settings");
}

export function requireLocalExecution(request: Request) {
  if (request.flags["accept-credit-risk"] !== true)
    throw new CliError(
      "unauthorized",
      "ChatGPT usage may consume paid credits. No overage cap is verified. Supply --accept-credit-risk to authorize this local run.",
    );
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new CliError(
      "unauthorized",
      "Use an interactive terminal for plan approval.",
    );
}
export function localOptions(request: Request) {
  requireLocalExecution(request);
  return localContextOptions(request);
}

export function localContextOptions(request: Request) {
  return {
    repo: required(request, "repo"),
    task: required(request, "task"),
    settings: localSettingsPath(request),
    image:
      optional(request, "image") ??
      "sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77",
    explicit: request.flags.context as LocalContextMode | undefined,
    contextConfig: optional(request, "context-config"),
  };
}

function optional(request: Request, key: string) {
  return request.flags[key] === undefined ? undefined : required(request, key);
}

// Never let model text or test output move the cursor or disguise approval scope.
export function terminalText(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
    char === "\n" || char === "\t"
      ? char
      : `\\u{${char.codePointAt(0)!.toString(16)}}`,
  );
}
export async function approveBranch(plan: BranchPlan, code: string) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    process.stderr.write(
      terminalText(
        `\nIndependently reviewed plan\n${JSON.stringify(plan, null, 2)}\n`,
      ),
    );
    const answer = await terminal.question(
      `Write the listed files and test in offline Docker? Type ${code} to approve, or press Enter to stop. `,
    );
    return answer === code;
  } finally {
    terminal.close();
  }
}

export async function presentLocalApproval(
  plan: Plan,
  presentation: ApprovalPresentation,
  code: string,
  question: (prompt: string) => Promise<string>,
  historyRef?: string,
): Promise<ApprovalChoice | false> {
  const { baselineRef, planRef, releaseOnly, demonstration, optionalComments } =
    presentation;
  const demoCode = code + "-demo";
  const canDemonstrate = Boolean(demonstration && releaseOnly.length);
  const optional = optionalComments.map(({ id, priority, reports }) => ({
    id,
    priority,
    issue: reports.at(-1)?.finding.issue,
  }));
  const lines = [
    "",
    "Independently reviewed plan",
    JSON.stringify(plan, null, 2),
    `Plan ${planRef} · baseline ${baselineRef}`,
    ...(historyRef ? [`Review history plan ${historyRef}`] : []),
    canDemonstrate
      ? `Type ${demoCode} to authorize edits and offline checks for the stated demonstration and release exclusions.`
      : `Type ${code} to authorize the listed edits and offline checks for inspection.`,
  ];
  if (optional.length)
    lines.push(
      "Optional review comments",
      JSON.stringify(optional, null, 2),
      "To respond, append a space and a JSON array of responses on the same line. The code alone approves the chosen scope.",
    );
  lines.push("Press Enter to stop. ");
  const answer = await question(terminalText(lines.join("\n")));
  const separator = answer.indexOf(" ");
  const token = separator < 0 ? answer : answer.slice(0, separator);
  const selectedDemo = canDemonstrate && token === demoCode;
  if (!selectedDemo && token !== code) return false;
  let responses: unknown = [];
  if (separator >= 0) {
    try {
      responses = JSON.parse(answer.slice(separator + 1));
    } catch {
      return false;
    }
  }
  if (!Array.isArray(responses)) return false;
  // The domain validates each response and binds it to the presented comments.
  return {
    choice: selectedDemo ? "demonstration" : "ordinary",
    planRef,
    baselineRef,
    exclusions: selectedDemo ? releaseOnly : [],
    responses,
  };
}

export async function approveLocal(
  plan: Plan,
  presentation: ApprovalPresentation,
  code: string,
  historyRef?: string,
) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  const closed = new AbortController();
  terminal.once("close", () => closed.abort());
  try {
    return await presentLocalApproval(
      plan,
      presentation,
      code,
      (prompt) => terminal.question(prompt, { signal: closed.signal }),
      historyRef,
    );
  } catch (error) {
    if (closed.signal.aborted) return false;
    throw error;
  } finally {
    terminal.close();
  }
}

export function localBudgetText(budget: LocalBudgetSnapshot) {
  const { limits, origins } = budget;
  const lines = [
    `Maximum calls ${budget.maximumCalls} · ${budget.starts} started · ${budget.remainingCalls} remaining`,
    `Plan revisions ${budget.planRevisions}/${limits.planRevisions} (${origins.planRevisions}) · code corrections ${budget.codeCorrections}/${limits.codeCorrections} (${origins.codeCorrections})`,
    `Call cap ${limits.maxCalls ?? "structural"} (${origins.maxCalls}) · launch deadline ${limits.maxElapsedSeconds === null ? "none" : `${limits.maxElapsedSeconds} s`} (${origins.maxElapsedSeconds})`,
    budget.plannedTasks === null
      ? `Assumes up to ${maxLocalTasks} implementation tasks until the plan is reviewed.`
      : `Implementation tasks in reviewed plan ${budget.plannedTasks}.`,
    `Elapsed ${budget.elapsedSeconds === null ? "unknown" : `${budget.elapsedSeconds.toFixed(3)} s`} including approval · human wait ${budget.approvalWaitSeconds === null ? "unknown" : `${budget.approvalWaitSeconds.toFixed(3)} s`}`,
  ];
  if (budget.nextRole) lines.push(`Next eligible role ${budget.nextRole}`);
  if (budget.reasons.length)
    lines.push(`Budget reasons ${budget.reasons.join(", ")}`);
  if (budget.outstandingRole)
    lines.push(`Outstanding role ${budget.outstandingRole}`);
  if (budget.outstandingCheck?.evidenceRef)
    lines.push(`Outstanding check ${budget.outstandingCheck.evidenceRef}`);
  if (budget.nextAuthorization) lines.push(budget.nextAuthorization);
  return lines.join("\n");
}

type Totals = {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  known: { inputTokens: number | null; outputTokens: number | null };
  totalUsd: string | null;
  knownUsd: string | null;
};
export function localText(report: {
  outcome: Outcome | BranchOutcome | undefined;
  patchComplete?: boolean;
  failure: string | null;
  durationMs: number;
  changed: readonly string[];
  diff: string;
  reportPath: string;
  historyPath?: string;
  totals: Totals;
  calls: readonly {
    role: string;
    taskId: string;
    durationMs: number | null;
    status: string;
    reason: string | null;
    usage: { inputTokens: number | null; outputTokens: number | null } | null;
  }[];
}) {
  const { outcome, totals, changed } = report;
  const lines = [
    report.failure ?? outcome?.summary ?? "Stopped",
    report.patchComplete === false
      ? "Files: unknown. Inspect the retained checkout manually."
      : `Files: ${changed.join(", ") || "none"}`,
  ];
  if (outcome) {
    if ("inspectionReady" in outcome) {
      lines.push(
        `Inspection readiness: ${outcome.inspectionReady ? "ready" : "stopped"}`,
        `Current candidate: ${outcome.currentCandidateRef ?? "unverified"}`,
        `Last independently verified candidate: ${outcome.lastVerifiedCandidateRef ?? "none"}`,
        `Demonstrated flow: ${outcome.demonstratedFlow?.evidence ?? "unverified"}`,
        `Release requirements: ${outcome.releaseRequirements.status}`,
      );
      for (const { rule, reason } of outcome.releaseRequirements.explicit)
        lines.push(`  Release exclusion · ${rule} ${reason}`);
      if (outcome.demonstrationDecision)
        lines.push(
          `Authorized demonstration: ${outcome.demonstrationDecision.scope}`,
        );
      for (const comment of outcome.outstandingDecisions) {
        const response = comment.responses.at(-1)?.response;
        const decision =
          response?.decision === "decision-requested"
            ? `${response.question} ${response.impact}`
            : comment.pending;
        lines.push(
          `Owner decision · ${comment.id} · ${decision ?? "Clarify the review finding."}`,
        );
      }
    }
    for (const implementation of outcome.implementations)
      lines.push(implementation.summary);
    for (const [index, check] of outcome.checks.entries())
      lines.push(
        `Build and tests ${index + 1} · ${check.passed ? "PASS" : "FAIL"}\n${check.output}`,
      );
    for (const [label, reviews] of [
      ["Plan", outcome.planReviews],
      ["Code", outcome.codeReviews],
    ] as const) {
      for (const [index, review] of reviews.entries()) {
        lines.push(
          `${label} review ${index + 1} · ${review.findings.length} findings`,
        );
        for (const finding of review.findings)
          lines.push(
            `  ${finding.priority} ${finding.location} · ${finding.issue} ${finding.fix}`,
          );
      }
    }
    lines.push(
      `Corrections: ${outcome.corrections.map((item) => item.summary).join("\n") || "none"}`,
      `Remaining risks: ${outcome.remainingRisks.join("\n") || "none reported"}`,
    );
  }
  if (outcome && "budget" in outcome && outcome.budget)
    lines.push(localBudgetText(outcome.budget));
  lines.push(report.diff, "Codex sessions · input / output tokens");
  for (const call of report.calls)
    lines.push(
      `  ${call.role} (${call.taskId}) ${call.status} · ${call.usage?.inputTokens ?? "?"} / ${call.usage?.outputTokens ?? "?"} · ${call.durationMs === null ? "duration unknown" : `${call.durationMs} ms`}${call.reason ? ` · ${call.reason}` : ""}`,
    );
  lines.push(
    `Input ${totals.inputTokens ?? "?"} (cached ${totals.cachedInputTokens ?? "?"}) · output ${totals.outputTokens ?? "?"} (reasoning ${totals.reasoningOutputTokens ?? "?"})`,
    `Known token subtotal · input ${totals.known.inputTokens ?? "?"} · output ${totals.known.outputTokens ?? "?"}`,
    `API-equivalent USD ${totals.totalUsd ?? "unknown"} (priced subtotal ${totals.knownUsd ?? "unknown"}, requested models). Subscription charges unknown.`,
    ...(report.historyPath
      ? [`Private review history · ${report.historyPath}`]
      : []),
    `Elapsed ${(report.durationMs / 1000).toFixed(1)} s including approval · ${report.reportPath}\n`,
  );
  return terminalText(lines.join("\n"));
}

export function localContextText(preview: LocalContextPreview) {
  return terminalText(
    [
      `Local Java context preview · ${preview.mode} (${preview.selectionSource})`,
      `Coverage ${preview.coverage} · project HEAD ${preview.projectHead}`,
      `Variant ${preview.variantDigest}`,
      `Distribution ${preview.distributionDigest} · policy ${preview.policyDigest}`,
      `Model selection ${preview.modelSelection.selected} (${preview.modelSelection.status}) · actual model and effort unknown`,
      `Guidance limits ${preview.limits.guidance.files} files per role, ${preview.limits.guidance.fileBytes} bytes per file, ${preview.limits.guidance.instructionBytes} bytes per instruction`,
      ...Object.entries(preview.roles).flatMap(([role, details]) => [
        `${role} · ${details.requested.model} / ${details.requested.effort ?? "client default"} · ${details.scope}`,
        `  ${details.instructionBytes} guidance bytes, at most ${details.maxTemplateBytes} template bytes`,
        `  Model source ${details.settings.modelSource} · effort source ${details.settings.effortSource}`,
        ...details.sources.map((source) =>
          source.root === "distribution"
            ? `  ${source.root} ${source.path}${source.section ? `#${source.section}` : ""} (${source.reason})`
            : `  ${source.root} ${source.sourceId}${source.sectionId ? ` ${source.sectionId}` : ""} (${source.reason})`,
        ),
      ]),
      ...(preview.release.required
        ? ["Project commit requirement remains unmet by this experiment."]
        : []),
      "",
    ].join("\n"),
  );
}
