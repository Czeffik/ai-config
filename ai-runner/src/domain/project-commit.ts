import type { ProjectTask, TaskCandidate } from "./project-task.js";
import type { GuidanceEvidence } from "./project-instructions.js";

type Digest = (text: string) => string;

export function plannedCommits(task: ProjectTask) {
  const mode = task.project.commitSubject;
  return task.plan!.steps.map(({ id, title }) => ({
    step: id,
    subject: mode === "title" ? title : null,
    ...(mode === "draft-or-title" ? { fallback: title } : {}),
  }));
}

export function reviewedChange(
  task: ProjectTask,
  diff: string,
  digest: Digest,
) {
  return {
    attempt: task.attempt,
    subject: task.subject ?? task.plan!.steps[task.cursor]!.title,
    reviewSession: task.calls.at(-1)?.sessionId ?? "",
    step: task.plan!.steps[task.cursor]!.id,
    parent: task.head,
    tree: task.tree!,
    diffDigest: "sha256:" + digest(diff),
    checksDigest: "sha256:" + digest(JSON.stringify(task.checks)),
  };
}

// A passing review covers exactly one checked change. Re-observe the staged
// paths and diff before reserving Git, including after process restart.
export function prepareTaskCommit(
  task: ProjectTask,
  candidate: TaskCandidate,
  guidance: GuidanceEvidence,
  digest: Digest,
) {
  const step = task.plan!.steps[task.cursor]!;
  const last = task.calls.at(-1);
  const checked =
    task.checks.length === task.project.checks.length &&
    task.checks.every(
      (check, i) =>
        check.passed &&
        JSON.stringify(check.argv) === JSON.stringify(task.project.checks[i]),
    );
  const reviewed = reviewedChange(task, candidate.diff, digest);
  if (
    !checked ||
    last?.role !==
      (task.cursor + 1 === task.plan!.steps.length
        ? "finalReviewer"
        : "codeReviewer") ||
    last.step !== step.id ||
    last.error ||
    !last.sessionId ||
    !task.reviewedChange ||
    task.reviewedChange.step !== reviewed.step ||
    task.reviewedChange.attempt !== reviewed.attempt ||
    task.reviewedChange.reviewSession !== reviewed.reviewSession ||
    task.reviewedChange.subject !== reviewed.subject ||
    task.reviewedChange.parent !== reviewed.parent ||
    task.reviewedChange.tree !== reviewed.tree ||
    task.reviewedChange.diffDigest !== reviewed.diffDigest ||
    task.reviewedChange.checksDigest !== reviewed.checksDigest
  )
    return {
      kind: "rejected" as const,
      reason:
        "Commit requires checks and independent review of this exact change.",
    };
  if (
    !candidate.diff ||
    candidate.tree !== task.tree ||
    !candidate.paths.length ||
    candidate.paths.some((path) => !step.files.includes(path)) ||
    !reviewed.subject.trim() ||
    /[\p{Cc}\p{Cf}]/u.test(reviewed.subject)
  )
    return {
      kind: "rejected" as const,
      reason:
        "Commit requires a nonempty staged change within this step and its approved one-line message.",
    };
  if (
    guidance.phase !== "committing" ||
    guidance.role !== "runner" ||
    JSON.stringify(guidance.scope) !== JSON.stringify(step.scope) ||
    !guidance.selected.some(
      (entry) =>
        entry.source === "distribution:rules/commits.md#atomic-commits",
    )
  )
    return {
      kind: "rejected" as const,
      reason:
        "Commit requires pinned atomic commit instructions for this step.",
    };
  return {
    kind: "prepared" as const,
    evidence: {
      ...reviewed,
      paths: candidate.paths,
      tests: step.tests,
      guidance,
    },
  };
}
