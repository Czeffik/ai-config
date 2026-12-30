import { z } from "zod";
import { join } from "node:path";
import { mkdtempDisposableSync } from "node:fs";
import type { Assignment, TaskPorts } from "../../domain/project-flow.js";
import { containsCredential } from "../../domain/contract-values.js";
import {
  draftSchema,
  detailSchema,
  editSchema,
  reviewSchema,
  type ProjectTask,
  type TaskTurn,
} from "../../domain/project-task.js";
import { taskTurn } from "../codex/project-task.js";
import { applyFiles } from "../git/files.js";
import {
  readBlobs,
  roleInventory,
  treeOf,
  type ObjectReader,
} from "../git/objects.js";
import { text } from "../git/repository.js";
import {
  assignmentScope,
  guidanceRequests,
  type GuidanceRequest,
} from "../../domain/project-scope.js";
import {
  taskInstructions,
  type TaskInstructions,
} from "../../domain/project-instructions.js";
import { guidanceSources } from "./project-sources.js";
import {
  phases,
  type GuidancePhase,
} from "../../domain/project-guidance-map.js";
import { projectGit } from "./project-git.js";

const schemas = {
  planning: draftSchema,
  detailing: detailSchema,
  "plan-review": reviewSchema,
  "code-review": reviewSchema,
  implementing: editSchema,
  correcting: editSchema,
  committing: null,
};
function objectReader(repo: string): ObjectReader {
  return {
    operate: (args, options) => projectGit(repo, args, [0], options?.input),
  };
}
// No role needs shell access. Supply bounded sources alongside pinned guidance.
function scopedSources(
  scope: readonly string[],
  files: ReturnType<typeof readBlobs>,
) {
  let remaining = 128 * 1024;
  const selected = new Map<string, string>();
  for (const path of new Set(scope)) {
    const bytes = files.get(path)?.bytes;
    if (!bytes || bytes.length > remaining || bytes.includes(0)) continue;
    let source;
    try {
      source = text(bytes);
    } catch {
      continue;
    }
    if (containsCredential(source)) continue;
    selected.set(path, source);
    remaining -= bytes.length;
  }
  return Object.fromEntries(selected);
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
  const phase = t.phase as GuidancePhase;
  const schema = schemas[phase];
  if (!schema || phases[phase][0] !== a.role)
    throw Error("Unexpected role phase.");
  const final =
    a.role === "codeReviewer" && t.cursor + 1 === t.plan!.steps.length;
  const groups = assignmentScope(t, phase, a.step);
  const scope = groups.flatMap((group) => group.files);
  if (
    view.omitted.some((path) =>
      scope.some((file) => file === path || file.startsWith(path + "/")),
    )
  )
    throw Error(
      "Symlink, submodule or descendant requested as an editable file.",
    );
  const prepared = prepare(t, { phase, scope: groups });
  const cumulative =
    final && t.cursor > 0
      ? text(
          projectGit(join(directory, "worktree"), [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            t.base,
            t.tree!,
            "--",
          ]).bytes,
        )
      : undefined;
  const context = {
    role: a.role,
    omittedLinks: view.omitted,
    currentFiles: scopedSources(
      scope.length
        ? scope
        : [...files.keys()].filter((path) => !/\.md$/i.test(path)),
      files,
    ),
    inventory: t.phase === "planning" ? [...files.keys()] : undefined,
    request: t.request,
    knownScope: t.project.scope,
    ownerInput: t.instructions,
    base: t.base,
    plan: t.plan,
    assignment: a.step,
    setup: t.project.setup,
    checks: t.project.checks,
    feedback: t.feedback,
    results: t.checks.map((check) => ({
      ...check,
      output: check.output.slice(-6000),
    })),
    candidateDiff: a.diff,
    cumulativeDiff: cumulative,
  };
  const prompt = [
    prepared.template,
    prepared.content,
    JSON.stringify(context),
  ].join("\n\n");
  if (Buffer.byteLength(prompt) > 512 * 1024 || containsCredential(context))
    throw Error("Unsafe or excessive task context.");
  return {
    guidance: prepared.evidence,
    prompt,
    schema: z.toJSONSchema(schema, { target: "draft-7" }),
  };
}

async function projectRole(
  t: ProjectTask,
  a: Assignment,
  directory: string,
  prepare: Prepare,
): Promise<TaskTurn> {
  const git = objectReader(t.repo);
  using snapshot = mkdtempDisposableSync(join(directory, "view-"));
  const cwd = snapshot.path;
  let request;
  try {
    const view = roleInventory(git, t.tree ?? treeOf(git, t.base));
    const files = readBlobs(git, view.files);
    request = prepareSubmission(t, a, directory, view, files, prepare);
    applyFiles(cwd, new Map(), files);
  } catch (error) {
    const reason =
      error instanceof Error &&
      /^(Role guidance|Linked project guidance|Unsafe or excessive task context|Symlink, submodule)/.test(
        error.message,
      )
        ? error.message
        : "Could not prepare the bounded Git snapshot and role guidance.";
    return { sessionId: null, answer: undefined, usage: null, error: reason };
  }
  const turn = await taskTurn(
    cwd,
    t.team[a.role],
    request.prompt,
    request.schema,
    t.project.timeoutSeconds,
  );
  return { ...turn, guidance: request.guidance };
}

// One foreground invocation owns exactly one task. Only immutable source
// objects and deliveries are reused. Candidate observations are always fresh.
export function projectRoles(
  directory: string,
): Pick<TaskPorts, "ask" | "guidance" | "commitGuidance"> {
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
    ask: (t, a) => projectRole(t, a, directory, prepare),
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
