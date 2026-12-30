import { prepareTaskCommit, reviewedChange } from "./project-commit.js";
import type { GuidanceEvidence } from "./project-instructions.js";
import { containsCredential, freeze } from "./contract-values.js";
import {
  tokenStop,
  changedTask,
  rejectTask,
  detailSchema,
  reviewSchema,
  editSchema,
  validateDraft,
  nextBatch,
  type TaskCandidate,
  type TaskOutcome,
  type ProjectTask,
  type TaskTurn,
  type TaskCheck,
  type TaskRole,
  type TaskStep,
  type Proposal,
  type TaskCall,
  type TaskReview,
} from "./project-task.js";

export type Assignment = Readonly<{
  role: TaskRole;
  step?: TaskStep;
  diff?: string;
}>;
export type TaskPorts = Readonly<{
  now(): number;
  digest(value: string): string;
  guidance(
    task: ProjectTask,
  ):
    { kind: "verified"; digest: string } | { kind: "rejected"; reason: string };
  save(task: ProjectTask): void;
  ask(task: ProjectTask, assignment: Assignment): Promise<TaskTurn>;
  branch(task: ProjectTask): void;
  inspect(task: ProjectTask): TaskCandidate;
  edit(
    task: ProjectTask,
    step: TaskStep,
    proposal: Proposal,
  ): TaskCandidate | { refused: string };
  check(task: ProjectTask, argv: readonly string[]): TaskCheck;
  commitGuidance(task: ProjectTask): GuidanceEvidence;
  commit(task: ProjectTask, subject: string): string;
}>;
type Patch = Partial<ProjectTask>;
export function recordTask(
  task: ProjectTask,
  at: number,
  event: string,
  evidence: unknown,
): ProjectTask {
  return freeze({
    ...task,
    history: [...task.history, { at, event, evidence }],
  });
}
export function planReference(t: ProjectTask, digest: TaskPorts["digest"]) {
  const {
    version,
    id,
    repo,
    base,
    request,
    instructions,
    revision,
    planRound,
    plan,
    project,
    team,
  } = t;
  return digest(
    JSON.stringify({
      version,
      launcher: t.launcher,
      guidanceDigest: t.guidanceDigest,
      id,
      repo,
      base,
      request,
      instructions,
      revision,
      planRound,
      plan,
      project,
      team,
    }),
  );
}
const terminal = ["questions", "reviewed", "blocked", "ready", "accepted"];
export const planningPhases = ["planning", "detailing", "plan-review"];
export function isPlanning(t: ProjectTask) {
  return planningPhases.includes(t.phase);
}

function assignments(
  t: ProjectTask,
  candidate: TaskCandidate | null,
): Assignment[] {
  const steps = t.plan?.steps ?? [];
  const step = steps[t.cursor]!;
  switch (t.phase) {
    case "planning":
      return [{ role: "planner" }];
    case "detailing":
      return steps
        .slice(t.detailed, t.detailed + t.project.parallel)
        .map((step) => ({ role: "planner", step }));
    case "plan-review":
      return [{ role: "planReviewer" }];
    case "implementing":
      return nextBatch(steps, t.cursor, t.project.parallel).map((step) => ({
        role: "implementer",
        step,
      }));
    case "correcting":
      return [{ role: "corrector", step, diff: candidate!.diff }];
    case "code-review":
      return [{ role: "codeReviewer", step, diff: candidate!.diff }];
    default:
      return [];
  }
}
function validateAnswer<T>(
  result: { success: true; data: T } | { success: false },
) {
  return result.success && !containsCredential(result.data)
    ? result.data
    : null;
}
function decodeAnswer(phase: ProjectTask["phase"], answer: unknown) {
  switch (phase) {
    case "planning":
      return validateDraft(answer);
    case "detailing":
      return validateAnswer(detailSchema.safeParse(answer));
    case "plan-review":
    case "code-review":
      return validateAnswer(reviewSchema.safeParse(answer));
    default: {
      const proposal = validateAnswer(editSchema.safeParse(answer));
      return proposal?.guidanceIssue || proposal?.edits.length
        ? proposal
        : null;
    }
  }
}

function correction(task: ProjectTask, feedback: readonly string[]): Patch {
  return {
    phase: "correcting",
    feedback,
    checks: [],
    stop:
      task.correction >= task.project.corrections
        ? "Correction limit reached. Inspect the worktree and report."
        : null,
  };
}

function reviewedPlan(t: ProjectTask, review: TaskReview): Patch {
  if (!review.blocking.length)
    return { review, phase: "reviewed", feedback: [] };
  if (t.planRound >= t.project.planRevisions)
    return {
      review,
      phase: "blocked",
      feedback: review.blocking,
      stop: "Revise the plan to address the blocking findings.",
    };
  return {
    review,
    phase: "planning",
    feedback: review.blocking,
    planRound: t.planRound + 1,
    guidanceDigest: null,
    detailed: 0,
  };
}

function afterTurns(
  t: ProjectTask,
  diff: string | undefined,
  results: readonly NonNullable<ReturnType<typeof decodeAnswer>>[],
  ports: TaskPorts,
): Patch {
  const first = results[0]!;
  if ("steps" in first) {
    const phase = first.questions.length
      ? "questions"
      : first.steps.length > 1
        ? "detailing"
        : "plan-review";
    return {
      phase,
      plan: first,
      guidanceDigest: null,
      ref: planReference(
        { ...t, plan: first, guidanceDigest: null },
        ports.digest,
      ),
    };
  }
  if ("approach" in first) {
    const steps = t.plan!.steps.map((step, index) => {
      const detail = results[index - t.detailed];
      if (!detail || !("approach" in detail)) return step;
      return { ...step, approach: detail.approach, tests: detail.tests };
    });
    const plan = { ...t.plan!, steps };
    const detailed = t.detailed + results.length;
    return {
      plan,
      detailed,
      phase: detailed === steps.length ? "plan-review" : "detailing",
      ref: planReference({ ...t, plan }, ports.digest),
    };
  }
  if ("blocking" in first) {
    if (t.phase === "plan-review") {
      const patch = reviewedPlan(t, first);
      return { ...patch, ref: planReference({ ...t, ...patch }, ports.digest) };
    }
    return first.blocking.length
      ? correction(t, first.blocking)
      : {
          phase: "committing",
          feedback: [],
          reviewedChange: reviewedChange(t, diff!, ports.digest),
        };
  }
  const queue = [...(results as readonly Proposal[]), ...t.queue];
  return {
    phase: "applying",
    queue,
    correction: t.correction + Number(t.phase === "correcting"),
  };
}

async function observeRoles(
  t: ProjectTask,
  requests: Assignment[],
  ports: TaskPorts,
) {
  const observations = await Promise.allSettled(
    requests.map(async (request) => {
      const started = ports.now();
      const turn = await ports.ask(t, request);
      const call: TaskCall = {
        ...(turn.guidance ? { guidance: turn.guidance } : {}),
        role: request.role,
        step: request.step?.id ?? null,
        requested: t.team[request.role],
        sessionId: turn.sessionId,
        usage: turn.usage,
        started,
        durationMs: ports.now() - started,
        error: turn.error ?? null,
      };
      return { turn, call };
    }),
  );
  const sessions = new Set(t.calls.map((c) => c.sessionId));
  const calls = [...t.calls];
  const answers = [];
  let stop: string | null = null;
  for (const entry of observations) {
    if (entry.status === "rejected") throw entry.reason;
    const { turn, call } = entry.value;
    const answer = decodeAnswer(t.phase, turn.answer);
    const error =
      call.error ??
      (answer && "guidanceIssue" in answer && answer.guidanceIssue
        ? "Unresolved guidance. Inspect the private report before continuing."
        : null) ??
      (!call.sessionId || sessions.has(call.sessionId)
        ? "Missing or repeated role session."
        : !answer
          ? "Invalid role output. Inspect the scope and response format."
          : null);
    sessions.add(call.sessionId);
    calls.push({ ...call, error });
    if (error) stop = error;
    if (answer) answers.push(answer);
  }
  const patch = stop
    ? { stop }
    : afterTurns(t, requests[0]?.diff, answers, ports);
  const evidence =
    t.phase === "implementing" || t.phase === "correcting"
      ? answers.map((a) => ({
          summary: "summary" in a ? a.summary : "",
          ...("guidanceIssue" in a && a.guidanceIssue
            ? { guidanceIssue: a.guidanceIssue }
            : {}),
        }))
      : answers;
  return { patch: { ...patch, calls }, evidence };
}

function workspaceEffect(
  commit: Extract<
    ReturnType<typeof prepareTaskCommit>,
    { kind: "prepared" }
  > | null,
  t: ProjectTask,
  ports: TaskPorts,
): { patch: Patch; evidence: unknown } {
  const step = t.plan!.steps[t.cursor]!;
  switch (t.phase) {
    case "approved": {
      ports.branch(t);
      const candidate = ports.inspect(t);
      if (candidate.diff) throw Error("New task worktree is dirty.");
      return {
        patch: {
          phase: t.project.setup.length ? "setup" : "implementing",
          tree: candidate.tree,
        },
        evidence: candidate.tree,
      };
    }
    case "setup": {
      const check = ports.check(t, t.project.setup[t.setupDone]!);
      const setupDone = t.setupDone + Number(check.passed);
      return {
        patch: {
          setupDone,
          phase:
            setupDone === t.project.setup.length ? "implementing" : "setup",
          stop: check.passed
            ? null
            : "Setup failed. Inspect the report before resuming.",
        },
        evidence: check,
      };
    }
    case "applying": {
      const [proposal, ...queue] = t.queue;
      const allowed = proposal!.edits.every((e) => step.files.includes(e.path));
      const result = allowed
        ? ports.edit(t, step, proposal!)
        : { refused: "Only approved files may be edited." };
      if ("refused" in result || !result.diff) {
        const reason =
          "refused" in result
            ? result.refused
            : "No change from parent. Supply a real edit.";
        return {
          patch: {
            queue,
            ...correction(t, [...t.feedback, reason]),
            ...("tree" in result ? { tree: result.tree } : {}),
          },
          evidence: reason,
        };
      }
      return {
        patch: { queue, phase: "checking", tree: result.tree, checks: [] },
        evidence: {
          step: step.id,
          tree: result.tree,
          summary: proposal!.summary,
        },
      };
    }
    case "checking": {
      const check = ports.check(t, t.project.checks[t.checks.length]!);
      const checks = [...t.checks, check];
      const patch: Patch = check.passed
        ? {
            checks,
            phase:
              checks.length === t.project.checks.length
                ? "code-review"
                : "checking",
          }
        : correction(t, [
            ...t.feedback,
            `Failed ${JSON.stringify(check.argv)}\n${check.output}`,
          ]);
      return { patch, evidence: check };
    }
    case "committing": {
      if (!commit) throw Error("Missing commit preparation.");
      const head = ports.commit(t, commit.evidence.subject);
      const cursor = t.cursor + 1;
      const phase =
        cursor === t.plan!.steps.length
          ? "ready"
          : t.queue.length
            ? "applying"
            : "implementing";
      return {
        patch: {
          phase,
          cursor,
          head,
          correction: 0,
          checks: [],
          reviewedChange: null,
        },
        evidence: { ...commit.evidence, head },
      };
    }
    default:
      throw Error("Unsupported task effect.");
  }
}

function inspectCandidate(task: ProjectTask, ports: TaskPorts) {
  if (task.tree === null) return null;
  const candidate = ports.inspect(task);
  if (candidate.tree !== task.tree) throw Error("Candidate changed.");
  return candidate;
}

function stopReason(t: ProjectTask, requests: Assignment[]) {
  if (t.phase === "correcting" && t.correction >= t.project.corrections)
    return "Correction limit reached. Inspect the worktree and report.";
  if (requests.length) {
    const reason = tokenStop(t);
    if (reason) return reason;
  }
  if (t.calls.length + requests.length > t.project.maxCalls)
    return "Task call limit reached.";
  return null;
}

async function advance(t: ProjectTask, ports: TaskPorts): Promise<ProjectTask> {
  const candidate = inspectCandidate(t, ports);
  const requests = assignments(t, candidate);
  const stop = stopReason(t, requests);
  if (stop) return freeze({ ...t, stop });
  const commit =
    t.phase === "committing"
      ? prepareTaskCommit(t, candidate!, ports.commitGuidance(t), ports.digest)
      : null;
  if (commit?.kind === "rejected") return freeze({ ...t, stop: commit.reason });
  const pending = requests.length ? requests[0]!.role : t.phase;
  const reservation = recordTask(
    { ...t, pending, stop: null },
    ports.now(),
    "reserved",
    {
      pending,
      head: t.head,
      tree: t.tree,
      ref: t.ref,
      step: t.cursor,
      roles: requests.map((r) => ({
        role: r.role,
        step: r.step?.id ?? null,
        requested: t.team[r.role],
      })),
      ...(t.phase === "checking"
        ? { argv: t.project.checks[t.checks.length] }
        : {}),
      ...(t.phase === "setup" ? { argv: t.project.setup[t.setupDone] } : {}),
    },
  );
  ports.save(reservation);
  const { patch, evidence } = requests.length
    ? await observeRoles(t, requests, ports)
    : workspaceEffect(commit, t, ports);
  if (requests.length) inspectCandidate(t, ports);
  return recordTask(
    { ...reservation, pending: null, ...patch },
    ports.now(),
    pending,
    evidence,
  );
}

/** One foreground owner. A thrown port leaves its durable intent unsettled. */
export async function driveTask(
  task: ProjectTask,
  ports: TaskPorts,
): Promise<TaskOutcome> {
  if (task.pending || terminal.includes(task.phase))
    return rejectTask("This checkpoint does not allow automatic work.");
  if (
    !isPlanning(task) &&
    (!task.approval ||
      !task.plan ||
      !task.review ||
      task.review.blocking.length ||
      !task.project.checks.length ||
      task.ref !== planReference(task, ports.digest))
  )
    return rejectTask("Missing or stale approval for this plan and recipe.");
  let current = task;
  do {
    if (
      current === task ||
      current.phase === "planning" ||
      !current.guidanceDigest
    ) {
      const verified = ports.guidance(current);
      if (verified.kind === "rejected") {
        current = freeze({ ...current, stop: verified.reason });
        ports.save(current);
        return changedTask(current);
      }
      if (current.phase !== "planning") {
        if (current.guidanceDigest === null && isPlanning(current)) {
          const pinned = { ...current, guidanceDigest: verified.digest };
          current = freeze({
            ...pinned,
            ref: planReference(pinned, ports.digest),
          });
        } else if (current.guidanceDigest !== verified.digest) {
          return rejectTask(
            "Pinned plan guidance changed. Inspect the original launcher and task.",
          );
        }
      }
    }
    current = await advance(current, ports);
    ports.save(current);
  } while (!current.stop && !terminal.includes(current.phase));
  return changedTask(current);
}
