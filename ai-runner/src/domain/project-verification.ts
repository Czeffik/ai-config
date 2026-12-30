import {
  gateRequest,
  observedSuite,
  passedGates,
  type GateRequest,
  type GateResult,
} from "./project-gates.js";
import { recordedReviewSchema, type ProjectTask } from "./project-task.js";

type Reservation = Pick<ProjectTask, "ref" | "head" | "tree" | "attempt"> & {
  step: number;
  pending: string;
  gate?: GateRequest;
};

function reservation(t: ProjectTask, index: number) {
  const row = t.history[index - 1];
  if (row?.event !== "reserved") return null;
  const r = row.evidence as Reservation;
  return r?.pending === t.history[index]?.event &&
    r.ref === t.ref &&
    r.head === t.head &&
    r.step === t.cursor &&
    r.tree === t.tree &&
    r.attempt === t.attempt
    ? r
    : null;
}

function reviewerRole(t: ProjectTask) {
  return t.cursor + 1 === t.plan!.steps.length
    ? "finalReviewer"
    : "codeReviewer";
}

// A saved digest does not replace the independently settled reviewer response.
function validateClearedReview(t: ProjectTask) {
  const index = t.history.length - 1;
  const row = t.history[index];
  const call = t.calls.at(-1);
  const role = reviewerRole(t);
  if (
    row?.event !== role ||
    !reservation(t, index) ||
    !call?.sessionId ||
    call.error ||
    call.role !== role ||
    call.step !== t.plan!.steps[t.cursor]!.id ||
    t.calls.slice(0, -1).some((c) => c.sessionId === call.sessionId) ||
    !Array.isArray(row.evidence) ||
    row.evidence.length !== 1
  )
    return false;
  const verdict = recordedReviewSchema.safeParse(row.evidence[0]);
  return (
    verdict.success &&
    !verdict.data.blocking.length &&
    !verdict.data.evidenceQuestions.length &&
    !verdict.data.subjectIssue
  );
}

function gateReceiptIssue(
  t: ProjectTask,
  rowIndex: number,
  checkIndex: number,
) {
  const label = "check " + (checkIndex + 1);
  const saved = t.checks[checkIndex] as GateResult | undefined;
  if (!saved || checkIndex >= t.project.checks.length) return label;

  const gate = gateRequest(t, t.project.environment!, t.attempt, checkIndex);
  const expected = JSON.stringify(gate);
  if (
    JSON.stringify(reservation(t, rowIndex)?.gate) !== expected ||
    JSON.stringify(saved.request) !== expected ||
    JSON.stringify(saved.argv) !== JSON.stringify(gate.argv) ||
    JSON.stringify(t.history[rowIndex]!.evidence) !== JSON.stringify(saved)
  )
    return label + " receipt";

  const passed =
    saved.exit === 0 && observedSuite(gate.suite, saved.observation);
  if (saved.passed !== passed) return label + " command and probe observations";

  const failedPrefix =
    t.phase === "correcting" && checkIndex + 1 === t.checks.length;
  if (!saved.passed && !failedPrefix) return label + " passing result";

  return null;
}

// Count only the ordered batch after the last stage, even when two attempts
// have identical file contents. Failed prefixes are useful to a corrector.
function gateBatchIssue(t: ProjectTask, stageIndex: number) {
  let checkIndex = 0;
  for (let rowIndex = stageIndex + 1; rowIndex < t.history.length; rowIndex++) {
    const row = t.history[rowIndex]!;
    if (row.event === "reserved") {
      const intent = row.evidence as Reservation;
      if (!intent?.pending || t.history[rowIndex + 1]?.event !== intent.pending)
        return intent?.pending === "checking"
          ? "check " + (checkIndex + 1) + " settlement"
          : "an unsettled reservation";
    }
    if (row.event === "checking") {
      const issue = gateReceiptIssue(t, rowIndex, checkIndex);
      if (issue) return issue;
      checkIndex++;
    }
  }
  return checkIndex === t.checks.length
    ? null
    : "check " + (checkIndex + 1) + " settlement";
}

export function verificationStop(t: ProjectTask) {
  function missing(what: string) {
    return (
      "Missing or stale independent evidence for " +
      what +
      " on tree " +
      t.tree +
      " attempt " +
      t.attempt +
      ". The operator must reconcile the private journal and worktree before starting a new task."
    );
  }
  const stage = t.history.map((row) => row.event).lastIndexOf("staging");
  const staged = t.history[stage]?.evidence as
    { tree: string; attempt: number } | undefined;
  if (!t.tree || staged?.tree !== t.tree || staged.attempt !== t.attempt)
    return missing("the staged candidate");

  const gateIssue = gateBatchIssue(t, stage);
  if (gateIssue) return missing(gateIssue);
  const completed = t.checks.length;
  if (t.phase === "checking")
    return completed < t.project.checks.length
      ? null
      : missing("the next approved check");
  if (t.phase === "correcting" && t.checks.at(-1)?.passed === false)
    return null;
  if (!passedGates(t, t.project.environment!, t.attempt))
    return missing("check " + (completed + 1) + " in the approved batch");
  if (
    t.phase === "committing" &&
    (t.answeredEvidence ||
      t.rebutted ||
      t.evidenceRequests?.length ||
      !validateClearedReview(t))
  )
    return missing("a resolved review");
  return null;
}

export function disputedFinding(t: ProjectTask) {
  if (
    t.phase !== "correcting" ||
    !passedGates(t, t.project.environment!, t.attempt)
  )
    return false;
  const role = reviewerRole(t);
  const index = t.history.map((row) => row.event).lastIndexOf(role);
  const evidence = t.history[index]?.evidence;
  if (
    !reservation(t, index) ||
    !Array.isArray(evidence) ||
    evidence.length !== 1
  )
    return false;
  return validateFinding(evidence[0], t.feedback);
}

function validateFinding(value: unknown, feedback: readonly string[]) {
  const verdict = recordedReviewSchema.safeParse(value);
  return (
    verdict.success &&
    !!verdict.data.blocking.length &&
    JSON.stringify(verdict.data.blocking) === JSON.stringify(feedback)
  );
}
