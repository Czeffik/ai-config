import type {
  Change,
  Check,
  Files,
  Plan,
  Ports,
  Progress,
  Review,
} from "./local-types.js";

type Task = Plan["tasks"][number];
type EditResult =
  | Readonly<{ change: Change }>
  | Readonly<{ stopped: string; scopeChanged: boolean }>;

export type BranchContinuation = Readonly<{
  completedTasks: number;
  corrections: number;
  cumulative: Review | null;
}>;

type BranchDelivery = Readonly<{
  requirement: string;
  plan: Plan;
  baseline: Files;
  ports: Pick<Ports, "read" | "check" | "diff">;
  progress: Progress;
  branch: NonNullable<Ports["branch"]>;
  production(path: string): boolean;
  test(path: string): boolean;
  sameFiles(expected: Files, actual: Files): boolean;
  blockingFindings(review: Review): Review["findings"];
  maxCorrections: number;
  continuation: BranchContinuation;
  implement(task: Task, files: Files): Promise<EditResult>;
  correct(
    task: Task,
    files: Files,
    id: string,
    evidence: object,
  ): Promise<EditResult>;
  review(
    id: string,
    files: Files,
    instructions: string,
    evidence: object,
  ): Promise<Review | null>;
  taskContext(
    task: Task,
    files: Files,
  ): Readonly<Record<string, string | null>>;
}>;

type BranchEvidence = Readonly<{ check: Check; diff: string }>;

const correctionLimit =
  "Tests or blocking review findings remain unresolved after two corrections.";
const replan =
  "The required changes exceed a single approved task. Replan before continuing.";

export async function deliverBranch(delivery: BranchDelivery) {
  const { plan, ports, progress, branch, continuation } = delivery;
  for (const task of plan.tasks.slice(continuation.completedTasks)) {
    branch.begin(task.id, null);
    const parent = ports.read();
    const applied = await delivery.implement(task, parent);
    if ("stopped" in applied) {
      if (!applied.scopeChanged) return applied.stopped;
      branch.reopen();
      return replan;
    }
    progress.implementations.push(applied.change);
    const stopped = await verifyBranchTask(delivery, task, parent, null);
    if (stopped) return stopped;
  }
  return reviewCumulativeBranch(delivery);
}

function usedCorrections(delivery: BranchDelivery) {
  return (
    delivery.continuation.corrections + delivery.progress.corrections.length
  );
}

async function correctBranchTask(
  delivery: BranchDelivery,
  task: Task,
  files: Files,
  evidence: BranchEvidence,
  review: Review,
) {
  const { requirement, plan, progress, branch } = delivery;
  const correction = await delivery.correct(
    task,
    files,
    `correction-${usedCorrections(delivery) + 1}`,
    {
      requirement,
      task,
      tests: plan.tests,
      ...evidence,
      findings: delivery.blockingFindings(review),
      readOnlyFiles: delivery.taskContext(task, files),
    },
  );
  if ("stopped" in correction) {
    if (!correction.scopeChanged) return correction.stopped;
    branch.reopen();
    return replan;
  }
  progress.corrections.push(correction.change);
  return null;
}

async function reviewBranchCandidate(
  delivery: BranchDelivery,
  files: Files,
  id: string,
  instructions: string,
  evidence: object,
) {
  const { ports, progress } = delivery;
  const review = await delivery.review(
    id,
    files,
    `${instructions} Give each finding's location as an exact repository-relative path or path:line when possible.`,
    evidence,
  );
  if (!review)
    return {
      stopped: "The code reviewer returned an invalid review.",
    } as const;
  progress.codeReviews.push(review);
  if (!delivery.sameFiles(files, ports.read()))
    return { stopped: "The repository changed during review." } as const;
  return { review } as const;
}

function validateBranchChanges(
  delivery: BranchDelivery,
  task: Task,
  parent: Files,
  files: Files,
  requireAllPaths: boolean,
  repairing: boolean,
) {
  const { baseline, production, test } = delivery;
  const changedPaths = task.files.filter(
    (path) => Object.hasOwn(files, path) && files[path] !== parent[path],
  );
  if (
    !changedPaths.length ||
    (requireAllPaths && changedPaths.length !== task.files.length)
  )
    return "The candidate is missing changes to approved task paths.";
  if (
    !repairing &&
    (!changedPaths.some(production) || !changedPaths.some(test))
  )
    return "The candidate must include the task's production and dependent test changes.";
  if (
    !Object.keys(files).some(
      (path) => production(path) && files[path] !== baseline[path],
    )
  )
    return "The candidate has no Java production source changes from the original baseline.";
  return null;
}

async function verifyBranchTask(
  delivery: BranchDelivery,
  task: Task,
  parent: Files,
  repairing: Review | null,
) {
  const { requirement, plan, ports, progress, branch } = delivery;
  for (let attempt = 1; ; attempt++) {
    const files = ports.read();
    const invalid = validateBranchChanges(
      delivery,
      task,
      parent,
      files,
      !repairing && attempt === 1,
      repairing !== null,
    );
    if (invalid) return invalid;

    const check = Object.freeze({ ...ports.check() });
    progress.checks.push(check);
    if (!delivery.sameFiles(files, ports.read()))
      return "The repository changed during testing.";
    const diff = ports.diff();
    if (!diff.trim()) return "No Git diff is available for independent review.";

    const evidence = { check, diff };
    const reviewed = await reviewBranchCandidate(
      delivery,
      files,
      `candidate-${progress.checks.length}`,
      "Independently review this tested task increment, its rationale and dependent tests. Evaluate the acceptance criteria applicable to this task. Check that existing assertions retain their coverage and that the increment works before later tasks start.",
      {
        ...evidence,
        requirement,
        acceptanceCriteria: plan.acceptanceCriteria,
        task,
        rationale: branch.rationale(),
        tests: plan.tests,
        repairing: repairing ? delivery.blockingFindings(repairing) : [],
        readOnlyFiles: delivery.taskContext(task, files),
      },
    );
    if ("stopped" in reviewed) return reviewed.stopped;
    branch.reviewed(reviewed.review);
    if (check.passed && !delivery.blockingFindings(reviewed.review).length)
      return null;
    if (usedCorrections(delivery) >= delivery.maxCorrections)
      return correctionLimit;

    const stopped = await correctBranchTask(
      delivery,
      task,
      files,
      evidence,
      reviewed.review,
    );
    if (stopped) return stopped;
  }
}

export function taskForCumulativeFix(plan: Plan, findings: Review["findings"]) {
  const locations = findings.map(({ location }) =>
    location.replace(/:[1-9][0-9]*$/u, ""),
  );
  const matching = plan.tasks.filter(({ files }) =>
    locations.every((path) => files.includes(path)),
  );
  return matching.length === 1 ? matching[0] : null;
}

async function reviewCumulativeBranch(delivery: BranchDelivery) {
  const { requirement, plan, ports, progress, branch } = delivery;
  let prior = delivery.continuation.cumulative;
  if (prior && !delivery.blockingFindings(prior).length) return null;
  for (;;) {
    const files = ports.read();
    const evidence = branch.cumulative();
    if (!delivery.sameFiles(files, ports.read()))
      return "The repository changed before cumulative review.";
    if (!evidence.check.passed || !evidence.diff.trim())
      return "No checked cumulative Git diff is available for independent review.";

    let review = prior;
    if (review) {
      prior = null;
    } else {
      const reviewed = await reviewBranchCandidate(
        delivery,
        files,
        `cumulative-${progress.codeReviews.length + 1}`,
        "Independently review the cumulative committed changes against the full approved plan and acceptance criteria. Report concrete defects and test gaps across increments, and check that existing assertions retain their coverage.",
        { ...evidence, requirement, plan },
      );
      if ("stopped" in reviewed) return reviewed.stopped;
      review = reviewed.review;
      branch.final(review);
    }
    const findings = delivery.blockingFindings(review);
    if (!findings.length) return null;

    const task = taskForCumulativeFix(plan, findings);
    if (!task) {
      branch.reopen();
      return replan;
    }
    if (usedCorrections(delivery) >= delivery.maxCorrections)
      return correctionLimit;

    branch.begin(task.id, task.id);
    const stopped = await correctBranchTask(
      delivery,
      task,
      files,
      evidence,
      review,
    );
    if (stopped) return stopped;
    const failed = await verifyBranchTask(delivery, task, files, review);
    if (failed) return failed;
  }
}
