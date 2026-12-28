import { createInterface } from "node:readline/promises";
import type { Plan, Outcome } from "../../domain/local-types.js";
import { CliError, required, type Request } from "./cli.js";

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
  return {
    repo: required(request, "repo"),
    task: required(request, "task"),
    settings:
      request.flags.settings === undefined
        ? undefined
        : required(request, "settings"),
    image:
      request.flags.image === undefined
        ? "sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77"
        : required(request, "image"),
  };
}

// Never let model text or test output move the cursor or disguise approval scope.
export function terminalText(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
    char === "\n" || char === "\t"
      ? char
      : `\\u{${char.codePointAt(0)!.toString(16)}}`,
  );
}
export async function approveLocal(plan: Plan, code: string) {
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

type Result = Outcome | import("../../domain/local.js").Outcome;
type Totals = {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalUsd: string | null;
  knownUsd: string | null;
};
export function localText(report: {
  outcome: Result | undefined;
  failure: string | null;
  durationMs: number;
  changed: readonly string[];
  patchComplete?: boolean;
  diff: string;
  reportPath: string;
  totals: Totals;
  calls: readonly {
    role: string;
    taskId: string;
    durationMs: number | null;
    status: string;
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
  lines.push(report.diff, "Codex sessions · input / output tokens");
  for (const call of report.calls)
    lines.push(
      `  ${call.role} (${call.taskId}) ${call.status} · ${call.usage?.inputTokens ?? "?"} / ${call.usage?.outputTokens ?? "?"} · ${call.durationMs} ms`,
    );
  lines.push(
    `Input ${totals.inputTokens ?? "?"} (cached ${totals.cachedInputTokens ?? "?"}) · output ${totals.outputTokens ?? "?"} (reasoning ${totals.reasoningOutputTokens ?? "?"})`,
    `API-equivalent USD ${totals.totalUsd ?? "unknown"} (priced subtotal ${totals.knownUsd ?? "unknown"}, requested models). Subscription charges unknown.`,
    `Elapsed ${(report.durationMs / 1000).toFixed(1)} s including approval · ${report.reportPath}\n`,
  );
  return terminalText(lines.join("\n"));
}
