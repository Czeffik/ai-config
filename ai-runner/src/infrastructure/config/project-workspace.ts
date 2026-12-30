import {
  spawnSync,
  type SpawnSyncOptionsWithBufferEncoding,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type {
  TaskCandidate,
  TaskCheck,
  TaskEdit,
  TaskTarget,
} from "../../domain/project-task.js";
import {
  parents,
  readRegular,
  requireGit,
  requireFiles,
  safeInventory,
  safePath,
  stat,
} from "../git/files.js";
import { projectFiles } from "./project-projection.js";
import { records, text } from "../git/repository.js";
import {
  addProjectWorktree,
  projectGit,
  readProjectCandidate,
  readProjectHead,
  writeProjectCommit,
} from "./project-git.js";

export {
  addProjectWorktree as createTaskBranch,
  readProjectCandidate as inspectTaskBranch,
  readProjectHead as projectHead,
  writeProjectCommit as commitTask,
};

const maxFileBytes = 2 * 1024 * 1024;
const maxCheckOutput = 64 * 1024;
const maxCheckCapture = 1024 * 1024;

type Snapshot = Readonly<{ content: string; mode: number }>;
type Change = Readonly<{ before: Snapshot | undefined; after: string }>;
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
    const bytes = readRegular(absolute).bytes;
    let content: string;
    try {
      content = text(bytes);
    } catch {
      return { refused: "Project edits require UTF-8 text." };
    }
    if (!isText(content))
      return { refused: "Project edits require UTF-8 text." };
    return { content, mode: entry.mode & 0o777 };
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

function preparedEdits(
  cwd: string,
  files: readonly string[],
  edits: readonly TaskEdit[],
): ReadonlyMap<string, Change> | Refusal {
  if (
    !files.every(
      (path) => safePath(path) && !/\p{Cf}/u.test(path) && isText(path),
    ) ||
    !edits.every(
      ({ path, before, after }) =>
        files.includes(path) && isText(before) && isText(after),
    )
  )
    return {
      refused:
        "An edit targets an unsafe or unapproved path or contains unsupported text.",
    };

  try {
    safeInventory(edits.map(({ path }) => path));
  } catch {
    return {
      refused:
        "The edit paths collide by case or overlap as files and directories.",
    };
  }

  const changes = new Map<string, Change>();
  for (const edit of edits) {
    const previous = changes.get(edit.path);
    const before = previous ? previous.before : editPath(cwd, edit.path);
    if (before && "refused" in before) return before;
    if (!previous && projectIgnored(cwd, edit.path))
      return { refused: "An edit targets a Git-ignored path." };

    const content = previous?.after ?? before?.content;
    if (content === undefined && edit.before === "") {
      changes.set(edit.path, { before, after: edit.after });
      continue;
    }

    const at = content?.indexOf(edit.before) ?? -1;
    if (
      content === undefined ||
      edit.before === "" ||
      at < 0 ||
      content.indexOf(edit.before, at + 1) >= 0
    )
      return {
        refused:
          "The edit needs one exact match, or an empty match on a new path.",
      };

    const after =
      content.slice(0, at) +
      edit.after +
      content.slice(at + edit.before.length);
    if (!isText(after))
      return { refused: "An edited file exceeds the text limit." };
    changes.set(edit.path, { before, after });
  }
  return new Map(
    [...changes].filter(
      ([, change]) => change.before?.content !== change.after,
    ),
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
      const entry = stat(join(cwd, rule));
      if (!change && !entry?.isFile()) continue;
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

function installEdit(cwd: string, path: string, change: Change) {
  const present = editPath(cwd, path);
  requireGit(
    present === undefined
      ? change.before === undefined
      : !("refused" in present) &&
          present.content === change.before?.content &&
          present.mode === change.before.mode,
    "The project file changed before its edit was written.",
  );
  const destination = join(cwd, path);
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true, mode: 0o755 });
  const temporary = join(parent, `.ai-runner-edit-${randomUUID()}`);
  const mode = change.before?.mode ?? 0o644;
  writeFileSync(temporary, change.after, { flag: "wx", mode });
  try {
    chmodSync(temporary, mode);
    if (change.before) {
      renameSync(temporary, destination);
    } else {
      linkSync(temporary, destination);
    }
  } finally {
    if (stat(temporary)) unlinkSync(temporary);
  }
}

export function applyTaskEdits(
  target: TaskTarget,
  expectedTree: string,
  files: readonly string[],
  edits: readonly TaskEdit[],
): TaskCandidate | Refusal {
  const { cwd } = target;
  if (readProjectCandidate(target).tree !== expectedTree)
    return {
      refused: "The current staged tree differs from the edit snapshot.",
    };
  const changes = preparedEdits(cwd, files, edits);
  if ("refused" in changes) return changes;
  if (changes.size === 0)
    return { refused: "The edit batch does not change any files." };
  if (becomesIgnored(cwd, changes))
    return { refused: "A proposed ignore rule would ignore an edited path." };

  return stageChanges(target, expectedTree, changes);
}

export function stageProjection(
  target: TaskTarget,
  expectedTree: string,
  scope: readonly string[],
  files: readonly { path: string; content: string }[],
): TaskCandidate {
  const { cwd } = target;
  requireGit(
    readProjectCandidate(target).tree === expectedTree,
    "Stale projection.",
  );
  requireFiles(cwd, projectFiles(cwd, expectedTree), true);
  safeInventory(scope);
  const changes = new Map<string, Change>();
  for (const { path, content } of files) {
    requireGit(
      scope.includes(path) &&
        path.toLowerCase() !== ".ai-runner.json" &&
        !changes.has(path) &&
        isText(content) &&
        !projectIgnored(cwd, path),
      "Invalid measured path or text.",
    );
    const before = editPath(cwd, path);
    requireGit(
      !before ||
        (!("refused" in before) &&
          before.content !== "" &&
          before.content !== content),
      "Unsupported projected change.",
    );
    changes.set(path, { before, after: content });
  }
  requireGit(
    changes.size && !becomesIgnored(cwd, changes),
    "Empty or ignored change.",
  );
  const candidate = stageChanges(target, expectedTree, changes);
  const staged = projectFiles(cwd, candidate.tree);
  requireFiles(cwd, staged, true);
  for (const [path, change] of changes) {
    requireGit(
      staged.get(path)?.mode ===
        ((change.before?.mode ?? 0o644) & 0o100 ? "100755" : "100644"),
      "Staged file mode differs from the measured change.",
    );
  }
  return candidate;
}

function stageChanges(
  target: TaskTarget,
  expectedTree: string,
  changes: ReadonlyMap<string, Change>,
) {
  const { cwd } = target;
  // After the first write, any uncertainty propagates to the durable reservation.
  for (const [path, change] of changes) installEdit(cwd, path, change);
  projectGit(cwd, ["add", "--", ...changes.keys()]);
  const stagedPaths = records(
    projectGit(cwd, [
      "diff",
      "--cached",
      "--name-only",
      "--no-renames",
      "-z",
      expectedTree,
      "--",
    ]).bytes,
  );
  requireGit(
    stagedPaths.length === changes.size &&
      stagedPaths.every((path) => changes.has(path)),
    "Git staged changes outside the exact edit batch or omitted an edited path.",
  );
  for (const [path, change] of changes) {
    const staged = projectGit(cwd, ["cat-file", "blob", `:${path}`]).bytes;
    requireGit(
      staged.equals(Buffer.from(change.after)),
      "Git changed the exact edited content while staging.",
    );
  }
  return readProjectCandidate(target);
}

function stopResidualCheckGroup(pid: number | undefined) {
  if (!pid) return false;
  try {
    process.kill(-pid, "SIGKILL");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw new Error("The project check process group could not be verified.");
  }
}

export function runTaskCheck(
  target: TaskTarget,
  tree: string,
  argv: readonly string[],
  timeoutSeconds: number,
): TaskCheck {
  const [command, ...args] = argv;
  requireGit(
    command &&
      argv.every((arg) => !arg.includes("\0")) &&
      Number.isFinite(timeoutSeconds) &&
      timeoutSeconds * 1_000 >= 1 &&
      timeoutSeconds * 1_000 <= 2_147_483_647,
    "The project check needs a valid command and positive timeout.",
  );
  requireGit(
    readProjectCandidate(target).tree === tree,
    "The project check tree changed before execution.",
  );

  const started = performance.now();
  // Node also uses detached for synchronous subprocesses on Unix. Retain the
  // group ID so an interrupted check cannot leave ordinary descendants running.
  const options: SpawnSyncOptionsWithBufferEncoding & { detached: true } = {
    cwd: target.cwd,
    env: {
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: homedir(),
      TMPDIR: tmpdir(),
      LANG: "C.UTF-8",
      NPM_CONFIG_USERCONFIG: "/dev/null",
      NPM_CONFIG_GLOBALCONFIG: "/var/empty/ai-runner-npmrc",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    timeout: Math.ceil(timeoutSeconds * 1_000),
    killSignal: "SIGKILL",
    maxBuffer: maxCheckCapture,
  };
  const result = spawnSync(command, args, options);
  const durationMs = Math.round(performance.now() - started);
  const residual = stopResidualCheckGroup(result.pid);
  requireGit(
    !result.error && result.status !== null && !residual,
    result.error && (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT"
      ? "The project check timed out and its effects require inspection."
      : "The project check could not be observed to stop within its process and output limits.",
  );
  requireGit(
    readProjectCandidate(target).tree === tree,
    "The project check changed the verified candidate.",
  );
  const captured = Buffer.concat([result.stdout, result.stderr]);
  const marker = Buffer.from("\n[project check output truncated]\n");
  const kept = (maxCheckOutput - marker.length) / 2;
  const bounded =
    captured.length <= maxCheckOutput
      ? captured
      : Buffer.concat([
          captured.subarray(0, kept),
          marker,
          captured.subarray(-kept),
        ]);
  const output = bounded
    .toString()
    .replace(/\uFFFD/gu, "?")
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
      character === "\n" || character === "\t" ? character : "",
    )
    .trim();
  return {
    argv,
    passed: result.status === 0,
    output: output || `Project check exited with status ${result.status}.`,
    durationMs,
  };
}
