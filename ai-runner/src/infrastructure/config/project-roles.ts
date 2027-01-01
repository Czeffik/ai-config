import {
  writerResponseSchema,
  correctionResponseSchema,
} from "../../domain/project-policy.js";
import { collectProjection } from "./project-projection.js";
import { z } from "zod";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import {
  isPlanning,
  type Assignment,
  type TaskPorts,
} from "../../domain/project-flow.js";
import { plannedCommits } from "../../domain/project-commit.js";
import { containsCredential } from "../../domain/contract-values.js";
import {
  draftSchema,
  detailSchema,
  testDraftSchema,
  subjectDraftSchema,
  planReviewSchema,
  executionCalls,
  passedPlanReview,
  codeReviewSchema,
  type ProjectTask,
  type TaskTurn,
} from "../../domain/project-task.js";
import { taskTurn } from "../codex/project-task.js";
import {
  applyFiles,
  requireFiles,
  requireUnlinkedScope,
  safeInventory,
  parents,
} from "../git/files.js";
import {
  readBlobs,
  roleInventory,
  treeOf,
  type ObjectReader,
} from "../git/objects.js";
import { text } from "../git/repository.js";
import {
  assignmentGuidance,
  guidanceRequests,
  type GuidanceRequest,
} from "../../domain/project-scope.js";
import {
  taskInstructions,
  type TaskInstructions,
} from "../../domain/project-instructions.js";
import { guidanceReader } from "../../domain/guidance-blocks.js";
import { guidanceSources } from "./project-sources.js";
import {
  phases,
  type GuidancePhase,
} from "../../domain/project-guidance-map.js";
import { projectGit, readProjectDiff } from "./project-git.js";
import {
  codeRoleEvidence,
  planReviewEvidence,
  verifiedSteps,
} from "./project-role-evidence.js";

const maxPromptBytes = 512 * 1024;

const schemas = {
  planning: draftSchema,
  detailing: detailSchema,
  "plan-review": planReviewSchema,
  "code-review": codeReviewSchema,
  "test-draft": testDraftSchema,
  "subject-draft": subjectDraftSchema,
  implementing: writerResponseSchema,
  correcting: correctionResponseSchema,
  committing: null,
};

export function projectRoleResponseSchema(phase: ProjectTask["phase"]) {
  const schema = schemas[phase as keyof typeof schemas];
  return schema && z.toJSONSchema(schema, { target: "draft-7" });
}

function objectReader(repo: string): ObjectReader {
  return {
    operate: (args, options) => projectGit(repo, args, [0], options?.input),
  };
}
// No role needs shell access. Supply bounded sources alongside pinned guidance.
function scopedSources(
  scope: readonly string[],
  files: ReturnType<typeof readBlobs>,
  dependencies: readonly string[] = [],
) {
  let remaining = 128 * 1024;
  const assigned = new Set(scope);
  const selected = new Map<string, string>();
  const extra = new Map<string, string>();
  for (const path of new Set([...scope, ...dependencies])) {
    const bytes = files.get(path)?.bytes;
    if (!bytes || bytes.length > remaining || bytes.includes(0)) continue;
    let source;
    try {
      source = text(bytes);
    } catch {
      continue;
    }
    if (containsCredential(source)) continue;
    if (assigned.has(path)) selected.set(path, source);
    else extra.set(path, source);
    remaining -= bytes.length;
  }
  return {
    currentFiles: Object.fromEntries(selected),
    dependencyFiles: extra.size ? Object.fromEntries(extra) : undefined,
  };
}

function unscopedFiles(
  files: ReturnType<typeof readBlobs>,
  omitted: readonly string[],
  guidance: TaskInstructions["evidence"],
) {
  const paths = [...files.keys()];
  const guides = new Set(
    [...paths, ...omitted].filter((path) =>
      /(?:^|\/)AGENTS(?:\.override)?\.md$/iu.test(path),
    ),
  );
  for (const { source } of [...guidance.selected, ...guidance.skipped]) {
    if (source.startsWith("project:"))
      guides.add(source.slice("project:".length).split("#")[0]!);
  }
  const unavailable = new Set(omitted);
  try {
    // Inactive and nested guides may still import a document. Exclude the
    // entire linked file so its other sections cannot enter as evidence.
    for (const guide of guides) {
      const bytes = files.get(guide)?.bytes;
      if (unavailable.has(guide) || bytes?.includes(0))
        throw Error("Cannot classify unresolved project guidance.");
      if (!bytes) continue;
      const file = text(bytes);
      const reader = guidanceReader(guide, file);
      for (const { source } of reader.imports(file, 0, () => false))
        guides.add(source.split("#")[0]!);
    }
  } catch {
    // Unknown links leave ordinary Markdown unclassified. Preserve the
    // existing code-only evidence in that case.
    return paths.filter((path) => !/\.md$/iu.test(path));
  }
  for (const { source } of guidance.selected)
    guides.add(
      source.replace(/^(?:project|distribution):/u, "").split("#")[0]!,
    );
  return paths.filter((path) => !guides.has(path));
}

type Prepare = (t: ProjectTask, request: GuidanceRequest) => TaskInstructions;

function prepareSubmission(
  t: ProjectTask,
  a: Assignment,
  directory: string,
  view: ReturnType<typeof roleInventory>,
  files: ReturnType<typeof readBlobs>,
  prepare: Prepare,
) {
  const final = a.role === "finalReviewer";
  const draft =
    a.role === "subjectDrafter" || a.role === "testDrafter"
      ? a.role
      : undefined;
  const phase =
    draft === "testDrafter"
      ? "implementing"
      : draft === "subjectDrafter"
        ? "committing"
        : (t.phase as GuidancePhase);
  const schema = projectRoleResponseSchema(t.phase);
  const role = final
    ? "codeReviewer"
    : a.role === "detailPlanner"
      ? "planner"
      : a.role;
  if (!schema || (draft ?? phases[phase][0]) !== role)
    throw Error("Unexpected role phase.");
  const guidance = assignmentGuidance(t, phase, a.step);
  const scope = guidance.scope.flatMap((group) => group.files);
  requireUnlinkedScope(scope, view.omitted);
  const prepared = prepare(t, {
    ...guidance,
    ...(draft ? { draft } : {}),
  });
  const cumulative =
    final && t.cursor > 0
      ? readProjectDiff(join(directory, "worktree"), t.base, t.tree!)
      : undefined;
  // Give assigned sources first claim on the shared byte budget. Recipe
  // dependencies supply evidence without adding guidance or editable paths.
  const execution = !draft && !isPlanning(t);
  const recipe = t.project.scope?.flatMap((group) => group.files) ?? [];
  const { currentFiles, dependencyFiles } = scopedSources(
    phase === "detailing" || phase === "plan-review"
      ? [...scope, ...recipe]
      : scope.length
        ? scope
        : unscopedFiles(files, view.omitted, prepared.evidence),
    files,
    execution
      ? [...t.plan!.steps.slice(0, t.cursor).flatMap((s) => s.files), ...recipe]
      : [],
  );
  const required = [
    ...new Set(
      t.project.environment?.suites.flatMap((s) => s.requiredFiles ?? []),
    ),
  ];
  const context = {
    role: a.role,
    omittedLinks: view.omitted,
    currentFiles,
    inventory: t.phase === "planning" ? [...files.keys()] : undefined,
    ...(t.phase === "planning"
      ? {
          remainingCalls: t.project.maxCalls - t.calls.length - 1,
          executionCallsPerStep: executionCalls(t.project, 1),
          ...(guidance.completePlan
            ? { planningMode: "single", detailCallsPerStep: 0 }
            : { detailedSteps: Object.keys(t.detailSessions) }),
        }
      : {}),
    tree: t.tree,
    parent: t.head,
    testDraft: a.role === "implementer" ? t.draft : undefined,
    requiredObservations: t.project.environment?.suites,
    editPolicy: t.project.editPolicy,
    requiredInputs:
      isPlanning(t) && required.length
        ? {
            existing: required.filter((path) => files.has(path)),
            missing: required.filter((path) => !files.has(path)),
          }
        : undefined,
    request: t.request,
    knownScope: t.project.scope,
    ownerInput: t.instructions,
    planDiscussion: isPlanning(t) ? t.planDiscussion : undefined,
    base: t.base,
    plan: t.plan,
    ...(a.role === "planReviewer" ? planReviewEvidence(t) : {}),
    ...(execution && t.approval
      ? {
          planApproval: {
            ref: t.ref,
            actor: t.approval,
            reviewPassed: passedPlanReview(t.review),
            reviewSession: t.calls
              .filter((call) => call.role === "planReviewer")
              .at(-1)?.sessionId,
          },
          verifiedSteps: verifiedSteps(t),
        }
      : {}),
    assignment: a.step,
    repairFields:
      a.role === "detailPlanner"
        ? t.detailRepairs.find((repair) => repair.step === a.step!.id)?.fields
        : undefined,
    setup: t.project.setup,
    checks: t.project.checks,
    candidateDiff: a.diff,
    commitSubjectMode:
      phase === "planning" || phase === "plan-review"
        ? t.project.commitSubject
        : undefined,
    plannedCommits: phase === "plan-review" ? plannedCommits(t) : undefined,
    commitSubject:
      t.phase === "code-review" ? (t.subject ?? a.step!.title) : undefined,
    cumulativeDiff: cumulative,
  };
  const introduction = [prepared.template, prepared.content, ""].join("\n\n");
  const evidence =
    role === "codeReviewer" || role === "corrector"
      ? codeRoleEvidence(
          t,
          maxPromptBytes -
            Buffer.byteLength(introduction + JSON.stringify(context)) -
            1,
        )
      : { feedback: draft ? [] : t.feedback, results: [] };
  const input = { ...context, ...evidence, dependencyFiles };
  let prompt = introduction + JSON.stringify(input);
  // Extra sources must never displace the complete diff or check evidence.
  if (dependencyFiles && Buffer.byteLength(prompt) > maxPromptBytes) {
    input.dependencyFiles = undefined;
    prompt = introduction + JSON.stringify(input);
  }
  const tooLarge = Buffer.byteLength(prompt) > maxPromptBytes;
  if (
    tooLarge &&
    isPlanning(t) &&
    (t.feedback.length || t.planDiscussion?.length)
  )
    throw Error(
      "Role guidance and required plan feedback exceed the 512 KiB prompt limit.",
    );
  if (tooLarge || containsCredential(input))
    throw Error("Unsafe or excessive task context.");
  return {
    guidance: prepared.evidence,
    prompt,
    schema,
  };
}

async function projectRole(
  t: ProjectTask,
  a: Assignment,
  directory: string,
  prepare: Prepare,
  resource: string,
): Promise<TaskTurn> {
  const git = objectReader(t.repo);
  const cwd = join(directory, "view-" + resource);
  mkdirSync(cwd, { mode: 0o700 });
  let request;
  let files;
  const scope =
    a.role === "implementer" || a.role === "corrector"
      ? a.step!.files
      : undefined;
  try {
    const view = roleInventory(git, t.tree ?? treeOf(git, t.base));
    files = readBlobs(git, view.files);
    request = prepareSubmission(t, a, directory, view, files, prepare);
    if (scope) {
      safeInventory([...files.keys(), ...scope]);
      applyFiles(cwd, new Map(), files);
      for (const path of parents(scope))
        mkdirSync(join(cwd, path), { recursive: true, mode: 0o700 });
    }
  } catch (error) {
    rmSync(cwd, { recursive: true });
    const reason =
      error instanceof Error &&
      /^(Role guidance|Linked project guidance|Unsafe or excessive task context|Symlink, submodule|Commit guidance)/.test(
        error.message,
      )
        ? error.message
        : "Could not prepare the bounded Git snapshot and role guidance.";
    return { sessionId: null, answer: undefined, usage: null, error: reason };
  }
  const observed = await taskTurn(
    cwd,
    t.team[a.role],
    request.prompt,
    request.schema,
    t.project.timeoutSeconds,
    scope,
  );
  const turn = { ...observed, guidance: request.guidance };
  if (!scope) {
    requireFiles(cwd, new Map(), false);
    rmSync(cwd, { recursive: true });
    return turn;
  }
  if (turn.error) {
    try {
      if (collectProjection(cwd, files, scope).length)
        throw Error("Partial changes.");
      rmSync(cwd, { recursive: true });
      return turn;
    } catch {
      return {
        ...turn,
        partial:
          "Writer failed with possible partial changes. Inspect the reserved copy.",
      };
    }
  }
  try {
    const changes = collectProjection(cwd, files, scope);
    if (!changes.length) rmSync(cwd, { recursive: true });
    return { ...turn, files: changes };
  } catch {
    return {
      ...turn,
      partial: "Unsupported writer effects. Inspect the reserved copy.",
    };
  }
}

// One foreground invocation owns exactly one task. Only immutable source
// objects and deliveries are reused. Candidate observations are always fresh.
export function projectRoles(
  directory: string,
): Pick<TaskPorts, "ask" | "guidance" | "baseFiles" | "commitGuidance"> {
  let sources: ReturnType<typeof guidanceSources> | undefined;
  const deliveries = new Map<string, TaskInstructions>();
  const prepare: Prepare = (t, request) => {
    sources ??= guidanceSources(t.repo, t.base, t.launcher.revision);
    const key = JSON.stringify(request);
    const known = deliveries.get(key);
    if (known) return known;
    const result = taskInstructions({ ...sources, ...request });
    if (result.kind === "rejected")
      throw Error(
        "Role guidance " +
          result.reason +
          " at " +
          (result.source ?? request.phase),
      );
    deliveries.set(key, result);
    return result;
  };
  return {
    commitGuidance: (t) =>
      prepare(t, { phase: "committing", scope: t.plan!.steps[t.cursor]!.scope })
        .evidence,
    ask: (t, a, resource) => projectRole(t, a, directory, prepare, resource),
    baseFiles(t) {
      try {
        sources ??= guidanceSources(t.repo, t.base, t.launcher.revision);
        return sources.project.hasBaseFile;
      } catch {
        return null;
      }
    },
    guidance(t) {
      try {
        const manifest = guidanceRequests(t).map(
          (request) => prepare(t, request).evidence,
        );
        return {
          kind: "verified",
          digest: "sha256:" + sources!.digest(JSON.stringify(manifest)),
        };
      } catch (error) {
        return {
          kind: "rejected",
          reason:
            error instanceof Error && error.message.startsWith("Role guidance")
              ? error.message
              : "Cannot read pinned role guidance from the launcher or project revision.",
        };
      }
    },
  };
}
