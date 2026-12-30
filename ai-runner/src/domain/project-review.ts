import { checkSummary, maxInlineCheckOutputBytes } from "./project-evidence.js";
import type {
  EvidenceQuestion,
  ProjectTask,
  TaskReview,
} from "./project-task.js";

type Patch = Partial<ProjectTask>;
type CodeReview = TaskReview & {
  evidenceQuestions?: readonly EvidenceQuestion[];
  subjectIssue?: string | null;
};

export function correction(
  task: ProjectTask,
  feedback: readonly string[],
): Patch {
  return {
    phase: "correcting",
    feedback,
    reviewed: null,
    reviewedChange: null,
    subject: null,
    stop:
      task.correction >= task.project.corrections
        ? "Correction limit reached. Inspect the worktree and report."
        : null,
  };
}

function answers(t: ProjectTask, questions: readonly EvidenceQuestion[]) {
  const feedback: string[] = [];
  const missing: string[] = [];
  for (const { check, fact, suite } of questions) {
    const row = t.checks[check - 1];
    const label =
      "Check " + check + " on tree " + t.tree + " attempt " + t.attempt;
    const result = row && checkSummary(row);
    let status: string = result?.logStatus ?? "unavailable";
    if (
      result &&
      status === "available" &&
      new TextEncoder().encode(result.output).length > maxInlineCheckOutputBytes
    )
      status = "truncated in role view";
    if (
      !result?.passed ||
      result.tree !== t.tree ||
      result.attempt !== t.attempt ||
      (fact === "exit" && result.exitCode === null) ||
      (fact === "log" && status !== "available") ||
      (fact === "suite" && !result.verifiedSuites.includes(suite!))
    ) {
      const reason =
        label +
        " lacks verified " +
        fact +
        (suite ? " " + suite : "") +
        (fact === "log" ? " (" + status + ")" : "") +
        ".";
      feedback.push(reason);
      missing.push(reason);
      continue;
    }
    const proof = {
      result: "passed",
      input:
        "approved probe input supplied in results[" +
        (check - 1) +
        "].request.suite.input",
      exit: "exit status " + result.exitCode,
      log:
        "complete sanitized log supplied in results[" +
        (check - 1) +
        "].output",
      suite:
        "approved probe " +
        suite +
        " passed. Only its approved assertions are verified",
    };
    feedback.push(label + " — " + proof[fact] + ". Reassess independently.");
  }
  return { feedback, missing: missing.join(" ") };
}

// A mixed finding must be reconsidered on the replacement tree. Even absent
// proof must reach that candidate's reviewer before it can stop the attempt.
export function carriedAnswers(t: ProjectTask): Patch {
  return t.evidenceRequests?.length
    ? { feedback: answers(t, t.evidenceRequests).feedback }
    : {};
}

function blocked(reason: string, feedback: readonly string[]): Patch {
  return { phase: "blocked", stop: reason, feedback };
}

export function reviewedCode(t: ProjectTask, review: CodeReview): Patch {
  const questions = review.evidenceQuestions ?? [];
  const required = [...(t.evidenceRequests ?? []), ...questions];
  if (review.blocking.length)
    return {
      ...correction(t, review.blocking),
      evidenceRequests: required,
    };
  const proof = answers(t, required);
  if (proof.missing)
    return blocked(
      proof.missing +
        " The check adapter owner must supply the missing observation in a newly approved recipe.",
      proof.feedback,
    );
  if (t.reconsideration && questions.length)
    return blocked(
      "Unresolved evidence questions on tree " +
        t.tree +
        ". The operator must inspect the report and settle the dispute.",
      proof.feedback,
    );
  const reconsider: Patch = {
    phase: "code-review",
    feedback: proof.feedback,
    evidenceRequests: [],
    reconsideration: questions.length
      ? "evidence"
      : (t.reconsideration ?? null),
  };
  if (review.subjectIssue) {
    const title = t.plan!.steps[t.cursor]!.title;
    if (
      t.project.commitSubject === "draft-or-title" &&
      t.subject &&
      t.subject !== title
    )
      return { ...reconsider, subject: null };
    return blocked(
      "Commit subject rejected. Inspect the review and approved title.",
      [review.subjectIssue],
    );
  }
  return questions.length
    ? reconsider
    : {
        phase: "committing",
        feedback: [],
        evidenceRequests: [],
        reconsideration: null,
      };
}
