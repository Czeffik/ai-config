import { prepareTaskCommit, reviewedChange } from "./project-commit.js";
import type { GuidanceEvidence } from "./project-instructions.js";
import { validateWriter } from "./project-policy.js";
import {
  gateRequest,
  observeGate,
  passedGates,
  type GateRequest,
  type GateObservation,
} from "./project-gates.js";
import { containsCredential, freeze } from "./contract-values.js";
import {
  tokenStop,
  changedTask,
  rejectTask,
  detailSchema,
  reviewSchema,
  codeReviewSchema,
  testDraftSchema,
  subjectDraftSchema,
  validateDraft,
  type TaskCandidate,
  type TaskOutcome,
  type ProjectTask,
  type TaskTurn,
  type TaskRole,
  type TaskStep,
  type MeasuredText,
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
  ask(
    task: ProjectTask,
    assignment: Assignment,
    resource: string,
  ): Promise<TaskTurn>;
  branch(task: ProjectTask): void;
  inspect(task: ProjectTask): TaskCandidate;
  edit(
    task: ProjectTask,
    step: TaskStep,
    files: readonly MeasuredText[],
  ): TaskCandidate;
  check(
    task: ProjectTask,
    gate: GateRequest,
    resource: string,
  ): Promise<GateObservation>;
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
        .map((step) => ({ role: "detailPlanner", step }));
    case "plan-review":
      return [{ role: "planReviewer" }];
    case "implementing":
      return [{ role: "implementer", step }];
    case "test-draft":
      return [{ role: "testDrafter", step }];
    case "subject-draft":
      return [{ role: "subjectDrafter", step, diff: candidate!.diff }];
    case "correcting":
      return [{ role: "corrector", step, diff: candidate!.diff }];
    case "code-review":
      return [
        {
          role:
            t.cursor + 1 === steps.length ? "finalReviewer" : "codeReviewer",
          step,
          diff: candidate!.diff,
        },
      ];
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
function decodeAnswer(t: ProjectTask, answer: unknown) {
  switch (t.phase) {
    case "planning": {
      const plan = validateDraft(answer);
      return plan &&
        !plan.steps.some((s) =>
          s.files.some(
            (p) => p.toLowerCase() === t.project.recipePath?.toLowerCase(),
          ),
        )
        ? plan
        : null;
    }
    case "detailing":
      return validateAnswer(detailSchema.safeParse(answer));
    case "plan-review":
      return validateAnswer(reviewSchema.safeParse(answer));
    case "code-review":
      return validateAnswer(codeReviewSchema.safeParse(answer));
    case "test-draft":
      return validateAnswer(testDraftSchema.safeParse(answer));
    case "subject-draft": {
      const draft = validateAnswer(subjectDraftSchema.safeParse(answer));
      return draft && draft.tree === t.tree && draft.parent === t.head
        ? draft
        : null;
    }
    default:
      return validateWriter(
        answer,
        t.project.environment!,
        t.project.checkInitiation,
      );
  }
}

function correction(task: ProjectTask, feedback: readonly string[]): Patch {
  return {
    phase: "correcting",
    feedback,
    checks: [],
    reviewed: null,
    reviewedChange: null,
    subject: null,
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

function binding(t: ProjectTask, ports: TaskPorts) {
  return ports.digest(
    JSON.stringify([t.id, t.ref, t.head, t.cursor, t.attempt, t.tree]),
  );
}

function projectionBinding(
  t: ProjectTask,
  ports: TaskPorts,
  files: readonly MeasuredText[],
  checks: readonly string[],
) {
  return ports.digest(JSON.stringify([binding(t, ports), files, checks]));
}

function nextWriter(t: ProjectTask) {
  return t.project.testDraft
    ? ("test-draft" as const)
    : ("implementing" as const);
}

function afterTurns(
  t: ProjectTask,
  diff: string | undefined,
  results: readonly NonNullable<ReturnType<typeof decodeAnswer>>[],
  ports: TaskPorts,
  files: readonly MeasuredText[] | undefined,
  resource: string,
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
    if (
      "evidenceQuestions" in first &&
      Array.isArray(first.evidenceQuestions) &&
      first.evidenceQuestions.length
    ) {
      if (t.feedback.length)
        return {
          phase: "blocked",
          stop: "Unresolved evidence questions. Inspect the report before requesting changes.",
          feedback: first.evidenceQuestions,
        };
      return {
        feedback: [
          ...first.evidenceQuestions,
          ...t.checks.map((check) =>
            JSON.stringify({ ...check, output: check.output.slice(-4000) }),
          ),
        ],
      };
    }
    if (
      !first.blocking.length &&
      "subjectIssue" in first &&
      typeof first.subjectIssue === "string"
    ) {
      const title = t.plan!.steps[t.cursor]!.title;
      if (
        t.project.commitSubject === "draft-or-title" &&
        t.subject &&
        t.subject !== title
      )
        return { phase: "code-review", subject: null, feedback: [] };
      return {
        phase: "blocked",
        stop: "Commit subject rejected. Inspect the review and approved title.",
        feedback: [first.subjectIssue],
      };
    }
    return first.blocking.length
      ? correction(t, first.blocking)
      : {
          phase: "committing",
          feedback: [],
          reviewedChange: reviewedChange(t, diff!, ports.digest),
          reviewed: binding(t, ports),
        };
  }
  if ("draft" in first) return { phase: "implementing", draft: first.draft };
  if ("subject" in first)
    return { phase: "code-review", subject: first.subject };
  if (!files?.length)
    return { stop: "No measured change. Inspect the writer turn." };
  const attempt = t.attempt + 1;
  return {
    phase: "staging",
    attempt,
    correction: t.correction + Number(t.phase === "correcting"),
    frozen: {
      resource,
      files,
      binding: projectionBinding({ ...t, attempt }, ports, files, first.checks),
      summary: first.summary,
      checks: first.checks,
    },
  };
}

async function observeRoles(
  t: ProjectTask,
  requests: Assignment[],
  ports: TaskPorts,
  resource: string,
) {
  const observations = await Promise.allSettled(
    requests.map(async (request, index) => {
      const started = ports.now();
      const turn = await ports.ask(t, request, resource + "-" + index);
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
  let files: readonly MeasuredText[] | undefined;
  let partial: string | undefined;
  for (const entry of observations) {
    if (entry.status === "rejected") throw entry.reason;
    const { turn, call } = entry.value;
    const answer = decodeAnswer(t, turn.answer);
    files = turn.files;
    partial = turn.partial;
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
  let patch: Patch;
  if (partial || (stop && files?.length))
    patch = { pending: requests[0]!.role, stop: partial ?? stop };
  else if (
    stop &&
    t.phase === "subject-draft" &&
    t.project.commitSubject === "draft-or-title"
  )
    patch = { phase: "code-review" };
  else if (stop && t.phase === "test-draft") patch = { phase: "implementing" };
  else
    patch = stop
      ? { stop }
      : afterTurns(
          { ...t, calls },
          requests[0]?.diff,
          answers,
          ports,
          files,
          resource,
        );
  const evidence =
    t.phase === "implementing" || t.phase === "correcting"
      ? answers.map((a) => ({ ...a, attempt: patch.attempt }))
      : answers;
  return { patch: { ...patch, calls }, evidence };
}

async function workspaceEffect(
  commit: Extract<
    ReturnType<typeof prepareTaskCommit>,
    { kind: "prepared" }
  > | null,
  t: ProjectTask,
  ports: TaskPorts,
  resource: string,
): Promise<{ patch: Patch; evidence: unknown }> {
  const step = t.plan!.steps[t.cursor]!;
  switch (t.phase) {
    case "approved": {
      ports.branch(t);
      const candidate = ports.inspect(t);
      if (candidate.diff) throw Error("New task worktree is dirty.");
      return {
        patch: {
          phase: t.project.setup.length ? "setup" : nextWriter(t),
          tree: candidate.tree,
        },
        evidence: candidate.tree,
      };
    }
    case "staging": {
      const frozen = t.frozen!;
      if (
        !frozen ||
        frozen.binding !==
          projectionBinding(t, ports, frozen.files, frozen.checks) ||
        frozen.files.some((f) => !step.files.includes(f.path))
      )
        throw Error("Stale or invalid projection.");
      const result = ports.edit(t, step, frozen.files);
      if (!result.diff || result.tree === t.tree)
        throw Error("No measured candidate.");
      return {
        patch: {
          phase: "checking",
          tree: result.tree,
          feedback: [],
          checks: [],
          frozen: null,
        },
        evidence: {
          step: step.id,
          attempt: t.attempt,
          tree: result.tree,
          summary: frozen.summary,
          requested: frozen.checks,
        },
      };
    }
    case "setup":
    case "checking": {
      const gate = gateRequest(t, t.project.environment!, t.attempt);
      const check = observeGate(gate, await ports.check(t, gate, resource));
      inspectCandidate(t, ports);
      if (t.phase === "setup") {
        const setupDone = t.setupDone + Number(check.passed);
        return {
          patch: {
            setupDone,
            phase:
              setupDone === t.project.setup.length ? nextWriter(t) : "setup",
            stop: check.passed
              ? null
              : "Setup failed. Inspect the report before resuming.",
          },
          evidence: check,
        };
      }
      const checks = [...t.checks, check];
      const patch: Patch = check.passed
        ? {
            checks,
            phase:
              checks.length === t.project.checks.length
                ? t.project.commitSubject === "title"
                  ? "code-review"
                  : "subject-draft"
                : "checking",
          }
        : correction(t, [
            JSON.stringify({
              command: gate.suite!.id,
              tree: t.tree,
              suite: gate.suite!.probe,
              exit: check.exit,
              observed: check.observation,
              expected: gate.suite!.expectedDigest,
              expectedCommand: gate.suite!.commandDigest,
              reproduce: {
                argv: gate.argv,
                probe: gate.suite!.probe,
                input: gate.suite!.input,
                image: gate.image,
              },
              diagnostics: check.output.slice(-6000),
            }),
          ]);
      return { patch, evidence: check };
    }
    case "committing": {
      if (!commit) throw Error("Missing commit preparation.");
      const head = ports.commit(t, commit.evidence.subject);
      const cursor = t.cursor + 1;
      return {
        patch: {
          phase: cursor === t.plan!.steps.length ? "ready" : nextWriter(t),
          cursor,
          head,
          correction: 0,
          checks: [],
          reviewed: null,
          draft: null,
          subject: null,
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
  if (!isPlanning(t) && requests.length) {
    const requiredSubject = Number(t.project.commitSubject === "draft");
    const later = (t.plan!.steps.length - t.cursor - 1) * (2 + requiredSubject);
    const testDraft = t.phase === "test-draft";
    const subject = t.phase === "subject-draft";
    const optionalSubject = subject && !requiredSubject;
    if (t.project.maxTokens && (testDraft || optionalSubject))
      return "Cannot bound optional token use before mandatory calls.";
    const current =
      t.phase === "code-review"
        ? 1
        : subject
          ? 2
          : 2 + requiredSubject + Number(testDraft);
    if (t.calls.length + current + later > t.project.maxCalls)
      return "Reserved call budget required for remaining mandatory roles.";
  }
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

function recordedGates(t: ProjectTask) {
  const receipts = t.history.filter(
    (row) => row.event === "reserved" || row.event === "checking",
  );
  return t.checks.every((check, index) => {
    const gate = gateRequest(t, t.project.environment!, t.attempt, index);
    return receipts.some(
      (row, i) =>
        row.event === "checking" &&
        JSON.stringify(row.evidence) === JSON.stringify(check) &&
        receipts[i - 1]?.event === "reserved" &&
        JSON.stringify(
          (receipts[i - 1]?.evidence as { gate?: GateRequest })?.gate,
        ) === JSON.stringify(gate),
    );
  });
}

async function advance(t: ProjectTask, ports: TaskPorts): Promise<ProjectTask> {
  const candidate = inspectCandidate(t, ports);
  if (["code-review", "subject-draft", "committing"].includes(t.phase)) {
    if (
      !passedGates(t, t.project.environment!, t.attempt) ||
      !recordedGates(t) ||
      (t.phase === "committing" && t.reviewed !== binding(t, ports)) ||
      (t.phase === "committing" &&
        t.project.commitSubject === "draft" &&
        !t.subject)
    )
      return freeze({ ...t, stop: "Missing or stale independent evidence." });
  }
  const requests = assignments(t, candidate);
  const stop = stopReason(t, requests);
  if (stop) {
    if (
      t.phase === "test-draft" ||
      (t.phase === "subject-draft" &&
        t.project.commitSubject === "draft-or-title")
    )
      return recordTask(
        {
          ...t,
          stop: null,
          phase: t.phase === "test-draft" ? "implementing" : "code-review",
        },
        ports.now(),
        "skipped",
        { role: t.phase, reason: stop },
      );
    return recordTask({ ...t, stop }, ports.now(), "stopped", stop);
  }
  const commit =
    t.phase === "committing"
      ? prepareTaskCommit(t, candidate!, ports.commitGuidance(t), ports.digest)
      : null;
  if (commit?.kind === "rejected") return freeze({ ...t, stop: commit.reason });
  const pending = requests.length ? requests[0]!.role : t.phase;
  const resource = ports.digest(
    JSON.stringify([
      t.repo,
      t.id,
      t.created,
      t.ref,
      t.head,
      t.tree,
      t.cursor,
      t.attempt,
      t.history.length,
      pending,
    ]),
  );
  const reservation = recordTask(
    { ...t, pending, stop: null },
    ports.now(),
    "reserved",
    {
      pending,
      resource,
      attempt: t.attempt,
      ...(commit
        ? { subject: commit.evidence.subject, commit: commit.evidence }
        : {}),
      head: t.head,
      tree: t.tree,
      ref: t.ref,
      step: t.cursor,
      roles: requests.map((r) => ({
        role: r.role,
        step: r.step?.id ?? null,
        requested: t.team[r.role],
      })),
      ...(["checking", "setup"].includes(t.phase)
        ? { gate: gateRequest(t, t.project.environment!, t.attempt) }
        : {}),
    },
  );
  ports.save(reservation);
  const { patch, evidence } = requests.length
    ? await observeRoles(t, requests, ports, resource)
    : await workspaceEffect(commit, t, ports, resource);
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
  if (
    task.version !== 2 ||
    task.queue?.length ||
    task.pending ||
    terminal.includes(task.phase)
  )
    return rejectTask("This checkpoint does not allow automatic work.");
  if (
    !isPlanning(task) &&
    (!task.approval ||
      !task.plan ||
      !task.review ||
      task.review.blocking.length ||
      !task.project.environment ||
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
