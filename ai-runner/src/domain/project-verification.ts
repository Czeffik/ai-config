import {
  gateRequest,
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

// A saved digest does not replace the independently settled reviewer response.
function validateClearedReview(t: ProjectTask) {
  const index = t.history.length - 1;
  const row = t.history[index];
  const call = t.calls.at(-1);
  const role =
    t.cursor + 1 === t.plan!.steps.length ? "finalReviewer" : "codeReviewer";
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

// Count only the ordered batch after the last stage, even when two attempts
// have identical file contents. Failed prefixes are useful to a corrector.
export function verifiedCheckpoint(t: ProjectTask) {
  const stage = t.history.map((row) => row.event).lastIndexOf("staging");
  const staged = t.history[stage]?.evidence as
    { tree: string; attempt: number } | undefined;
  if (!t.tree || staged?.tree !== t.tree || staged.attempt !== t.attempt)
    return false;
  let index = 0;
  for (let i = stage + 1; i < t.history.length; i++) {
    const row = t.history[i]!;
    if (row.event !== "checking") continue;
    const saved = t.checks[index] as GateResult | undefined;
    if (!saved || index >= t.project.checks.length) return false;
    const gate = gateRequest(t, t.project.environment!, t.attempt, index);
    const expected = JSON.stringify(gate);
    if (
      JSON.stringify(reservation(t, i)?.gate) !== expected ||
      JSON.stringify(saved.request) !== expected ||
      JSON.stringify(saved.argv) !== JSON.stringify(gate.argv) ||
      JSON.stringify(row.evidence) !== JSON.stringify(saved) ||
      (!saved.passed &&
        (t.phase !== "correcting" || index + 1 !== t.checks.length))
    )
      return false;
    index++;
  }
  if (index !== t.checks.length) return false;
  if (t.phase === "checking") return index < t.project.checks.length;
  if (t.phase === "correcting" && t.checks.at(-1)?.passed === false)
    return true;
  return (
    passedGates(t, t.project.environment!, t.attempt) &&
    (t.phase !== "committing" ||
      (!t.answeredEvidence &&
        !t.rebutted &&
        !t.evidenceRequests?.length &&
        validateClearedReview(t)))
  );
}

export function disputedFinding(t: ProjectTask) {
  if (
    t.phase !== "correcting" ||
    !passedGates(t, t.project.environment!, t.attempt)
  )
    return false;
  const role =
    t.cursor + 1 === t.plan!.steps.length ? "finalReviewer" : "codeReviewer";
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
