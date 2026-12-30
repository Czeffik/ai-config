import { join } from "node:path";
import {
  changed,
  parents,
  requireGit,
  safeInventory,
  scan,
  stat,
  type File,
} from "../git/files.js";
import { readBlobs, treeEntries, type ObjectReader } from "../git/objects.js";
import { text } from "../git/repository.js";
import { projectGit } from "./project-git.js";

export function projectFiles(repo: string, tree: string) {
  const git: ObjectReader = {
    operate: (args, options) => projectGit(repo, args, [0], options?.input),
  };
  return readBlobs(git, treeEntries(git, tree));
}

function editable(file: File) {
  const bytes = file.bytes;
  requireGit(
    bytes.length <= 2 * 1024 * 1024 && !bytes.includes(0),
    "Expected bounded project text.",
  );
  const content = text(bytes);
  requireGit(
    Buffer.from(content).equals(bytes),
    "Unsupported text conversion.",
  );
  return content;
}

/** Only after verified worker exit. The reply never supplies this inventory. */
export function collectProjection(
  root: string,
  original: ReadonlyMap<string, File>,
  scope: readonly string[],
) {
  safeInventory([...original.keys(), ...scope]);
  const permitted = new Set([...original.keys(), ...scope]);
  const ancestors = parents(permitted);
  const { files, directories } = scan(root, false, {
    bytes: 64 * 1024 * 1024,
    entries: permitted.size + ancestors.size,
  });
  const expected = parents(files.keys());
  for (const path of directories) {
    requireGit(
      expected.has(path) && (stat(join(root, path))!.mode & 0o7777) === 0o700,
      "Unexpected or altered projection directory.",
    );
  }
  const paths = changed(original, files);
  requireGit(paths.length > 0, "Writer produced no changes.");
  return paths.map((path) => {
    const before = original.get(path);
    const file = files.get(path);
    requireGit(
      scope.includes(path) &&
        path.toLowerCase() !== ".ai-runner.json" &&
        file &&
        file.mode === (before?.mode ?? "100644"),
      "Unapproved path, deletion or mode change.",
    );
    if (before)
      requireGit(
        editable(before) !== "",
        "Editing empty files is unsupported.",
      );
    return { path, content: editable(file) };
  });
}
