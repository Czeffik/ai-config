import { containsCredential } from "../../domain/contract-values.js";
import {
  checkSummary,
  maxInlineCheckOutputBytes,
} from "../../domain/project-evidence.js";
import {
  passedGates,
  type GateRequest,
  type GateResult,
} from "../../domain/project-gates.js";
import {
  validateDraft,
  type ProjectTask,
  type TaskPlan,
} from "../../domain/project-task.js";
import { hash } from "./repository.js";

// Only the approach and tests may change during refinement.
function assignments(plan: TaskPlan) {
  return JSON.stringify({
    ...plan,
    steps: plan.steps.map((step) => ({
      ...step,
      approach: undefined,
      tests: undefined,
    })),
  });
}

export function planReviewEvidence(task: ProjectTask) {
  if (task.project.planningMode === "single" || task.plan!.steps.length < 2)
    return {};
  const call = task.calls.filter((c) => c.role === "planner").at(-1);
  const receipt = task.history.filter((row) => row.event === "planner").at(-1);
  const answers = receipt?.evidence;
  const rootPlan =
    Array.isArray(answers) && answers.length === 1
      ? validateDraft(answers[0])
      : null;
  if (
    !call?.sessionId ||
    call.error ||
    receipt?.sessionId !== call.sessionId ||
    task.calls.filter((c) => c.sessionId === call.sessionId).length !== 1 ||
    !rootPlan ||
    assignments(rootPlan) !== assignments(task.plan!)
  )
    throw Error(
      "Role guidance lacks a matching root plan for independent review.",
    );
  return {
    rootPlan,
    comparison:
      "Compare rootPlan with plan step by step against the request and governing instructions. " +
      "Check for lost scenarios, combinations and verification obligations. Accept justified refinements. " +
      "Approve only the detailed version in plan. If it needs changes, return blocking findings for the planner to revise before fresh review. Never substitute the root proposal.",
  };
}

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

function projectedCheck(check: GateResult) {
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

// A correction can leave several checked trees in history. Only the batch
// bound to the reviewed commit is evidence for a later assignment.
export function verifiedSteps(task: ProjectTask) {
  const steps = [];
  let parent = task.base;
  let checks: GateResult[] = [];
  for (const [index, row] of task.history.entries()) {
    if (row.event === "staging") checks = [];
    if (row.event === "checking") checks.push(row.evidence as GateResult);
    if (row.event !== "committing") continue;
    const previous = task.history[index - 1];
    const intent = previous?.evidence as Reservation & { commit: unknown };
    const { head, ...change } = row.evidence as NonNullable<
      ProjectTask["reviewedChange"]
    > & { head: string };
    const { step, tree, attempt, reviewSession, checksDigest } = change;
    const cursor: number = steps.length;
    if (
      previous?.event !== "reserved" ||
      intent.pending !== "committing" ||
      intent.ref !== task.ref ||
      intent.step !== cursor ||
      intent.head !== parent ||
      intent.tree !== tree ||
      intent.attempt !== attempt ||
      JSON.stringify(intent.commit) !== JSON.stringify(change) ||
      change.parent !== parent ||
      step !== task.plan!.steps[cursor]?.id ||
      !reviewSession ||
      checksDigest !== "sha256:" + hash(JSON.stringify(checks)) ||
      !passedGates(
        { ...task, head: parent, cursor, tree, checks },
        task.project.environment!,
        attempt,
      )
    )
      return [];
    steps.push({
      step,
      parent,
      head,
      tree,
      attempt,
      reviewSession,
      verifiedSuites: checks.map((check) => check.request.suite!.id),
    });
    parent = head;
  }
  return steps.length === task.cursor && parent === task.head ? steps : [];
}

const respondingRoles = [
  "implementer",
  "codeReviewer",
  "finalReviewer",
  "corrector",
];

function settledEvidence(task: ProjectTask) {
  const historical: GateResult[] = [];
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
  // Reserve the latest verdict and writer response, even across a tree change.
  // Old risks and closed findings must not displace a necessary correction.
  const writers = discussion.map(
    (entry) => entry.role === "corrector" || entry.role === "implementer",
  );
  const required = new Set([
    writers.lastIndexOf(true),
    writers.lastIndexOf(false),
  ]);
  const applicable = () => discussion.filter((_, index) => required.has(index));
  const context = {
    feedback: task.feedback.map(displayEvidence),
    results: task.checks.map(projectedCheck),
    discussion: applicable(),
    historicalResults: [] as ReturnType<typeof projectedCheck>[],
    evidenceOmitted: {
      historicalResults: historical.length,
      discussion: discussion.length,
    },
  };
  let remaining = budget - Buffer.byteLength(JSON.stringify(context));
  if (remaining < 0)
    throw Error(
      "Unsafe or excessive task context. Required correction or review evidence cannot fit the role prompt.",
    );
  let priorBudget = Math.min(remaining, 64 * 1024);
  for (let i = discussion.length - 1; i >= 0; i--) {
    if (required.has(i)) continue;
    const size = Buffer.byteLength(JSON.stringify(discussion[i])) + 1;
    if (size > priorBudget) break;
    required.add(i);
    priorBudget -= size;
    remaining -= size;
  }
  context.discussion = applicable();
  context.evidenceOmitted.discussion =
    discussion.length - context.discussion.length;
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
