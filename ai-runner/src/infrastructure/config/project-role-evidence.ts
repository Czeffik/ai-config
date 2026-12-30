import { containsCredential } from "../../domain/contract-values.js";
import {
  checkSummary,
  maxInlineCheckOutputBytes,
} from "../../domain/project-evidence.js";
import type { GateRequest, GateResult } from "../../domain/project-gates.js";
import type { ProjectTask, TaskCheck } from "../../domain/project-task.js";

const historicalBytes = 32 * 1024;
const excerptMarker = Buffer.from("\n[project check log excerpt truncated]\n");
const withheld = "[withheld unsafe evidence]";

function displayEvidence(value: unknown): unknown {
  const json = JSON.stringify(value, (_key, content: unknown) =>
    typeof content === "string"
      ? content.replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
          character === "\n" || character === "\t" ? character : "",
        )
      : content,
  )?.replace(/\p{Cf}/gu, "");
  if (containsCredential(value) || containsCredential(json)) return withheld;
  return json === undefined ? null : JSON.parse(json);
}

function projectedCheck(check: TaskCheck) {
  const { output: _rawOutput, ...metadata } = check;
  const original = displayEvidence(metadata);
  const summary = checkSummary(check);
  const bytes = Buffer.from(summary.output);
  const clipped = bytes.length > maxInlineCheckOutputBytes;
  const keep = Math.floor(
    (maxInlineCheckOutputBytes - excerptMarker.length) / 2,
  );
  return {
    ...(original && typeof original === "object" ? original : {}),
    ...summary,
    argv: containsCredential(summary.argv) ? null : summary.argv,
    ...(clipped
      ? {
          output: Buffer.concat([
            bytes.subarray(0, keep),
            excerptMarker,
            bytes.subarray(-keep),
          ])
            .toString()
            .replaceAll("\uFFFD", "?"),
          logExcerptTruncated: true,
        }
      : {}),
  };
}

type Reservation = Pick<ProjectTask, "ref" | "head" | "tree" | "attempt"> & {
  step: number;
  pending: string;
  gate?: GateRequest;
};

const respondingRoles = [
  "implementer",
  "codeReviewer",
  "finalReviewer",
  "corrector",
];

function settledEvidence(task: ProjectTask) {
  const historical: TaskCheck[] = [];
  const discussion: {
    role: string;
    tree: string | null;
    attempt: number;
    response: unknown;
  }[] = [];
  for (const [index, row] of task.history.entries()) {
    const previous = task.history[index - 1];
    if (previous?.event !== "reserved") continue;
    const reservation = previous.evidence as Reservation | null;
    if (reservation?.ref !== task.ref || reservation.pending !== row.event)
      continue;
    const currentStep =
      reservation.step === task.cursor && reservation.head === task.head;
    if (row.event === "checking") {
      if (
        currentStep &&
        reservation.tree === task.tree &&
        reservation.attempt === task.attempt
      )
        continue;
      const check = row.evidence as GateResult | null;
      if (
        reservation.gate &&
        JSON.stringify(check?.request) === JSON.stringify(reservation.gate)
      )
        historical.push(check!);
    } else if (currentStep && respondingRoles.includes(row.event)) {
      const replies = Array.isArray(row.evidence)
        ? row.evidence
        : [row.evidence];
      for (const response of replies)
        discussion.push({
          role: row.event,
          tree: reservation.tree,
          attempt: reservation.attempt,
          response: displayEvidence(response),
        });
    }
  }
  return { historical, discussion };
}

export function codeRoleEvidence(task: ProjectTask, budget: number) {
  const { historical, discussion } = settledEvidence(task);
  const context = {
    feedback: task.feedback.map(displayEvidence),
    results: task.checks.map(projectedCheck),
    discussion,
    historicalResults: [] as ReturnType<typeof projectedCheck>[],
    evidenceOmitted: { historicalResults: historical.length },
  };
  // Current feedback and all applicable findings remain readable without tools.
  // Earlier checks can use only the space left after those obligations fit.
  let remaining = budget - Buffer.byteLength(JSON.stringify(context));
  if (remaining < 0)
    throw Error(
      "Unsafe or excessive task context. Required correction or review evidence cannot fit the role prompt.",
    );
  remaining = Math.min(remaining, historicalBytes);
  for (let index = historical.length - 1; index >= 0; index--) {
    const check = projectedCheck(historical[index]!);
    remaining -= Buffer.byteLength(JSON.stringify(check)) + 1;
    if (remaining < 0) break;
    context.historicalResults.unshift(check);
    context.evidenceOmitted.historicalResults--;
  }
  return context;
}
