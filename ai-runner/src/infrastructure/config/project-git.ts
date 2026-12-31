import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TaskCandidate, TaskTarget } from "../../domain/project-task.js";
import {
  directory,
  inside,
  readRegular,
  requireFiles,
  requireGit,
  requireUnlinkedScope,
  safeInventory,
  stat,
} from "../git/files.js";
import {
  readBlobs,
  readWorktreeLinks,
  treeEntries,
  type ObjectReader,
} from "../git/objects.js";
import { oid, records, text } from "../git/repository.js";
import { systemGit } from "./system-git.js";

const maxGitBytes = 4 * 1024 * 1024;

function gitEnvironment(): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin",
    HOME: "/nonexistent",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_ALLOW_PROTOCOL: "",
  };
}

export function projectGit(
  cwd: string,
  argv: readonly string[],
  statuses: readonly number[] = [0],
  input?: Buffer,
) {
  const result = spawnSync(
    systemGit(),
    [
      "--no-pager",
      "--literal-pathspecs",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.untrackedCache=false",
      "-c",
      "core.ignoreStat=false",
      "-c",
      "core.fileMode=true",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.attributesFile=/dev/null",
      "-c",
      "core.excludesFile=/dev/null",
      "-c",
      "submodule.recurse=false",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "gc.auto=0",
      "-c",
      "maintenance.auto=false",
      ...argv,
    ],
    {
      cwd,
      env: gitEnvironment(),
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
      ...(input ? { input } : {}),
      maxBuffer: input ? 64 * 1024 * 1024 : maxGitBytes,
      timeout: 15_000,
      killSignal: "SIGKILL",
    },
  );
  requireGit(
    !result.error && result.status !== null && statuses.includes(result.status),
    "Project Git operation failed or exceeded its limits.",
  );
  return { bytes: result.stdout, status: result.status };
}

function objectReader(repo: string): ObjectReader {
  return {
    operate: (args, options) => projectGit(repo, args, [0], options?.input),
  };
}

export function projectFiles(repo: string, tree: string) {
  const git = objectReader(repo);
  return readBlobs(git, treeEntries(git, tree).files);
}

function value(cwd: string, ...args: string[]) {
  return text(projectGit(cwd, args).bytes).replace(/\n$/u, "");
}

function head(cwd: string) {
  return oid(value(cwd, "rev-parse", "--verify", "HEAD^{commit}"));
}

function repositoryRoot(cwd: string) {
  const selected = realpathSync(cwd);
  directory(selected);
  requireGit(
    realpathSync(value(selected, "rev-parse", "--show-toplevel")) === selected,
    "Supply the top level of a local Git worktree.",
  );
  return selected;
}

function gitDirectory(cwd: string, option: "--git-dir" | "--git-common-dir") {
  const path = value(cwd, "rev-parse", "--path-format=absolute", option);
  directory(path);
  return path;
}

export function projectRepositoryPaths(cwd: string) {
  const paths = value(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-dir",
    "--git-common-dir",
  ).split("\n");
  const [repo, git, common] = paths;
  requireGit(
    paths.length === 3 && repo === cwd && !!git && !!common,
    "Cannot determine the canonical project and Git metadata paths.",
  );
  directory(repo!);
  directory(git!);
  directory(common!);
  return { repo: repo!, git: git!, common: common! };
}

function verifyTarget(target: TaskTarget) {
  requireGit(
    /^ai-runner\/task-[0-9a-f]{12}$/u.test(target.branch),
    "Project task requires a runner-owned branch name.",
  );
  oid(target.head);
  oid(target.base);
  directory(target.repo);
  directory(dirname(target.cwd));
  requireGit(
    inside(target.cwd, dirname(target.cwd)) &&
      !inside(target.cwd, target.repo) &&
      !inside(target.repo, target.cwd) &&
      target.repo !== target.cwd,
    "Project task requires a separate private worktree.",
  );
}

function refuseGitFilters(cwd: string) {
  const config = projectGit(
    cwd,
    ["config", "--get-regexp", "^filter\\."],
    [0, 1],
  );
  requireGit(
    config.status === 1,
    "Project Git filters require manual handling.",
  );
}

export function readProjectHead(repo: string) {
  return head(repositoryRoot(repo));
}

export function addProjectWorktree(target: TaskTarget) {
  verifyTarget(target);
  const original = repositoryRoot(target.repo);
  const common = gitDirectory(original, "--git-common-dir");
  requireGit(
    !inside(target.cwd, common) &&
      !inside(common, target.cwd) &&
      common !== target.cwd &&
      !stat(target.cwd) &&
      target.head === target.base &&
      head(original) === target.base,
    "Project branch creation requires a fresh worktree at the pinned source HEAD.",
  );
  const parentGit = projectGit(
    dirname(target.cwd),
    ["rev-parse", "--is-inside-work-tree"],
    [0, 128],
  );
  requireGit(
    parentGit.status === 128,
    "The project worktree must be outside any existing Git checkout.",
  );
  refuseGitFilters(original);
  treeEntries(objectReader(original), target.base);
  projectGit(original, [
    "worktree",
    "add",
    "--no-guess-remote",
    "-b",
    target.branch,
    target.cwd,
    target.base,
  ]);
  requireGit(
    readProjectCandidate(target).diff === "",
    "The newly created project worktree differs from the pinned source.",
  );
}

function verifyLinkedWorktree(target: TaskTarget) {
  verifyTarget(target);
  const cwd = repositoryRoot(target.cwd);
  const common = gitDirectory(repositoryRoot(target.repo), "--git-common-dir");
  const metadata = gitDirectory(cwd, "--git-dir");
  const marker = join(cwd, ".git");
  requireGit(
    cwd === target.cwd &&
      gitDirectory(cwd, "--git-common-dir") === common &&
      dirname(metadata) === join(common, "worktrees") &&
      text(readRegular(join(metadata, "gitdir")).bytes) === `${marker}\n` &&
      text(readRegular(marker).bytes).startsWith("gitdir: ") &&
      value(cwd, "symbolic-ref", "--quiet", "HEAD") ===
        `refs/heads/${target.branch}` &&
      head(cwd) === target.head,
    "Project worktree identity, branch or HEAD changed.",
  );
  for (const operation of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "BISECT_LOG",
  ]) {
    requireGit(
      !stat(join(metadata, operation)),
      "A Git operation is in progress in the project worktree.",
    );
  }
  refuseGitFilters(cwd);
}

const diffOptions = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-renames",
] as const;

export function readProjectDiff(cwd: string, from: string, to: string) {
  // Measured changes are text. Show their actual lines even when attributes
  // classify a file as binary or suppress its diff.
  return text(
    projectGit(cwd, [
      "diff",
      ...diffOptions,
      "--text",
      "--full-index",
      from,
      to,
      "--",
    ]).bytes,
  );
}

export function readProjectCandidate(target: TaskTarget): TaskCandidate {
  return readProjectSnapshot(target).candidate;
}

export function readProjectSnapshot(
  target: TaskTarget,
  scope?: readonly string[],
) {
  verifyLinkedWorktree(target);
  const { cwd } = target;
  const index = records(
    projectGit(cwd, ["ls-files", "-v", "--stage", "-z"]).bytes,
  );
  requireGit(
    index.every((entry) => /^H [0-7]{6} [0-9a-f]{40} 0\t/u.test(entry)),
    "Project index has unmerged or hidden entries.",
  );
  const tree = oid(value(cwd, "write-tree"));
  const git = objectReader(cwd);
  const { files, links } = treeEntries(git, tree);
  const { files: parentFiles, links: parentLinks } = treeEntries(
    git,
    target.head,
  );
  requireGit(
    links.size === parentLinks.size &&
      [...links].every(([path, link]) => {
        const parent = parentLinks.get(path);
        return parent?.mode === link.mode && parent.id === link.id;
      }),
    "Staged symlink or gitlink entries changed from the expected parent.",
  );
  if (scope) {
    requireUnlinkedScope(scope, [...links.keys()]);
    safeInventory([...files.keys(), ...scope]);
  }
  // Verify every gitlink is empty before invoking status. Git can skip these
  // entries now that their index and filesystem identities were checked.
  const contents = readBlobs(git, files);
  requireFiles(cwd, contents, true, readWorktreeLinks(git, links));
  const status = records(
    projectGit(cwd, [
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--ignored=traditional",
      "--ignore-submodules=all",
    ]).bytes,
  );
  requireGit(
    status.every((entry) => entry[1] === " " && entry[0] !== "!"),
    "Project worktree has unstaged, untracked or ignored changes.",
  );
  const diff = readProjectDiff(cwd, target.head, tree);
  const candidate = {
    tree,
    diff,
    paths: diff.length
      ? records(
          projectGit(cwd, [
            "diff",
            ...diffOptions,
            "--name-only",
            "-z",
            target.head,
            tree,
            "--",
          ]).bytes,
        )
      : [],
  };
  return { candidate, contents, parentFiles };
}

export function writeProjectCommit(
  target: TaskTarget,
  tree: string,
  subject: string,
) {
  const candidate = readProjectCandidate(target);
  requireGit(
    candidate.tree === tree &&
      candidate.diff.length !== 0 &&
      subject.trim().length > 0 &&
      !/[\p{Cc}\p{Cf}]/u.test(subject),
    "Project commit requires a matching nonempty candidate and a one-line subject.",
  );
  const { cwd } = target;
  const identity = [
    ["name", "AI Runner"],
    ["email", "ai-runner@localhost"],
  ].flatMap(([field, fallback]) =>
    projectGit(cwd, ["config", "--get", `user.${field}`], [0, 1]).status === 1
      ? ["-c", `user.${field}=${fallback}`]
      : [],
  );
  // Commit the verified tree explicitly and advance only the expected branch tip.
  const next = oid(
    value(
      cwd,
      ...identity,
      "commit-tree",
      tree,
      "-p",
      target.head,
      "-m",
      subject,
    ),
  );
  // Creating the object may take time. Recheck the index, branch and object
  // immediately before the compare-and-swap, as well as after it.
  requireGit(
    readProjectCandidate(target).tree === tree &&
      value(cwd, "rev-list", "--parents", "-1", next) ===
        `${next} ${target.head}` &&
      value(cwd, "rev-parse", `${next}^{tree}`) === tree,
    "The candidate or parent changed before advancing the task branch.",
  );
  projectGit(cwd, [
    "update-ref",
    `refs/heads/${target.branch}`,
    next,
    target.head,
  ]);
  const observed = readProjectCandidate({ ...target, head: next });
  requireGit(
    observed.tree === tree &&
      observed.diff === "" &&
      value(cwd, "rev-list", "--parents", "-1", next) ===
        `${next} ${target.head}` &&
      value(cwd, "rev-parse", `${next}^{tree}`) === tree,
    "Project commit could not be verified as the clean direct child.",
  );
  return next;
}
