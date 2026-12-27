import { spawnSync } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type LocalGitOptions } from "./types.js";
import {
  directory,
  inside,
  readRegular,
  requireGit,
  safePath,
  stat,
} from "./files.js";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export function text(buffer: Buffer) {
  return decoder.decode(buffer);
}

export function records(buffer: Buffer) {
  if (buffer.length === 0) return [];
  const output = text(buffer);
  requireGit(output.endsWith("\0"), "Unterminated Git inventory");
  return output.slice(0, -1).split("\0");
}

export function gitRef(ref: string) {
  requireGit(
    /^refs\/heads\/[A-Za-z0-9._/-]+$/u.test(ref) &&
      ref.toLowerCase() !== "refs/heads/main" &&
      !ref.includes("..") &&
      ref
        .split("/")
        .every(
          (piece) =>
            piece &&
            !piece.startsWith(".") &&
            !piece.endsWith(".") &&
            !piece.endsWith(".lock"),
        ),
    "Invalid or protected task or worker ref",
  );
}

export function oid(value: string) {
  requireGit(/^[0-9a-f]{40}$/u.test(value), "Unsupported Git object identity");
  return value;
}

type Context = Readonly<{ gitDir: string; workTree: string }>;
export type Link = Context &
  Readonly<{ head: string; ref: string; locked: boolean }>;

function readMetadata(path: string) {
  return text(readRegular(path).bytes);
}

function absentOrEmpty(path: string) {
  requireGit(
    !stat(path) || readRegular(path).bytes.length === 0,
    "Unsafe Git metadata",
  );
}

function safeMetadata(path: string) {
  const item = stat(path);
  requireGit(
    !item || (item.isFile() && item.nlink === 1) || item.isDirectory(),
    "Unsupported Git metadata",
  );
}

function gitPointer(path: string, label: string) {
  const value = readMetadata(path);
  requireGit(
    value.endsWith("\n") &&
      !value.slice(0, -1).includes("\n") &&
      value.startsWith(label),
    "Invalid linked worktree metadata",
  );
  return resolve(dirname(path), value.slice(label.length, -1));
}

function metadataChildren(path: string, recursive: boolean) {
  if (!stat(path)) return;
  directory(path);
  for (const name of readdirSync(path)) {
    const child = join(path, name);
    safeMetadata(child);
    if (recursive && stat(child)?.isDirectory()) metadataChildren(child, true);
  }
}

function allowedConfig(key: string, value: string) {
  if (key === "core.repositoryformatversion") return value === "0";
  if (key === "core.bare") return value === "false";
  if (key === "core.autocrlf") return value === "false";
  if (
    /^core\.(filemode|logallrefupdates|ignorecase|precomposeunicode|protecthfs|protectntfs)$/u.test(
      key,
    )
  )
    return ["true", "false"].includes(value);
  return (
    /^user\.(name|email)$/u.test(key) ||
    /^remote\..+\.(url|pushurl|fetch)$/u.test(key) ||
    /^branch\..+\.(remote|merge)$/u.test(key)
  );
}

export class GitSession {
  readonly #options: LocalGitOptions;
  readonly #env: NodeJS.ProcessEnv;
  readonly #common: Context;
  constructor(options: LocalGitOptions) {
    this.#options = options;
    this.#env = {
      PATH: "/usr/bin:/bin",
      HOME: options.privateRoot,
      TMPDIR: options.privateRoot,
      XDG_CONFIG_HOME: options.privateRoot,
      LC_ALL: "C",
      GIT_COMMON_DIR: options.gitCommonDirectory,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ATTR_NOSYSTEM: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_ALLOW_PROTOCOL: "",
      GIT_CONFIG_COUNT: "0",
    };
    this.#common = {
      gitDir: options.gitCommonDirectory,
      workTree: options.repository,
    };
    this.#preflight();
  }

  #spawn(args: readonly string[], input?: Buffer, index?: string) {
    const { executable, privateRoot } = this.#options;
    const result = spawnSync(
      executable,
      [
        "--no-pager",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.autocrlf=false",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        "-c",
        "core.fsync=all",
        "-c",
        "core.fsyncMethod=fsync",
        ...args,
      ],
      {
        cwd: privateRoot,
        env: index ? { ...this.#env, GIT_INDEX_FILE: index } : this.#env,
        input,
        maxBuffer: 64 * 1024 * 1024,
        timeout: 60_000,
      },
    );
    requireGit(
      !result.error && result.status !== null,
      "Git execution interrupted",
    );
    return {
      status: result.status,
      bytes: result.stdout,
      diagnostics: result.stderr,
    };
  }

  operate(
    args: readonly string[],
    options: Readonly<{
      context?: Context;
      input?: Buffer;
      index?: string;
      statuses?: readonly number[];
    }> = {},
  ) {
    const context = options.context ?? this.#common;
    const result = this.#spawn(
      [
        `--git-dir=${context.gitDir}`,
        `--work-tree=${context.workTree}`,
        ...args,
      ],
      options.input,
      options.index,
    );
    requireGit(
      (options.statuses ?? [0]).includes(result.status),
      `Git ${args[0]} failed`,
    );
    return result;
  }

  #config(path: string) {
    if (!stat(path)) return;
    readRegular(path);
    const result = this.#spawn([
      "config",
      "--file",
      path,
      "--no-includes",
      "--null",
      "--list",
    ]);
    requireGit(result.status === 0, "Git configuration cannot be parsed");
    for (const row of records(result.bytes)) {
      const field = row.indexOf("\n");
      const key = row.slice(0, field === -1 ? row.length : field);
      const value = field === -1 ? "" : row.slice(field + 1);
      requireGit(
        allowedConfig(key.toLowerCase(), value),
        "Unsafe or unsupported repository configuration; manual Git required",
      );
    }
  }

  #preflight() {
    const {
      executable,
      repository,
      gitCommonDirectory: common,
      privateRoot,
      worktreeRoot,
    } = this.#options;
    requireGit(
      isAbsolute(executable) &&
        realpathSync(executable) === executable &&
        stat(executable)?.isFile(),
      "A trusted absolute Git executable is required",
    );
    directory(repository);
    directory(common);
    requireGit(
      !stat(join(common, "commondir")),
      "Git requires a terminal common directory before repository observation",
    );
    const privateDirectory = directory(privateRoot);
    directory(worktreeRoot);
    requireGit(
      (privateDirectory.mode & 0o077) === 0 &&
        new Set([repository, common, privateRoot, worktreeRoot]).size === 4 &&
        !inside(privateRoot, repository) &&
        !inside(repository, privateRoot) &&
        !inside(privateRoot, common) &&
        !inside(common, privateRoot) &&
        !inside(worktreeRoot, common) &&
        !inside(common, worktreeRoot) &&
        !inside(worktreeRoot, repository) &&
        !inside(repository, worktreeRoot) &&
        !inside(worktreeRoot, privateRoot) &&
        !inside(privateRoot, worktreeRoot),
      "Git roots overlap or the private root is not private",
    );
    const dotGit = join(repository, ".git");
    if (stat(dotGit)?.isDirectory()) {
      requireGit(
        directory(dotGit) && dotGit === common,
        "Git common directory changed",
      );
    } else {
      this.#linkedDirectory(repository);
    }
    this.#config(join(common, "config"));
    requireGit(
      !stat(join(common, "config.worktree")),
      "Unsupported Git worktree configuration",
    );
    for (const name of [
      "objects",
      "refs",
      "logs",
      "worktrees",
      "info",
      "hooks",
    ])
      metadataChildren(
        join(common, name),
        ["refs", "logs", "worktrees"].includes(name),
      );
    for (const name of ["objects/info", "objects/pack"])
      metadataChildren(join(common, name), false);
    for (const name of ["HEAD", "packed-refs", "shallow", "index"])
      safeMetadata(join(common, name));
    const hooks = join(common, "hooks");
    requireGit(
      !stat(hooks) ||
        readdirSync(hooks).every((hook) => hook.endsWith(".sample")),
      "Repository hooks require manual Git",
    );
    for (const name of [
      "info/grafts",
      "info/attributes",
      "objects/info/alternates",
      "objects/info/http-alternates",
      "shallow",
    ])
      absentOrEmpty(join(common, name));
    const packed = join(common, "packed-refs");
    requireGit(
      !stat(join(common, "refs/replace")) &&
        (!stat(packed) ||
          !readMetadata(packed)
            .split("\n")
            .some((line) => line.includes(" refs/replace/"))) &&
        (!stat(join(common, "objects/pack")) ||
          readdirSync(join(common, "objects/pack")).every(
            (name) => !name.endsWith(".promisor"),
          )),
      "Replacement or externally supplied Git objects require manual Git",
    );
    const probe = this.operate([
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--show-object-format",
    ]);
    requireGit(
      text(probe.bytes) === `${common}\nsha1\n`,
      "Git repository identity changed",
    );
  }

  #linkedDirectory(path: string) {
    const common = this.#options.gitCommonDirectory;
    directory(path);
    const gitDir = gitPointer(join(path, ".git"), "gitdir: ");
    requireGit(
      dirname(gitDir) === join(common, "worktrees") &&
        relative(join(common, "worktrees"), gitDir) !== "",
      "Linked worktree admin directory is outside its repository",
    );
    directory(gitDir);
    requireGit(
      gitPointer(join(gitDir, "commondir"), "") === common &&
        gitPointer(join(gitDir, "gitdir"), "") === join(path, ".git") &&
        !stat(join(gitDir, "config.worktree")),
      "Linked worktree metadata is unverified",
    );
    return gitDir;
  }

  worktrees() {
    const result = this.operate(["worktree", "list", "--porcelain", "-z"]);
    const blocks: string[][] = [[]];
    for (const row of records(result.bytes)) {
      if (row === "") blocks.push([]);
      else blocks.at(-1)!.push(row);
    }
    return blocks
      .filter((block) => block.length > 0)
      .map((block) => {
        const field = (name: string) =>
          block
            .find((item) => item.startsWith(`${name} `))
            ?.slice(name.length + 1);
        const path = field("worktree");
        requireGit(
          path && isAbsolute(path),
          "Malformed Git worktree registration",
        );
        return {
          path,
          head: field("HEAD"),
          ref: field("branch"),
          locked: block.some((item) => /^(locked|prunable)( |$)/u.test(item)),
        };
      });
  }

  linked(path: string, ref: string): Link {
    const matches = this.worktrees().filter(
      (entry) => entry.path === path || entry.ref === ref,
    );
    const match = matches[0];
    requireGit(
      matches.length === 1 &&
        match?.path === path &&
        match.ref === ref &&
        !match.locked &&
        match.head,
      "Worktree registration is stale or shared",
    );
    const gitDir = this.#linkedDirectory(path);
    const context = { gitDir, workTree: path };
    for (const name of [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "REBASE_HEAD",
      "rebase-apply",
      "rebase-merge",
      "sequencer",
      "index.lock",
      "HEAD.lock",
      "BISECT_LOG",
    ])
      requireGit(!stat(join(gitDir, name)), "Unresolved worktree operation");
    const head = gitPointer(join(gitDir, "HEAD"), "ref: ");
    requireGit(
      head === join(gitDir, ref) && this.ref(ref) === match.head,
      "Worktree HEAD or ref changed",
    );
    const active = text(
      this.operate(["symbolic-ref", "--no-recurse", "HEAD"], { context }).bytes,
    ).trimEnd();
    requireGit(
      active === ref,
      "Expected ref is not checked out in its owned worktree",
    );
    return { ...context, head: oid(match.head), ref, locked: false };
  }

  ref(ref: string) {
    const symref = this.operate(
      ["symbolic-ref", "--quiet", "--no-recurse", ref],
      {
        statuses: [0, 1, 128],
      },
    );
    requireGit(symref.status === 1, "Managed ref must be direct");
    const entry = this.operate(["rev-parse", "--verify", "--quiet", ref], {
      statuses: [0, 1],
    });
    return entry.status === 0 ? oid(text(entry.bytes).trimEnd()) : null;
  }

  ensurePathAvailable(path: string, ref: string) {
    this.verifyOwnedPath(path);
    requireGit(
      !stat(path) &&
        this.ref(ref) === null &&
        this.worktrees().every(
          (registered) =>
            registered.ref !== ref &&
            registered.path !== path &&
            !inside(path, registered.path) &&
            !inside(registered.path, path),
        ),
      "Git worktree path or ref is already occupied",
    );
  }

  verifyOwnedPath(path: string) {
    const root = this.#options.worktreeRoot;
    requireGit(
      inside(path, root) && safePath(relative(root, path)),
      "Git worktree path is outside the owned root",
    );
    directory(dirname(path));
  }
}
