import { previewTask } from "../../domain/project-guidance.js";
import type { Project } from "../../domain/project-task.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { readExactTextFile, parseUniqueKeyJson } from "./guidance-input.js";
import { guidanceSources } from "./project-sources.js";

function decodeExample(path: string) {
  try {
    return parseUniqueKeyJson(readExactTextFile(path, 65536));
  } catch {
    throw new CliError(
      "preflight",
      "Supply a regular task preview JSON file up to 64 KiB.",
    );
  }
}

export function projectPreview(
  repo: string,
  path: string,
  project: Pick<Project, "models" | "planningMode" | "scope" | "editPolicy">,
) {
  const input = decodeExample(path);
  try {
    const data = previewTask({
      input,
      ...guidanceSources(repo),
      overrides: project.models,
      planningMode: project.planningMode,
      editPolicy: project.editPolicy,
      knownScope: project.scope,
    });
    return { data, exit: data.kind === "preview" ? 0 : 1 };
  } catch {
    throw new CliError(
      "preflight",
      "Cannot read pinned guidance. Use regular Git sources in the launcher and project roots.",
    );
  }
}
