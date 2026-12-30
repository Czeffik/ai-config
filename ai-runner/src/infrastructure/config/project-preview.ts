import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { localGuidanceLimits } from "../../domain/local-context-facts.js";
import { GuidanceError } from "../../domain/project-guidance-map.js";
import { previewTask } from "../../domain/project-guidance.js";
import type { Project } from "../../domain/project-task.js";
import { CliError } from "../../interfaces/cli/cli.js";
import {
  boundedBlob,
  readBlobs,
  roleInventory,
  treeOf,
  type ObjectReader,
} from "../git/objects.js";
import { text } from "../git/repository.js";
import { localContextFile, localContextJson } from "./local-context-input.js";
import { localContextMarkdown } from "./local-context-markdown.js";
import { projectGit, readProjectHead } from "./project-git.js";
import { hash } from "./repository.js";

function snapshot(repo: string) {
  const revision = readProjectHead(repo);
  const git: ObjectReader = {
    operate: (args, options) => projectGit(repo, args, [0], options?.input),
  };
  const { files } = roleInventory(git, treeOf(git, revision));
  const cache = new Map<string, ReturnType<typeof localContextMarkdown>>();
  function read(path: string) {
    const entry = files.get(path);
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
  function readDistribution(paths: readonly string[]) {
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
    const documents = new Map<
      string,
      ReturnType<typeof localContextMarkdown>
    >();
    for (const [path, file] of readBlobs(git, entries)) {
      const document = localContextMarkdown(path, text(file.bytes));
      documents.set(path, document);
      cache.set(path, document);
    }
    return documents;
  }
  return { revision, paths: [...files.keys()], read, readDistribution };
}

function decodeExample(path: string) {
  try {
    return localContextJson(localContextFile(path, 65536).content);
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
  overrides: Project["models"],
) {
  const input = decodeExample(path);
  const root = realpathSync(
    fileURLToPath(new URL("../../../../", import.meta.url)),
  );
  try {
    const distribution = snapshot(root);
    const project = root === repo ? distribution : snapshot(repo);
    const data = previewTask({
      input,
      distribution: {
        revision: distribution.revision,
        read: distribution.readDistribution,
      },
      project,
      overrides,
      digest: hash,
    });
    return { data, exit: data.kind === "preview" ? 0 : 1 };
  } catch {
    throw new CliError(
      "preflight",
      "Cannot read pinned guidance. Use regular Git sources in the launcher and project roots.",
    );
  }
}
