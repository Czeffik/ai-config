import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { localGuidanceLimits } from "../../domain/local-context-facts.js";
import { GuidanceError } from "../../domain/project-guidance-map.js";
import { requestedSettings } from "../../domain/project-guidance.js";
import type {
  Project,
  ProjectTask,
  TaskRole,
} from "../../domain/project-task.js";
import { CliError } from "../../interfaces/cli/cli.js";
import {
  boundedBlob,
  readBlobs,
  roleInventory,
  treeOf,
  type ObjectReader,
} from "../git/objects.js";
import { safeInventory } from "../git/files.js";
import { text } from "../git/repository.js";
import { localContextMarkdown } from "./local-context-markdown.js";
import { projectGit, readProjectHead } from "./project-git.js";
import { hash } from "./repository.js";

function snapshot(repo: string, revision: string) {
  const git: ObjectReader = {
    operate: (args, options) => projectGit(repo, args, [0], options?.input),
  };
  const { files, omitted } = roleInventory(git, treeOf(git, revision));
  const cache = new Map<string, ReturnType<typeof localContextMarkdown>>();
  function read(path: string) {
    const entry = files.get(path);
    if (!entry && omitted.includes(path))
      throw new GuidanceError("unreadable-source", path);
    if (!entry) return undefined;
    if (cache.has(path)) return cache.get(path);
    try {
      const content = text(
        boundedBlob(git, entry, localGuidanceLimits.fileBytes),
      );
      const document = localContextMarkdown(path, content);
      cache.set(path, document);
      return document;
    } catch (error) {
      const oversized =
        error instanceof Error &&
        error.message === "Role guidance exceeds its byte limit";
      throw new GuidanceError(
        oversized ? "file-limit" : "unreadable-source",
        path,
      );
    }
  }
  // Only the distribution paths requested by the phase map are known up
  // front. Bound their sizes before a single verified Git batch read.
  function readDistribution(requested: readonly string[]) {
    const paths = requested.filter((path) => !cache.has(path));
    if (!paths.length) return cache;
    const entries = new Map(
      paths.map((path) => {
        const entry = files.get(path);
        if (!entry)
          throw new GuidanceError("missing-source", "distribution:" + path);
        return [path, entry] as const;
      }),
    );
    const ids = [...entries.values()].map((entry) => entry.id);
    const sizes = git.operate(["cat-file", "--batch-check=%(objectsize)"], {
      input: Buffer.from(ids.join("\n") + "\n"),
    });
    const rows = text(sizes.bytes).trimEnd().split("\n");
    for (const [index, path] of paths.entries()) {
      const size = Number(rows[index]);
      if (!Number.isSafeInteger(size) || size < 0)
        throw new GuidanceError("unreadable-source", path);
      if (size > localGuidanceLimits.fileBytes)
        throw new GuidanceError("file-limit", path);
    }
    for (const [path, file] of readBlobs(git, entries)) {
      const document = localContextMarkdown(path, text(file.bytes));
      cache.set(path, document);
    }
    return cache;
  }
  const paths = [...files.keys(), ...omitted];
  const validated = new Set<string>();
  function validatePaths(proposed: readonly string[]) {
    const key = JSON.stringify(proposed);
    if (validated.has(key)) return;
    const link = proposed.find((file) => omitted.includes(file));
    if (link) throw new GuidanceError("unreadable-source", link);
    try {
      safeInventory([...paths, ...proposed]);
    } catch {
      throw new GuidanceError(
        "invalid-scope",
        "file or directory collision in proposed paths",
      );
    }
    validated.add(key);
  }
  return {
    revision,
    paths,
    validatePaths,
    read,
    readDistribution,
  };
}

const root = realpathSync(
  fileURLToPath(new URL("../../../../", import.meta.url)),
);
export function launcherSources(revision = readProjectHead(root)) {
  const sources = snapshot(root, revision);
  return { revision, read: sources.readDistribution };
}
export function guidanceSources(
  repo: string,
  base = readProjectHead(repo),
  launcher?: string,
) {
  const project = snapshot(repo, base);
  const distribution =
    root === repo && (!launcher || launcher === base)
      ? { revision: base, read: project.readDistribution }
      : launcherSources(launcher);
  return { project, distribution, digest: hash };
}

export function projectSettings(
  overrides: Project["models"],
  pin?: ProjectTask["launcher"],
) {
  try {
    const distribution = launcherSources(pin?.revision);
    const path = "config/models.json";
    const { source, choices } = requestedSettings(
      { distribution, overrides, digest: hash },
      {},
      distribution.read([path]).get(path),
    );
    if (pin && (pin.path !== source.path || pin.digest !== source.digest))
      throw Error();
    function choice(role: TaskRole) {
      const { model, effort } = choices.get(role)!;
      return { model, effort };
    }
    return {
      launcher: source,
      team: {
        planner: choice("planner"),
        planReviewer: choice("planReviewer"),
        implementer: choice("implementer"),
        corrector: choice("corrector"),
        codeReviewer: choice("codeReviewer"),
      },
    };
  } catch {
    throw new CliError(
      "preflight",
      "Cannot resolve pinned launcher settings from config/models.json.",
    );
  }
}
