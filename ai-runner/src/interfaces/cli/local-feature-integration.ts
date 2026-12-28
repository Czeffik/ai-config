import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import type { IntegrationPair } from "../../domain/local-feature-integration.js";
import { terminalText } from "./local.js";

export type IntegrationReport = Readonly<{
  kind: "local-integration";
  result: "preview" | "blocked" | "declined" | "integrated";
  taskId: string;
  repository: string;
  version: number;
  main: string;
  feature: string;
  tree: string;
  ref: string;
  digest: string;
  diff: string;
  checks: readonly string[];
  check: string;
  review: string;
  pending: readonly string[];
  risks: readonly string[];
  reason: string | null;
}>;

export function integrationText(report: IntegrationReport) {
  return terminalText(
    [
      "Local integration " +
        report.result +
        " · " +
        report.taskId +
        " · v" +
        report.version,
      "Repository " + JSON.stringify(report.repository),
      "refs/heads/main " + report.main,
      report.ref + " " + report.feature,
      "Tree " + report.tree,
      "Plan SHA-256 " + report.digest,
      "Increment checks " + report.checks.join(", "),
      "Final Java check " + report.check,
      "Cumulative review " + report.review,
      "Pending " + (report.pending.join(", ") || "none"),
      ...report.risks.map((risk) => "Risk " + JSON.stringify(risk)),
      "Cumulative diff",
      report.diff,
      "End of cumulative diff",
      ...(report.reason ? ["Reason " + report.reason] : []),
      ...(report.result === "preview"
        ? [
            "Advance only local main by fast-forward. Other Git and IDE writers must stay paused across this repository until exit.",
            "A concurrent checkout can race the last check and leave files and index inconsistent with main.",
          ]
        : []),
    ].join("\n") + "\n",
  );
}

async function confirm(question: string) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const code = randomBytes(4).toString("hex");
    return await Promise.race([
      terminal
        .question(
          question +
            " Type " +
            code +
            " to confirm or press Enter to decline. ",
        )
        .then((answer) => answer === code),
      new Promise<false>((resolve) =>
        terminal.once("close", () => resolve(false)),
      ),
    ]);
  } catch {
    return false;
  } finally {
    terminal.close();
  }
}

export function integrationTerminal() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return null;
  return {
    show: (report: IntegrationReport) => {
      process.stderr.write(integrationText(report));
    },
    exclusive: () =>
      confirm(
        "Are all other Git and IDE writers paused until this command exits?",
      ),
    confirm: async (pair: IntegrationPair) =>
      (await confirm(
        "Advance local main from " +
          pair.main +
          " to " +
          pair.feature +
          " at tree " +
          pair.tree +
          "?",
      ))
        ? pair
        : null,
  };
}
