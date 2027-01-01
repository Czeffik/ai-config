import {
  correction,
  reviewedCode,
  carriedAnswers,
  reconsiderFinding,
} from "./project-review.js";
import {
  draftedPlan,
  detailedPlan,
  type ReceivedDetail,
  incompleteFields,
  incompleteMessage,
  planInputProblems,
  revisePlan,
  pendingDetails,
  validConflict,
  reviewedPlan,
  planningBudgetStop,
} from "./project-planning.js";
import { checkSummary } from "./project-evidence.js";
import { stagedIncomplete, verificationStop } from "./project-verification.js";
import { prepareTaskCommit, reviewedChange } from "./project-commit.js";
import type { GuidanceEvidence } from "./project-instructions.js";
import { validateWriter } from "./project-policy.js";
import {
  gateRequest,
  observeGate,
  validGateRefusal,
  type GateRequest,
  type GateObservation,
  type GateNotStarted,
  type GateResult,
} from "./project-gates.js";
import { containsCredential, freeze } from "./contract-values.js";
import {
  tokenStop,
  executionCallShortfall,
  changedTask,
  rejectTask,
  detailSchema,
  planReviewSchema,
  passedPlanReview,
  codeReviewSchema,
  testDraftSchema,
  subjectDraftSchema,
  validateDraft,
  type TaskCandidate,
  type DetailConflict,
  type TaskOutcome,
  type ProjectTask,
  type TaskTurn,
  type TaskRole,
  type TaskStep,
  type MeasuredText,
  type TaskCall,
} from "./project-task.js";

export type Assignment = Readonly<{
  role: TaskRole;
  step?: TaskStep;
  diff?: string;
}>;
export type TaskPorts = Readonly<{
  now(): number;
  digest(value: string): string;
  baseFiles(task: ProjectTask): ((path: string) => boolean) | null;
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
  checkReadiness(
    settings: Readonly<{ image: string; timeoutSeconds: number }>,
  ): Promise<Readonly<{ kind: "ready" } | { kind: "refused"; reason: string }>>;
  check(
    task: ProjectTask,
    gate: GateRequest,
    resource: string,
  ): Promise<GateObservation | GateNotStarted>;
  commitGuidance(task: ProjectTask): GuidanceEvidence;
  commit(task: ProjectTask, subject: string): string;
}>;
type Patch = Partial<ProjectTask>;
type Effect = { patch: Patch; evidence: unknown; event?: "notStarted" };
export function recordTask(
  task: ProjectTask,
  at: number,
  event: string,
  evidence: unknown,
): ProjectTask {
  const receipt =
    event === "planner" || event === "planReviewer"
      ? { sessionId: task.calls.at(-1)?.sessionId ?? null }
      : {};
  return freeze({
    ...task,
    history: [...task.history, { at, event, evidence, ...receipt }],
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
const planningPhases = ["planning", "detailing", "plan-review"];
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
      return pendingDetails(t)
        .slice(0, t.project.parallel)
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
      return validateAnswer(planReviewSchema.safeParse(answer));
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
    default: {
      const writer = validateWriter(answer, t.phase === "correcting");
      if (
        t.phase === "correcting" &&
        stagedIncomplete(t) &&
        writer?.incomplete === undefined
      )
        return null;
      return writer;
    }
  }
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
  incomplete?: string | null,
) {
  const projection = incomplete === undefined ? [files] : [files, incomplete];
  return ports.digest(JSON.stringify([binding(t, ports), ...projection]));
}

function nextWriter(t: ProjectTask) {
  return t.project.testDraft
    ? ("test-draft" as const)
    : ("implementing" as const);
}

function afterTurn(
  t: ProjectTask,
  diff: string | undefined,
  answer: Exclude<
    NonNullable<ReturnType<typeof decodeAnswer>>,
    { approach: string }
  >,
  ports: TaskPorts,
  files: readonly MeasuredText[] | undefined,
  resource: string,
): Patch {
  if ("steps" in answer) return draftedPlan(t, answer);
  if ("blocking" in answer) {
    if (t.phase === "plan-review") return reviewedPlan(t, answer);
    const patch = reviewedCode(t, answer);
    return patch.phase === "committing"
      ? {
          ...patch,
          reviewedChange: reviewedChange(t, diff!, ports.digest),
          reviewed: binding(t, ports),
        }
      : patch;
  }
  if ("draft" in answer) return { phase: "implementing", draft: answer.draft };
  if ("subject" in answer)
    return { phase: "code-review", subject: answer.subject };
  if ("support" in answer && typeof answer.support === "string")
    return stagedIncomplete(t)
      ? {
          stop: "Known assignment work requires a measured correction. Inspect the worktree and report.",
        }
      : reconsiderFinding(t, answer.summary, answer.support, diff);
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
      binding: projectionBinding(
        { ...t, attempt },
        ports,
        files,
        answer.incomplete,
      ),
      summary: answer.summary,
      ...(answer.incomplete === undefined
        ? {}
        : { incomplete: answer.incomplete }),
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
  let single;
  const details = new Map<string, ReceivedDetail>();
  const conflicts: DetailConflict[] = [];
  const guidanceStops: string[] = [];
  let stop: string | null = null;
  let files: readonly MeasuredText[] | undefined;
  let partial: string | undefined;
  for (const entry of observations) {
    if (entry.status === "rejected") throw entry.reason;
    const { turn, call } = entry.value;
    const answer = decodeAnswer(t, turn.answer);
    files = turn.files;
    partial ??= turn.partial;
    if (answer && "support" in answer && answer.support && files?.length !== 0)
      partial ??=
        "A rebuttal requires a verified unchanged writer copy. Inspect the reserved copy.";
    if (answer) answers.push(answer);
    const error =
      call.error ??
      (!call.sessionId || sessions.has(call.sessionId)
        ? "Missing or repeated role session."
        : !answer
          ? "Invalid role output. Inspect the scope and response format."
          : null);
    sessions.add(call.sessionId);
    if (error || !answer) {
      calls.push({ ...call, error });
      stop ??= error;
      continue;
    }
    const incomplete =
      "approach" in answer
        ? incompleteFields(
            answer,
            t.detailRepairs.find((r) => r.step === call.step)?.fields,
          )
        : [];
    if (
      !incomplete.length &&
      "guidanceIssue" in answer &&
      answer.guidanceIssue
    ) {
      if ("approach" in answer) {
        const step = call.step!;
        const issue = answer.guidanceIssue;
        if (typeof issue === "string" || issue.kind === "owner") {
          const label =
            typeof issue === "string"
              ? "Unresolved guidance"
              : "Owner decision";
          const reason = `${label} for step ${step}. Inspect the private report before continuing.`;
          guidanceStops.push(reason);
          calls.push({ ...call, error: reason });
        } else if (validConflict(t, step, issue)) {
          conflicts.push({
            step,
            issue,
            sessionId: call.sessionId!,
            resource,
            ref: t.ref,
            head: t.head,
          });
          calls.push({
            ...call,
            error: `Assignment conflict for step ${step}.`,
          });
        } else {
          const reason = `Invalid assignment conflict for step ${step}.`;
          stop ??= reason;
          calls.push({ ...call, error: reason });
        }
        continue;
      }
      stop =
        "Unresolved guidance. Inspect the private report before continuing.";
      calls.push({ ...call, error: stop });
      continue;
    }
    if ("approach" in answer) {
      details.set(call.step!, {
        ...answer,
        sessionId: call.sessionId!,
        incomplete,
      });
    } else single = answer;
    calls.push(
      incomplete.length
        ? {
            ...call,
            error: incompleteMessage({ step: call.step!, fields: incomplete }),
          }
        : call,
    );
  }
  let patch: Patch;
  if (partial || (stop && files?.length))
    patch = { pending: requests[0]!.role, stop: partial ?? stop };
  else if (t.phase === "detailing")
    patch = detailedPlan(t, details, stop, conflicts, guidanceStops);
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
      : afterTurn(
          { ...t, calls },
          requests[0]?.diff,
          single!,
          ports,
          files,
          resource,
        );
  if (isPlanning(t) && patch.phase)
    patch = { ...patch, ref: planReference({ ...t, ...patch }, ports.digest) };
  const evidence =
    t.phase === "implementing" || t.phase === "correcting"
      ? answers.map((a) => ({ ...a, attempt: patch.attempt }))
      : answers;
  return { patch: { ...patch, calls }, evidence };
}

function afterSetup(t: ProjectTask, check: GateResult): Patch {
  const setupDone = t.setupDone + Number(check.passed);
  return {
    setupDone,
    phase: setupDone === t.project.setup.length ? nextWriter(t) : "setup",
    stop: check.passed
      ? null
      : "Setup failed. Inspect the report before resuming.",
  };
}

function checkFailure(t: ProjectTask, check: GateResult) {
  const { argv, image, suite } = check.request;
  return JSON.stringify({
    command: suite!.id,
    tree: t.tree,
    suite: suite!.probe,
    exit: check.exit,
    observed: check.observation,
    expected: suite!.expectedDigest,
    expectedCommand: suite!.commandDigest,
    reproduce: { argv, probe: suite!.probe, input: suite!.input, image },
    diagnostics: checkSummary(check).output.slice(-6000),
  });
}

function afterCheck(t: ProjectTask, check: GateResult): Patch {
  const checks = [...t.checks, check];
  if (check.passed && checks.length !== t.project.checks.length)
    return { checks, phase: "checking" };
  const incomplete = stagedIncomplete(t);
  const feedback = incomplete
    ? ["Writer reports incomplete assignment work: " + incomplete]
    : [];
  if (!check.passed) feedback.push(checkFailure(t, check));
  if (feedback.length) return { checks, ...correction(t, feedback) };
  return {
    checks,
    ...carriedAnswers({ ...t, checks }),
    phase:
      t.project.commitSubject === "title" ? "code-review" : "subject-draft",
  };
}

async function workspaceEffect(
  commit: Extract<
    ReturnType<typeof prepareTaskCommit>,
    { kind: "prepared" }
  > | null,
  t: ProjectTask,
  ports: TaskPorts,
  resource: string,
): Promise<Effect> {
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
          projectionBinding(t, ports, frozen.files, frozen.incomplete) ||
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
          subject: null,
          answeredEvidence: false,
          rebutted: false,
          feedback: [],
          checks: [],
          frozen: null,
        },
        evidence: {
          step: step.id,
          attempt: t.attempt,
          tree: result.tree,
          summary: frozen.summary,
          ...(frozen.incomplete === undefined
            ? {}
            : { incomplete: frozen.incomplete }),
        },
      };
    }
    case "setup":
    case "checking": {
      const gate = gateRequest(t, t.project.environment!, t.attempt);
      const observation = await ports.check(t, gate, resource);
      inspectCandidate(t, ports);
      if ("kind" in observation) {
        if (!validGateRefusal(observation))
          throw Error("Invalid gate launch refusal.");
        return {
          patch: { stop: observation.reason },
          event: "notStarted",
          evidence: {
            pending: t.phase,
            resource,
            gate,
            reason: observation.reason,
          },
        };
      }
      const check = observeGate(gate, observation);
      const patch =
        t.phase === "setup" ? afterSetup(t, check) : afterCheck(t, check);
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
    const optional =
      t.phase === "test-draft" ||
      (t.phase === "subject-draft" && t.project.commitSubject !== "draft");
    if (t.project.maxTokens && optional)
      return "Cannot bound optional token use before mandatory calls.";
    const budget = executionCallShortfall(t);
    if (budget) return budget;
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

function blockVerification(t: ProjectTask, ports: TaskPorts, stop: string) {
  return recordTask(
    { ...t, phase: "blocked", stop },
    ports.now(),
    "stopped",
    stop,
  );
}

function readinessStop(
  result: Awaited<ReturnType<TaskPorts["checkReadiness"]>>,
) {
  if (result?.kind === "ready" && Object.keys(result).length === 1) return null;
  if (
    result?.kind === "refused" &&
    typeof result.reason === "string" &&
    result.reason.trim() &&
    !containsCredential(result.reason) &&
    /^[a-zA-Z0-9 .()_-]{1,250}$/u.test(result.reason)
  )
    return result.reason;
  return "Project check readiness could not be verified.";
}

async function advance(t: ProjectTask, ports: TaskPorts): Promise<ProjectTask> {
  const candidate = inspectCandidate(t, ports);
  if (
    [
      "setup",
      "checking",
      "correcting",
      "code-review",
      "subject-draft",
      "committing",
    ].includes(t.phase)
  ) {
    const reason = verificationStop(t);
    if (reason) return blockVerification(t, ports, reason);
    if (
      (t.phase === "committing" && t.reviewed !== binding(t, ports)) ||
      (t.phase === "committing" &&
        t.project.commitSubject === "draft" &&
        !t.subject)
    )
      return blockVerification(
        t,
        ports,
        "Missing or stale independent evidence for the approved subject or candidate. The operator must inspect the review and private journal.",
      );
  }
  const requests = assignments(t, candidate);
  if (isPlanning(t)) {
    const reason = planningBudgetStop(t);
    if (reason) return blockVerification(t, ports, reason);
  }
  const stop = stopReason(t, requests);
  if (stop) {
    const reason = typeof stop === "string" ? stop : stop.reason;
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
        { role: t.phase, reason },
      );
    const evidence =
      typeof stop === "string" ? stop : { ...stop, ref: t.ref, head: t.head };
    return recordTask({ ...t, stop: reason }, ports.now(), "stopped", evidence);
  }
  if (
    t.phase === "test-draft" ||
    t.phase === "implementing" ||
    t.phase === "correcting"
  ) {
    const reason = readinessStop(
      await ports.checkReadiness({
        image: t.project.environment!.image,
        timeoutSeconds: t.project.timeoutSeconds,
      }),
    );
    if (reason)
      return recordTask({ ...t, stop: reason }, ports.now(), "stopped", reason);
    // Readiness can yield while the worktree is edited outside this workflow.
    inspectCandidate(t, ports);
  }
  const commit =
    t.phase === "committing"
      ? prepareTaskCommit(t, candidate!, ports.commitGuidance(t), ports.digest)
      : null;
  if (commit?.kind === "rejected")
    return blockVerification(t, ports, commit.reason);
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
  const { patch, evidence, event }: Effect = requests.length
    ? await observeRoles(t, requests, ports, resource)
    : await workspaceEffect(commit, t, ports, resource);
  if (requests.length) inspectCandidate(t, ports);
  const settled = recordTask(
    { ...reservation, pending: null, ...patch },
    ports.now(),
    event ?? pending,
    evidence,
  );
  if (pending !== "detailPlanner" || settled.phase !== "blocked")
    return settled;
  return recordTask(settled, ports.now(), "stopped", {
    reason: settled.stop,
    resource,
    ref: t.ref,
    head: t.head,
    sessions: settled.calls
      .slice(t.calls.length)
      .map(({ step, sessionId }) => ({ step, sessionId })),
  });
}

/** One foreground owner. A thrown port leaves its durable intent unsettled. */
export async function driveTask(
  task: ProjectTask,
  ports: TaskPorts,
): Promise<TaskOutcome> {
  if (task.pending || terminal.includes(task.phase))
    return rejectTask("This checkpoint does not allow automatic work.");
  if (task.phase === "detailing" && task.project.planningMode === "single")
    return rejectTask(
      "This detailing checkpoint conflicts with the pinned planning mode.",
    );
  if (
    !isPlanning(task) &&
    (!task.approval ||
      !task.plan ||
      !passedPlanReview(task.review) ||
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
      if (current.phase !== "planning") {
        const hasBaseFile = ports.baseFiles(current);
        if (!hasBaseFile) {
          current = freeze({
            ...current,
            stop: "Cannot read the pinned project inventory.",
          });
          ports.save(current);
          return changedTask(current);
        }
        const missing = planInputProblems(current, hasBaseFile);
        if (missing) {
          if (!isPlanning(current)) return rejectTask(missing);
          const revised = {
            ...current,
            ...revisePlan(current, [...current.feedback, missing], missing),
            review: null,
          };
          current = recordTask(
            { ...revised, ref: planReference(revised, ports.digest) },
            ports.now(),
            "infeasible",
            missing,
          );
          ports.save(current);
          continue;
        }
      }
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
