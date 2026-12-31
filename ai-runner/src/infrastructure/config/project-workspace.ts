import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  MeasuredText,
  TaskCandidate,
  TaskTarget,
} from "../../domain/project-task.js";
import {
  directory,
  parents,
  readRegular,
  requireGit,
  stat,
  type File,
  type Mode,
} from "../git/files.js";
import { records, text } from "../git/repository.js";
import {
  addProjectWorktree,
  projectGit,
  readProjectCandidate,
  readProjectHead,
  readProjectSnapshot,
  writeProjectCommit,
} from "./project-git.js";

export {
  addProjectWorktree as createTaskBranch,
  readProjectCandidate as inspectTaskBranch,
  readProjectHead as projectHead,
  writeProjectCommit as commitTask,
};

const maxFileBytes = 2 * 1024 * 1024;

type Snapshot = Readonly<{
  content: string;
  mode: number;
  dev: number;
  ino: number;
}>;
type Change = Readonly<{
  before: Snapshot | undefined;
  after: string | null;
  mode: Mode;
}>;
type Refusal = Readonly<{ refused: string }>;

function isText(content: string) {
  return (
    !content.includes("\0") &&
    Buffer.byteLength(content) <= maxFileBytes &&
    Buffer.from(content).toString() === content
  );
}

function editPath(cwd: string, path: string): Snapshot | undefined | Refusal {
  let parent = cwd;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    const collision =
      stat(parent) &&
      readdirSync(parent).find(
        (name) =>
          name.normalize("NFC").toLowerCase() === part.toLowerCase() &&
          name.normalize("NFC") !== part,
      );
    if (collision)
      return { refused: "An edit collides with an existing path by case." };
    const absolute = join(parent, part);
    const entry = stat(absolute);
    if (
      entry &&
      !entry.isSymbolicLink() &&
      realpathSync(absolute).normalize("NFC") !== absolute.normalize("NFC")
    )
      return { refused: "An edit resolves to an aliased filesystem path." };
    if (index < parts.length - 1) {
      if (entry && (!entry.isDirectory() || stat(join(absolute, ".git"))))
        return {
          refused: "An edit ancestor is not a plain project directory.",
        };
      parent = absolute;
      continue;
    }
    if (!entry) return undefined;
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > maxFileBytes)
      return {
        refused: "An edit requires a bounded regular file with one link.",
      };
    const bytes = readRegular(absolute, true, entry.size).bytes;
    let content: string;
    try {
      content = text(bytes);
    } catch {
      return { refused: "Project edits require UTF-8 text." };
    }
    if (!isText(content))
      return { refused: "Project edits require UTF-8 text." };
    return {
      content,
      mode: entry.mode & 0o7777,
      dev: entry.dev,
      ino: entry.ino,
    };
  }
  throw new Error("Missing project edit path.");
}

function projectIgnored(
  cwd: string,
  path: string,
  gitOptions: readonly string[] = [],
) {
  return (
    projectGit(
      cwd,
      [
        "--no-literal-pathspecs",
        ...gitOptions,
        "check-ignore",
        "--no-index",
        "--quiet",
        "--",
        `./${path}`,
      ],
      [0, 1],
    ).status === 0
  );
}

function becomesIgnored(cwd: string, changes: ReadonlyMap<string, Change>) {
  const paths = [...changes.keys()];
  if (!paths.some((path) => basename(path) === ".gitignore")) return false;

  // Git can evaluate the proposed ignore rules in an otherwise empty worktree.
  const source = mkdtempDisposableSync(
    join(realpathSync(tmpdir()), "ai-runner-ignore-"),
  );
  try {
    const gitDir = text(
      projectGit(cwd, ["rev-parse", "--absolute-git-dir"]).bytes,
    ).replace(/\n$/u, "");
    for (const parent of [".", ...parents(paths)]) {
      const rule = join(parent, ".gitignore");
      const change = changes.get(rule);
      if (change?.after === null) continue;
      if (!change && !stat(join(cwd, rule))?.isFile()) continue;
      const bytes = change
        ? Buffer.from(change.after)
        : readRegular(join(cwd, rule)).bytes;
      mkdirSync(join(source.path, parent), { recursive: true, mode: 0o700 });
      writeFileSync(join(source.path, rule), bytes, { flag: "wx" });
    }
    return paths.some((path) =>
      projectIgnored(source.path, path, [
        `--git-dir=${gitDir}`,
        `--work-tree=${source.path}`,
      ]),
    );
  } finally {
    source.remove();
  }
}

function permissions(mode: Mode) {
  return mode === "100755" ? 0o755 : 0o644;
}

function matchesBaseline(
  before: Snapshot | undefined | Refusal,
  file: File | undefined,
): before is Snapshot | undefined {
  return before === undefined
    ? file === undefined
    : !("refused" in before) &&
        !!file &&
        before.mode === permissions(file.mode) &&
        file.bytes.equals(Buffer.from(before.content));
}

function applyEdit(cwd: string, path: string, change: Change) {
  const { before, after } = change;
  const present = editPath(cwd, path);
  requireGit(
    before === undefined
      ? present === undefined
      : present &&
          !("refused" in present) &&
          present.content === before.content &&
          present.mode === before.mode &&
          present.dev === before.dev &&
          present.ino === before.ino,
    "The project file changed before its measured edit.",
  );
  const destination = join(cwd, path);
  if (after === null) {
    unlinkSync(destination);
    return;
  }
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true, mode: 0o755 });
  const temporary = join(parent, `.ai-runner-edit-${randomUUID()}`);
  const mode = permissions(change.mode);
  writeFileSync(temporary, after, { flag: "wx", mode });
  try {
    chmodSync(temporary, mode);
    if (before) {
      renameSync(temporary, destination);
    } else {
      linkSync(temporary, destination);
    }
  } finally {
    if (stat(temporary)) unlinkSync(temporary);
  }
}

function pruneDeletedParents(cwd: string, deleted: readonly string[]) {
  // A retained file, link, gitlink or unrelated entry keeps its parent alive.
  for (const path of [...parents(deleted)].sort(
    (a, b) => b.length - a.length,
  )) {
    const absolute = join(cwd, path);
    directory(absolute);
    if (readdirSync(absolute).length === 0) rmdirSync(absolute);
  }
}

export function stageProjection(
  target: TaskTarget,
  expectedTree: string,
  scope: readonly string[],
  files: readonly MeasuredText[],
): TaskCandidate {
  const { cwd } = target;
  const { candidate, contents, parentFiles } = readProjectSnapshot(
    target,
    scope,
  );
  requireGit(candidate.tree === expectedTree, "Stale projection.");
  const approved = new Set(scope);
  const changes = new Map<string, Change>();
  for (const { path, content } of files) {
    requireGit(
      approved.has(path) &&
        path.toLowerCase() !== ".ai-runner.json" &&
        !changes.has(path) &&
        (content === null ||
          (typeof content === "string" && isText(content))) &&
        !projectIgnored(cwd, path),
      "Invalid measured path or text.",
    );
    const before = editPath(cwd, path);
    const original = contents.get(path);
    requireGit(
      matchesBaseline(before, original) &&
        (content === null ? before !== undefined : before?.content !== content),
      "Unsupported projected change.",
    );
    changes.set(path, {
      before,
      after: content,
      mode: original?.mode ?? parentFiles.get(path)?.mode ?? "100644",
    });
  }
  requireGit(
    changes.size && !becomesIgnored(cwd, changes),
    "Empty or ignored change.",
  );
  return stageChanges(target, expectedTree, changes);
}

function stageChanges(
  target: TaskTarget,
  expectedTree: string,
  changes: ReadonlyMap<string, Change>,
) {
  const { cwd } = target;
  // After the first write, any uncertainty propagates to the durable reservation.
  const deleted: string[] = [];
  for (const [path, change] of changes) {
    applyEdit(cwd, path, change);
    if (change.after === null) deleted.push(path);
  }
  if (deleted.length) pruneDeletedParents(cwd, deleted);
  projectGit(cwd, ["add", "--", ...changes.keys()]);
  const { candidate, contents: staged } = readProjectSnapshot(target);
  const stagedPaths = records(
    projectGit(cwd, [
      "diff",
      "--name-only",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "-z",
      expectedTree,
      candidate.tree,
      "--",
    ]).bytes,
  );
  requireGit(
    stagedPaths.length === changes.size &&
      stagedPaths.every((path) => changes.has(path)),
    "Git staged changes outside the exact edit batch or omitted an edited path.",
  );
  for (const [path, change] of changes) {
    const file = staged.get(path);
    if (change.after === null) {
      requireGit(!file, "Git retained a deleted path while staging.");
      continue;
    }
    requireGit(
      file && file.bytes.equals(Buffer.from(change.after)),
      "Git changed the exact edited content while staging.",
    );
    requireGit(
      file.mode === change.mode,
      "Staged file mode differs from the measured change.",
    );
  }
  return candidate;
}
