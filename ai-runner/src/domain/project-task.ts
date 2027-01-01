import { z } from "zod";
import {
  freeze,
  containsCredential,
  type DeepReadonly,
} from "./contract-values.js";
import { commandSchema, environmentSchema } from "./project-policy.js";
import type { GateResult } from "./project-gates.js";
import { relativePath } from "./contracts.js";
import type { GuidanceEvidence } from "./project-instructions.js";
import { subjects } from "./project-guidance-map.js";

export type TaskChoice = Readonly<{
  model: string;
  effort: "low" | "medium" | "high";
}>;
export type TaskTurn = Readonly<{
  guidance?: GuidanceEvidence;
  sessionId: string | null;
  usage: Readonly<{
    inputTokens: number | null;
    cachedInputTokens: number | null;
    outputTokens: number | null;
    reasoningOutputTokens: number | null;
  }> | null;
  answer: unknown;
  // Measured by the runner after verified writer exit, never decoded from JSON.
  files?: readonly MeasuredText[];
  partial?: string;
  error?: string;
}>;
/** Absence is measured as null. A zero-byte file has empty string content. */
export type MeasuredText = Readonly<{ path: string; content: string | null }>;
export type TaskTarget = Readonly<{
  repo: string;
  cwd: string;
  branch: string;
  head: string;
  base: string;
}>;
export type TaskCandidate = Readonly<{
  tree: string;
  diff: string;
  paths: readonly string[];
}>;

const model = z.strictObject({
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/),
  effort: z.enum(["low", "medium", "high"]),
});
const roles = z.strictObject({
  planner: model,
  planReviewer: model,
  implementer: model,
  corrector: model,
  codeReviewer: model,
  detailPlanner: model,
  finalReviewer: model,
  testDrafter: model,
  subjectDrafter: model,
});
export type TaskTeam = DeepReadonly<z.infer<typeof roles>>;
export type TaskRole = keyof TaskTeam;
const taskFiles = z.array(relativePath).min(1);
const scopeSchema = z
  .array(
    z.strictObject({
      files: taskFiles,
      subjects: z.array(subjects).min(1).max(subjects.options.length),
    }),
  )
  .min(1);
type TaskScope = DeepReadonly<z.infer<typeof scopeSchema>>;

function validScope(scope: TaskScope, files?: readonly string[]) {
  const declared = scope.flatMap((group) => group.files);
  const unique = new Set(declared);
  return (
    declared.length === unique.size &&
    declared.every(
      (path) =>
        path.toLowerCase() !== ".ai-runner.json" &&
        !path.split("/").some((part) => part.toLowerCase() === ".git"),
    ) &&
    scope.every(
      (group) => new Set(group.subjects).size === group.subjects.length,
    ) &&
    (!files ||
      (files.length === unique.size &&
        new Set(files).size === unique.size &&
        files.every((path) => unique.has(path))))
  );
}

const policyPath = relativePath.refine((path) =>
  path
    .split("/")
    .every((part) => part.toLowerCase() !== ".git" && !part.endsWith(".")),
);
const policyPaths = z
  .array(policyPath)
  .refine(
    (paths) =>
      new Set(paths.map((path) => path.toLowerCase())).size === paths.length,
  );
const editPolicy = z.strictObject({
  files: policyPaths,
  trees: z.array(
    z.strictObject({
      root: policyPath,
      extension: z.string().regex(/^\.[A-Za-z0-9_-]+$/),
    }),
  ),
  readOnly: policyPaths,
});

const settings = z
  .strictObject({
    scope: scopeSchema.optional(),
    editPolicy: editPolicy.optional(),
    planningMode: z.enum(["single", "detailed"]).optional(),
    setup: z.array(commandSchema).max(8).default([]),
    checks: z.array(commandSchema).max(16).default([]),
    models: roles.partial().default({}),
    environment: environmentSchema.optional(),
    checkInitiation: z.enum(["writer", "runner"]).optional(),
    commitSubject: z
      .enum(["title", "draft", "draft-or-title"])
      .default("title"),
    testDraft: z.boolean().default(false),
    maxTokens: z.int().positive().optional(),
    maxCalls: z.int().min(1).max(48).default(16),
    planRevisions: z.int().min(0).max(3).default(1),
    corrections: z.int().min(0).max(4).default(2),
    parallel: z.int().min(1).max(4).default(2),
    timeoutSeconds: z.int().min(1).max(1800).default(360),
  })
  .refine(
    (value) =>
      !value.environment ||
      value.checks.length === value.environment.suites.length,
  )
  .transform(({ checkInitiation: _checkInitiation, ...project }) => project);
export type Project = DeepReadonly<
  z.infer<typeof settings> & {
    recipePath?: string;
    origins?: Record<TaskRole, string>;
    policy?: string;
  }
>;
export function validateProject(value: unknown): Project | null {
  const result = settings.safeParse(value);
  return result.success &&
    !containsCredential(result.data) &&
    (!result.data.scope || validScope(result.data.scope))
    ? freeze(result.data)
    : null;
}
export const planTextLimit = 4000;
const text = z.string().trim().min(1).max(planTextLimit);
const messages = z.array(text).max(20);
const subjectSchema = z
  .string()
  .min(1)
  .max(140)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
  .refine(
    (v) =>
      v.trim() === v &&
      /[\p{L}\p{N}]/u.test(v) &&
      !/^(?:#|[-*] |\x60|subject:)/i.test(v),
  );
const stepSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  title: subjectSchema,
  dependsOn: z.array(text).max(8),
  files: taskFiles,
  approach: text,
  tests: text,
});
export const examplePlanSchema = z.strictObject({
  summary: text,
  criteria: messages,
  questions: messages,
  steps: z.array(stepSchema).max(8),
});
export const draftSchema = examplePlanSchema.extend({
  steps: z.array(stepSchema.extend({ scope: scopeSchema })).max(8),
});
export const detailSchema = z.strictObject({
  approach: text,
  tests: text,
  guidanceIssue: z.union([
    z.null(),
    text,
    z.strictObject({ kind: z.literal("owner"), question: text }),
    z.strictObject({
      kind: z.literal("assignment"),
      obligation: text,
      evidence: text,
      predecessor: stepSchema.shape.id.nullable(),
      path: policyPath.nullable(),
    }),
  ]),
});
export type TaskDetail = DeepReadonly<z.infer<typeof detailSchema>>;
export type AssignmentConflict = Extract<
  TaskDetail["guidanceIssue"],
  { kind: "assignment" }
>;
export type DetailConflict = Readonly<{
  step: string;
  issue: AssignmentConflict;
  sessionId: string;
  resource: string;
  ref: string;
  head: string;
}>;
export type DetailRepair = Readonly<{
  step: string;
  fields: readonly ("approach" | "tests")[];
}>;
const reviewSchema = z.strictObject({
  summary: text,
  blocking: messages,
  risks: messages,
});
export const planReviewSchema = reviewSchema.extend({
  questions: messages.default([]),
  missingEvidence: messages.default([]),
  advice: messages.default([]),
});
export const evidenceQuestion = z
  .strictObject({
    check: z.int().min(1).max(16),
    fact: z.enum(["result", "exit", "input", "log", "suite"]),
    suite: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,48}$/)
      .nullable(),
  })
  .refine(({ fact, suite }) => (fact === "suite") === (suite !== null));
export type EvidenceQuestion = DeepReadonly<z.infer<typeof evidenceQuestion>>;
export const codeReviewSchema = reviewSchema.extend({
  evidenceQuestions: z.array(evidenceQuestion).max(20).default([]),
  subjectIssue: text.nullable().default(null),
});
export const testDraftSchema = z.strictObject({
  draft: z.string().trim().min(1).max(16000),
});
export const subjectDraftSchema = z.strictObject({
  subject: subjectSchema,
  tree: z.string(),
  parent: z.string(),
});
export type TaskPlan = DeepReadonly<z.infer<typeof draftSchema>>;
export type TaskStep = TaskPlan["steps"][number];
export type TaskReview = DeepReadonly<z.infer<typeof reviewSchema>>;
// Existing version 2 checkpoints may predate the separate plan categories.
export type PlanReview = DeepReadonly<z.input<typeof planReviewSchema>>;

export function passedPlanReview(review: PlanReview | null) {
  return (
    !!review &&
    !review.blocking.length &&
    !review.questions?.length &&
    !review.missingEvidence?.length
  );
}

// Recipe scope supplies context. Only an explicit edit policy restricts the
// proposed paths in addition to the existing Git and per-step checks.
export function forbiddenEdits(
  project: Pick<Project, "editPolicy">,
  plan: {
    readonly steps: readonly Pick<TaskStep, "id" | "files">[];
  },
) {
  const policy = project.editPolicy;
  if (!policy) return [];
  const protectedPaths = new Set(
    policy.readOnly.map((path) => path.toLowerCase()),
  );
  const exact = new Set(policy.files);
  return plan.steps.flatMap((step) =>
    step.files.flatMap((path) => {
      if (protectedPaths.has(path.toLowerCase()))
        return [
          `Step ${step.id} assigns read-only file ${path}. Keep it as context only.`,
        ];
      if (exact.has(path)) return [];
      const allowed =
        !path.split("/").some((part) => part.startsWith(".")) &&
        policy.trees.some(
          (tree) =>
            path.startsWith(tree.root + "/") && path.endsWith(tree.extension),
        );
      return allowed
        ? []
        : [
            `Step ${step.id} cannot edit ${path} under the approved edit policy.`,
          ];
    }),
  );
}

export function validateDraft(value: unknown): TaskPlan | null {
  const parsed = draftSchema.safeParse(value);
  if (!parsed.success || containsCredential(parsed.data)) return null;
  const { criteria, questions, steps } = parsed.data;
  if (!questions.length && (!criteria.length || !steps.length)) return null;
  const seen = new Set<string>();
  const spelling = new Map<string, string>();
  const paths = new Set(steps.flatMap((s) => s.files));
  for (const { id, dependsOn, files, scope } of steps) {
    if (seen.has(id) || dependsOn.some((d) => !seen.has(d))) return null;
    if (!validScope(scope, files)) return null;
    for (const file of files) {
      let prefix = "";
      for (const part of file.split("/")) {
        if (/^git~1$/i.test(part) || part.endsWith(".") || paths.has(prefix))
          return null;
        prefix = prefix ? prefix + "/" + part : part;
        const key = prefix.toLowerCase();
        if (spelling.has(key) && spelling.get(key) !== prefix) return null;
        spelling.set(key, prefix);
      }
    }
    seen.add(id);
  }
  return freeze(parsed.data);
}

type Actor = "operator" | "delegated";
type Phase =
  | "planning"
  | "questions"
  | "detailing"
  | "plan-review"
  | "blocked"
  | "reviewed"
  | "approved"
  | "setup"
  | "implementing"
  | "test-draft"
  | "staging"
  | "subject-draft"
  | "checking"
  | "code-review"
  | "correcting"
  | "committing"
  | "ready"
  | "accepted";
type Start = {
  launcher: Readonly<{ revision: string; digest: string; path: string }>;
  id: string;
  repo: string;
  base: string;
  request: string;
  team: TaskTeam;
  project: Project;
  created: number;
};
export type TaskCall = Readonly<{
  guidance?: GuidanceEvidence;
  role: TaskRole;
  step: string | null;
  requested: TaskChoice;
  sessionId: string | null;
  usage: TaskTurn["usage"];
  started: number;
  durationMs: number;
  error: string | null;
}>;
export const projectTaskVersion = 2;
export type ProjectTask = DeepReadonly<
  Start & {
    version: typeof projectTaskVersion;
    revision: number;
    phase: Phase;
    ref: string;
    approval: Actor | null;
    head: string;
    instructions: readonly string[];
    plan: TaskPlan | null;
    review: PlanReview | null;
    guidanceDigest: string | null;
    planRound: number;
    detailSessions: Record<string, string>;
    detailRepairs: DetailRepair[];
    detailConflicts?: DetailConflict[];
    cursor: number;
    setupDone: number;
    correction: number;
    reviewedChange: {
      attempt: number;
      subject: string;
      reviewSession: string;
      step: string;
      parent: string;
      tree: string;
      diffDigest: string;
      checksDigest: string;
    } | null;
    attempt: number;
    draft: string | null;
    frozen: {
      resource: string;
      files: readonly MeasuredText[];
      binding: string;
      summary: string;
      incomplete?: string | null;
    } | null;
    reviewed: string | null;
    subject: string | null;
    tree: string | null;
    checks: readonly GateResult[];
    feedback: string[];
    planDiscussion?: readonly string[];
    evidenceRequests?: readonly EvidenceQuestion[];
    answeredEvidence?: boolean;
    rebutted?: boolean;
    pending: string | null;
    stop: string | null;
    calls: readonly TaskCall[];
    history: readonly {
      at: number;
      event: string;
      evidence: unknown;
      sessionId?: string | null;
    }[];
  }
>;

export function startTask(start: Start): ProjectTask {
  return freeze({
    ...start,
    version: projectTaskVersion,
    revision: 1,
    phase: "planning" as const,
    ref: "",
    approval: null,
    head: start.base,
    instructions: [],
    guidanceDigest: null,
    plan: null,
    review: null,
    planRound: 0,
    detailSessions: {},
    detailRepairs: [],
    detailConflicts: [],
    cursor: 0,
    setupDone: 0,
    correction: 0,
    reviewedChange: null,
    attempt: 0,
    draft: null,
    frozen: null,
    reviewed: null,
    subject: null,
    tree: null,
    checks: [],
    feedback: [],
    pending: null,
    stop: null,
    calls: [],
    history: [],
  });
}

// Starts are bounded at each batch boundary. An already running model may
// consume more than the remaining allowance before it reports its counters.
export function tokenStop(task: ProjectTask) {
  const cap = task.project.maxTokens;
  if (cap === undefined) return null;
  let measured = 0;
  for (const { usage } of task.calls) {
    if (usage?.inputTokens == null || usage.outputTokens == null)
      return "Cannot enforce the token limit with missing usage.";
    measured += usage.inputTokens + usage.outputTokens;
  }
  return measured >= cap ? "Task token limit reached." : null;
}

export type Decision =
  | { action: "approve"; ref: string; actor: Actor }
  | {
      action: "revise";
      ref: string;
      text: string;
      team: TaskTeam;
      project: Project;
    }
  | { action: "accept"; ref: string; verifiedHead: string };
export type TaskOutcome =
  | Readonly<{ kind: "rejected"; reason: string }>
  | Readonly<{ kind: "changed"; task: ProjectTask }>;
export const rejectTask = (reason: string): TaskOutcome =>
  Object.freeze({ kind: "rejected", reason });
export const changedTask = (task: ProjectTask): TaskOutcome =>
  Object.freeze({ kind: "changed", task: freeze(task) });

export function executionCalls(project: Project, steps: number) {
  if (!project.environment) return 0;
  return steps * (project.commitSubject === "draft" ? 3 : 2);
}

export function approvalBudget(t: ProjectTask) {
  if (
    (t.phase !== "reviewed" && t.phase !== "approved") ||
    !t.plan ||
    !t.project.environment ||
    !t.project.checks.length
  )
    return null;
  const used = t.calls.length;
  const limit = t.project.maxCalls;
  const mandatory = executionCalls(t.project, t.plan.steps.length);
  const spare = Math.max(0, limit - used - mandatory);
  return {
    used,
    limit,
    mandatory,
    spare,
    correctionReviewPairs: Math.min(
      Math.floor(spare / executionCalls(t.project, 1)),
      t.project.corrections * t.plan.steps.length,
    ),
  };
}

export const executionBudgetReason =
  "Reserved call budget required for remaining mandatory roles.";

export function executionCallShortfall(t: ProjectTask) {
  const step = t.plan?.steps[t.cursor];
  const phase = t.phase;
  if (!step || !t.approval || !t.project.environment) return null;
  const requiredSubject = Number(t.project.commitSubject === "draft");
  const later = executionCalls(t.project, t.plan!.steps.length - t.cursor - 1);
  const current =
    phase === "code-review"
      ? 1
      : phase === "subject-draft"
        ? 2
        : 2 + requiredSubject + Number(phase === "test-draft");
  const limit = t.project.maxCalls;
  const used = t.calls.length;
  const minimumRemaining = current + later;
  const shortfall = used + minimumRemaining - limit;
  return shortfall > 0
    ? {
        kind: "execution-call-budget" as const,
        reason: executionBudgetReason,
        step: step.id,
        phase,
        limit,
        used,
        minimumRemaining,
        shortfall,
      }
    : null;
}

export function reservedCallCount(t: ProjectTask) {
  return t.history.reduce((total, row) => {
    if (row.event !== "reserved") return total;
    const roles = (row.evidence as { roles?: unknown })?.roles;
    return total + (Array.isArray(roles) ? roles.length : 0);
  }, 0);
}

export function executionBudgetStop(t: ProjectTask) {
  const row = t.history.at(-1);
  if (
    t.pending ||
    t.stop !== executionBudgetReason ||
    row?.event !== "stopped" ||
    !row.evidence ||
    typeof row.evidence !== "object" ||
    reservedCallCount(t) !== t.calls.length ||
    !(
      t.phase === "implementing" ||
      t.phase === "correcting" ||
      t.phase === "code-review" ||
      (t.phase === "subject-draft" && t.project.commitSubject === "draft")
    )
  )
    return null;
  const budget = executionCallShortfall(t);
  if (!budget) return null;
  const expected = { ...budget, ref: t.ref, head: t.head };
  const observed = row.evidence as Record<string, unknown>;
  return Object.keys(expected).length === Object.keys(observed).length &&
    Object.entries(expected).every(([key, value]) => observed[key] === value)
    ? budget
    : null;
}

export function decideTask(task: ProjectTask, decision: Decision): TaskOutcome {
  if (task.pending)
    return rejectTask(
      "An effect is unresolved. Inspect the task before recovery.",
    );
  if (decision.action === "accept") {
    if (
      task.phase !== "ready" ||
      decision.ref !== task.head ||
      decision.verifiedHead !== task.head
    )
      return rejectTask(
        "Acceptance requires the exact clean verified task HEAD.",
      );
    return changedTask({ ...task, phase: "accepted" });
  }
  if (!decision.ref || task.ref !== decision.ref)
    return rejectTask("Supply the current plan reference.");
  if (decision.action === "approve") {
    if (
      task.phase !== "reviewed" ||
      !task.guidanceDigest ||
      !task.plan ||
      !passedPlanReview(task.review)
    )
      return rejectTask("An independent passing review is required.");
    const forbidden = forbiddenEdits(task.project, task.plan);
    if (forbidden.length) return rejectTask(forbidden.join(" "));
    if (!task.project.environment)
      return rejectTask(
        "Pin an offline image and independent suite for every required check, then revise.",
      );
    if (!task.project.checks.length)
      return rejectTask(
        "Configure checks and revise the plan before approval.",
      );
    const stop = tokenStop(task);
    if (stop) return rejectTask(stop);
    if (
      task.calls.length + executionCalls(task.project, task.plan.steps.length) >
      task.project.maxCalls
    )
      return rejectTask(
        "The remaining call budget cannot cover implementation and review. Revise with a larger budget.",
      );
    return changedTask({
      ...task,
      phase: "approved",
      approval: decision.actor,
    });
  }
  if (
    task.tree !== null ||
    ![
      "questions",
      "reviewed",
      "approved",
      "blocked",
      "plan-review",
      "detailing",
      "planning",
    ].includes(task.phase)
  )
    return rejectTask("Start a new plan for changes after execution begins.");
  if (!validInstruction(decision.text))
    return rejectTask("Supply a nonempty clarification without credentials.");
  // The next draft replaces the question and any accompanying rebuttal.
  const discussion = new Set(task.planDiscussion);
  if (task.plan?.questions.length) {
    discussion.add("Planner — " + task.plan.summary);
    for (const question of task.plan.questions)
      discussion.add("Owner decision: " + question);
  }
  return changedTask({
    ...task,
    phase: "planning",
    revision: task.revision + 1,
    guidanceDigest: null,
    approval: null,
    ref: "",
    review: null,
    planDiscussion: [...discussion],
    planRound: 0,
    detailSessions: {},
    detailRepairs: [],
    detailConflicts: [],
    stop: null,
    instructions: [...task.instructions, decision.text],
    project: decision.project,
    team: decision.team,
  });
}
export function validInstruction(input: string) {
  return !!input.trim() && input.length <= 16000 && !containsCredential(input);
}
