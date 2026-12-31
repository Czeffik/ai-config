import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import type { Project, ProjectTask } from "../../domain/project-task.js";
import type { TaskPorts } from "../../domain/project-flow.js";
import { checkProjectReadiness, runProjectGate } from "../checks/project.js";
import { applyFiles, requireFiles } from "../git/files.js";
import { hash } from "./repository.js";
import { projectFiles } from "./project-projection.js";
import { projectSettings } from "./project-sources.js";
import { taskTarget } from "./project-report.js";
import {
  commitTask,
  createTaskBranch,
  inspectTaskBranch,
  stageProjection,
} from "./project-workspace.js";
import { projectRoles } from "./project-roles.js";

export function executionPolicy() {
  return hash(
    [
      "project-direct-v2",
      "../checks/project.js",
      "../checks/process.js",
      "../codex/chatgpt-exec.js",
      "../codex/project-task.js",
      "../codex/project-task-launcher.js",
      "../codex/project-task-runtime.js",
      "./project-direct.js",
      "./project-git.js",
      "./project-workspace.js",
      "./project-projection.js",
      "./project-roles.js",
      "./project-role-evidence.js",
      "./project-sources.js",
      "./guidance-markdown.js",
      "../../domain/guidance-limits.js",
      "../../domain/guidance-blocks.js",
      "../../domain/project-guidance-resolver.js",
      "../../domain/project-instructions.js",
      "../../domain/project-role-text.js",
      "../../domain/project-commit.js",
      "../../domain/project-guidance-map.js",
      "../../domain/project-scope.js",
      "../git/files.js",
      "../git/objects.js",
      "../../domain/project-task.js",
      "../../domain/project-flow.js",
      "../../domain/project-planning.js",
      "../../domain/project-policy.js",
      "../../domain/project-gates.js",
      "../../domain/project-verification.js",
      "../../domain/project-review.js",
      "../../domain/project-evidence.js",
      "../../domain/contract-values.js",
      "../codex/policy.js",
    ]
      .map((item, i) =>
        i
          ? readFileSync(
              new URL(
                item,
                new URL(
                  "../../../dist/infrastructure/config/",
                  import.meta.url,
                ),
              ),
              "utf8",
            )
          : item,
      )
      .join("\0"),
  );
}

export function resolveProject(
  repo: string,
  path: string,
  settings: Project,
  pin?: ProjectTask["launcher"],
) {
  const { team, origins, launcher } = projectSettings(settings.models, pin);
  const project = {
    ...settings,
    origins,
    recipePath: relative(repo, path),
    policy: executionPolicy(),
  };
  return { project, team, launcher };
}

export function taskPorts(
  directory: string,
  save: TaskPorts["save"],
): TaskPorts {
  return {
    now: Date.now,
    digest: hash,
    save,
    ...projectRoles(directory),
    branch: (t) => createTaskBranch(taskTarget(t, directory)),
    inspect: (t) => inspectTaskBranch(taskTarget(t, directory)),
    edit(t, step, files) {
      // A settled writer has already persisted the exact measured edits.
      const resource = t.frozen!.resource;
      if (!/^[a-f0-9]{64}$/.test(resource))
        throw Error("Invalid writer reservation.");
      const result = stageProjection(
        taskTarget(t, directory),
        t.tree!,
        step.files,
        files,
      );
      rmSync(join(directory, "view-" + resource + "-0"), { recursive: true });
      return result;
    },
    checkReadiness: checkProjectReadiness,
    async check(t, gate, resource) {
      const source = join(directory, "source-" + resource);
      const files = projectFiles(t.repo, gate.tree);
      mkdirSync(source, { mode: 0o700 });
      applyFiles(source, new Map(), files);
      requireFiles(source, files, false);
      // A failure to confirm cleanup keeps both the source and reservation.
      const cancel = new AbortController();
      const stop = () => cancel.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      let result;
      try {
        result = await runProjectGate(
          { ...gate, source, name: "ai-runner-" + resource },
          cancel.signal,
        );
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      requireFiles(source, files, false);
      rmSync(source, { recursive: true });
      return result;
    },
    commit: (t, subject) =>
      commitTask(taskTarget(t, directory), t.tree!, subject),
  };
}
