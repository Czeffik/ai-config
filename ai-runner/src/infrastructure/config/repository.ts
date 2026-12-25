import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Worktree } from "../../domain/coordination/identity.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { requireFiles } from "../git/files.js";
import { exactIndex, filesAt, inspectCommit } from "../git/objects.js";
import { GitSession } from "../git/repository.js";

export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const objectId = /^[a-f0-9]{40}$/;
export function isInside(path: string, root: string) {
  const rest = relative(root, path);
  return (
    rest === "" ||
    (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
  );
}

export function repositoryPath(path: string) {
  try {
    const canonical = realpathSync(path);
    if (!lstatSync(join(canonical, ".git")).isDirectory()) throw new Error();
    return canonical;
  } catch {
    throw new CliError(
      "git-state",
      "Supply the primary checkout root of a local Git repository.",
    );
  }
}

function observe<T>(repository: string, inspect: (git: GitSession) => T) {
  let root: string | undefined;
  try {
    if (repositoryPath(repository) !== repository) throw new Error();
    root = mkdtempSync(join(realpathSync(tmpdir()), "ai-runner-observe-"));
    const privateRoot = join(root, "private");
    const worktreeRoot = join(root, "worktrees");
    mkdirSync(privateRoot, { mode: 0o700 });
    mkdirSync(worktreeRoot, { mode: 0o700 });
    const git = new GitSession({
      executable: realpathSync("/usr/bin/git"),
      repository,
      gitCommonDirectory: join(repository, ".git"),
      privateRoot,
      worktreeRoot,
      authority: {
        custody: () => ({ path: null, ref: null }),
        use: () => "unknown",
        record: async () => "conflict",
        resumeCleanup: async () => "conflict",
        intent: () => null,
        integration: () => null,
        cleanupSuccessor: () => null,
        removalCompletion: () => null,
      },
    });
    return inspect(git);
  } catch {
    throw new CliError(
      "git-state",
      "The recorded Git checkout or refs could not be verified. Inspect the primary checkout and use a supported local repository.",
    );
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

export function observeRepository(repository: string, branch?: string) {
  return observe(repository, (git) => {
    const head = git
      .operate(["rev-parse", "--verify", "HEAD^{commit}"])
      .bytes.toString("ascii")
      .trim();
    if (!objectId.test(head)) throw new Error();
    return {
      repository,
      head,
      mainTip: git.ref("refs/heads/main"),
      taskHead: branch ? git.ref(`refs/heads/${branch}`) : null,
    };
  });
}

export function observeLinkedCommit(worktree: Worktree) {
  if (
    isInside(worktree.path, worktree.repository) ||
    isInside(worktree.repository, worktree.path)
  )
    throw new CliError(
      "git-state",
      "The recorded integration checkout must be outside the primary Git checkout.",
    );
  return observe(worktree.repository, (git) => {
    const link = git.linked(worktree.path, worktree.ref);
    const { parents, tree } = inspectCommit(git, link.head);
    exactIndex(git, link, tree);
    requireFiles(worktree.path, filesAt(git, tree), true);
    return { commit: link.head, tree, parents, clean: true };
  });
}

export function normalizedHome(path: string) {
  if (!isAbsolute(path) || path !== resolve(path) || path === sep)
    throw new CliError(
      "usage",
      "Use an absolute normalized path to a separate local store.",
      2,
    );
  return path;
}
