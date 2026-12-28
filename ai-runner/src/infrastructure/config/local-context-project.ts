import {
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { containsCredential } from "../../domain/contract-values.js";
import {
  localContextRoles,
  localGuidanceLimits,
  type LocalGuidanceDocument,
  type LocalProjectContext,
  type LocalScopeObligation,
} from "../../domain/local-context.js";
import { LocalContextRefusal } from "../../domain/local-context-facts.js";
import { scopeConditions } from "../../domain/local-context-guidance.js";
import { projectCondition } from "../../domain/local-context-map.js";
import { localJavaScope, walletSubmissionTests } from "../../domain/local.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { directory, parents, requireGit, stat } from "../git/files.js";
import { boundedBlob, inspectCommit, treeEntries } from "../git/objects.js";
import { GitSession, oid, text } from "../git/repository.js";
import {
  localContextFile,
  LocalContextFileLimit,
} from "./local-context-input.js";
import { localContextMarkdown } from "./local-context-markdown.js";
import { localJavaInputLimits } from "./local-settings.js";
import { systemGit } from "./system-git.js";

const guidanceNames = ["AGENTS.override.md", "AGENTS.md"] as const;
const repositoryFailure = () =>
  new CliError(
    "git-state",
    "Local context needs a clean, exclusive primary Java checkout with an ordinary Git index and regular files.",
  );

function guardProject<T>(inspect: () => T): T {
  try {
    return inspect();
  } catch (error) {
    if (error instanceof CliError || error instanceof LocalContextRefusal)
      throw error;
    throw repositoryFailure();
  }
}

function withProjectGit<T>(root: string, inspect: (git: GitSession) => T): T {
  const temporary = mkdtempDisposableSync(
    join(realpathSync(tmpdir()), "ai-runner-preview-"),
  );
  try {
    const privateRoot = join(temporary.path, "git");
    const worktreeRoot = join(temporary.path, "unused");
    mkdirSync(privateRoot, { mode: 0o700 });
    mkdirSync(worktreeRoot, { mode: 0o700 });
    return inspect(
      new GitSession({
        executable: systemGit(),
        repository: root,
        gitCommonDirectory: join(root, ".git"),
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
      }),
    );
  } finally {
    temporary.remove();
  }
}

function observeHead(git: GitSession, root: string) {
  const gitDir = join(root, ".git");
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
    requireGit(!stat(join(gitDir, name)), "Unresolved Git operation");
  const head = oid(
    text(
      git.operate(["rev-parse", "--verify", "HEAD^{commit}"]).bytes,
    ).trimEnd(),
  );
  const ref = text(
    git.operate(["symbolic-ref", "-q", "HEAD"], { statuses: [0, 1] }).bytes,
  ).trimEnd();
  const registrations = git
    .worktrees()
    .filter((entry) => entry.path === root || (ref && entry.ref === ref));
  requireGit(
    registrations.length === 1 &&
      registrations[0]?.path === root &&
      registrations[0].head === head &&
      (registrations[0].ref ?? "") === ref &&
      !registrations[0].locked,
    "Nonexclusive checkout",
  );
  const index = git.operate(["ls-files", "--stage", "-v", "-z"]).bytes;
  return { head, ref, index };
}

function clean(git: GitSession) {
  const state = git.operate([
    "-c",
    "core.fileMode=true",
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignored=matching",
  ]);
  requireGit(!state.bytes.length, "Dirty checkout");
}

function sameHead(
  before: ReturnType<typeof observeHead>,
  after: ReturnType<typeof observeHead>,
) {
  if (
    before.head !== after.head ||
    before.ref !== after.ref ||
    !before.index.equals(after.index)
  )
    throw new CliError(
      "git-state",
      "Local context checkout changed (stale-project).",
    );
}

function identity(path: string) {
  const { dev, ino, birthtimeMs } = directory(path);
  return `${dev}:${ino}:${birthtimeMs}`;
}

export function localContextRepository(path: string) {
  return guardProject(() => {
    const root = resolve(path);
    requireGit(
      realpathSync(root) === root &&
        lstatSync(join(root, ".git")).isDirectory(),
      "Primary checkout required",
    );
    return root;
  });
}

type Entries = ReturnType<typeof treeEntries>;

function readPinnedText(
  git: GitSession,
  root: string,
  path: string,
  entry: NonNullable<ReturnType<Entries["get"]>>,
  limit: number,
) {
  try {
    const file = localContextFile(join(root, path), limit);
    const original = text(boundedBlob(git, entry, limit));
    requireGit(file.content === original, "Worktree and Git object differ");
    if (containsCredential({ path, content: original }))
      throw new CliError(
        "preflight",
        "Local project context contains a recognizable credential (unsafe-source).",
      );
    return { content: original, verify: file.verify };
  } catch (error) {
    if (error instanceof LocalContextFileLimit)
      throw new CliError(
        "preflight",
        "Local project context exceeds its byte limit (file-limit).",
      );
    throw error;
  }
}

function scopeFacts(
  paths: readonly string[],
  { nested, newFileDirectories }: ReturnType<typeof localJavaScope>,
  task: string | undefined,
) {
  const taskRequirements =
    nested && task
      ? {
          retainPreviousFileOnWriteFailure:
            /\bRetain the previous file on write failure\./iu.test(task),
          commits:
            /\bMake small coherent Git commits with their tests\./iu.test(task),
        }
      : undefined;
  const obligations: {
    path: string;
    kind: LocalScopeObligation;
    directory?: true;
  }[] = [];
  const targets = [
    ...paths.map((path) => ({ path, directory: false as const })),
    ...newFileDirectories.map((path) => ({ path, directory: true as const })),
  ];
  for (const { path, directory } of targets) {
    const location = directory ? path + "/" : path;
    const target = { path, ...(directory ? { directory } : {}) };
    const entryPoint =
      path === "src/main/java/desk/Main.java" ||
      /(?:^|\/)interfaces\//u.test(location);
    const adapter = /(?:^|\/)infrastructure\//u.test(location);
    const completeFlow = nested && location.startsWith("src/test/java/");
    if (entryPoint) obligations.push({ ...target, kind: "entry-point" });
    if (adapter)
      obligations.push({ ...target, kind: "infrastructure-adapter" });
    if (completeFlow)
      obligations.push(
        { ...target, kind: "entry-point-or-adapter" },
        { ...target, kind: "complete-flow" },
      );
    if (
      taskRequirements?.retainPreviousFileOnWriteFailure &&
      (entryPoint || adapter || completeFlow || path === "TASK.md")
    )
      obligations.push({ ...target, kind: "durability" });
  }
  return { obligations, ...(taskRequirements ? { taskRequirements } : {}) };
}

// Resolve only admissible local Markdown. The domain also checks the original
// directive and distinguishes an invalid path, a missing source and a cycle.
function linkedProjectRule(from: string, target: string) {
  if (
    !/^[A-Za-z0-9_./-]+(?:#[a-z0-9][a-z0-9_-]{0,127})?$/u.test(target) ||
    target.startsWith("/") ||
    target.includes("//") ||
    containsCredential(target)
  )
    return undefined;
  const [relative, section] = target.split("#");
  const path = posix.join(posix.dirname(from), relative!);
  if (
    !/^rules\/(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/)*[A-Za-z0-9_][A-Za-z0-9._-]*\.md$/u.test(
      path,
    )
  )
    return undefined;
  return { path, section };
}

function projectGuidance(
  project: LocalProjectContext,
  tracked: (path: string) => boolean,
  read: (path: string) => string | undefined,
) {
  const documents = new Map<string, LocalGuidanceDocument>();
  const visited = new Set<string>();
  const scope = scopeConditions(project, project.paths);
  function capture(path: string) {
    const existing = documents.get(path);
    if (existing) return existing;
    const source = read(path);
    if (source === undefined) return undefined;
    const document = localContextMarkdown(path, source, true);
    documents.set(path, document);
    return document;
  }
  function discover(document: LocalGuidanceDocument, section?: string) {
    const key = `${document.path}#${section ?? ""}`;
    if (visited.has(key)) return;
    visited.add(key);
    for (const directive of document.directives ?? []) {
      if (section !== undefined && section !== directive.section) continue;
      if (directive.kind !== "required" && directive.kind !== "conditional")
        continue;
      if (
        directive.kind === "conditional" &&
        !localContextRoles.some((role) =>
          projectCondition(directive.condition, role, scope),
        )
      )
        continue;
      const linked = linkedProjectRule(document.path, directive.target);
      if (!linked) continue;
      const supplied = capture(linked.path);
      if (supplied) discover(supplied, linked.section);
    }
  }
  for (const parent of ["", ...parents(project.paths)]) {
    for (const name of guidanceNames) {
      const document = capture(posix.join(parent, name));
      if (!document?.text.trim()) continue;
      discover(document);
      if (name === guidanceNames[0]) {
        const suppressed = posix.join(parent, guidanceNames[1]);
        // The domain reports this path as overridden without using its bytes.
        if (tracked(suppressed))
          documents.set(suppressed, {
            path: suppressed,
            text: "",
            sections: [],
          });
      }
      break;
    }
  }
  return [...documents.values()];
}

export function readLocalContextProject(root: string, team: boolean) {
  return guardProject(() => {
    const rootIdentity = identity(root);
    const gitIdentity = identity(join(root, ".git"));
    const sameDirectories = () => {
      if (
        identity(root) !== rootIdentity ||
        identity(join(root, ".git")) !== gitIdentity
      )
        throw new CliError(
          "git-state",
          "Local context checkout changed (stale-project).",
        );
    };
    const { observed, project, scope, files } = withProjectGit(root, (git) => {
      const observed = observeHead(git, root);
      const entries = treeEntries(git, inspectCommit(git, observed.head).tree);
      const tracked = [...entries.keys()];
      requireGit(
        tracked.length <= localJavaInputLimits.sourceFiles &&
          !tracked.some((path) => posix.basename(path) === ".gitattributes"),
        "Unsupported Java checkout inventory",
      );
      const rows = [...entries]
        .map(([path, entry]) => `H ${entry.mode} ${entry.id} 0\t${path}\0`)
        .join("");
      requireGit(
        observed.index.equals(Buffer.from(rows)),
        "Git index differs from HEAD",
      );
      for (const path of parents(tracked)) directory(join(root, path));
      for (const path of tracked) {
        const item = lstatSync(join(root, path));
        requireGit(
          item.isFile() && item.nlink === 1,
          "Unsupported checkout file",
        );
      }
      clean(git);
      const scope = localJavaScope(tracked);
      const paths = tracked.filter(scope.context);
      const java = tracked.filter(
        (path) => /^(src|test)\//u.test(path) && /\.java$/iu.test(path),
      );
      requireGit(
        java.every(scope.java) &&
          java.some(scope.production) &&
          (scope.nested
            ? java.includes("src/test/java/PublicChecks.java")
            : java.some((path) => /^test\/.*Test\.java$/u.test(path))),
        "Unsupported Java layout",
      );
      const files: ReturnType<typeof readPinnedText>[] = [];
      const read = (path: string, limit: number) => {
        const entry = entries.get(path);
        if (!entry) return undefined;
        const file = readPinnedText(git, root, path, entry, limit);
        files.push(file);
        return file.content;
      };
      let remainingBytes = localJavaInputLimits.sourceBytes;
      let task: string | undefined;
      for (const path of paths) {
        const input = read(
          path,
          Math.min(localJavaInputLimits.sourceFileBytes, remainingBytes),
        )!;
        remainingBytes -= Buffer.byteLength(input);
        if (path === "TASK.md") task = input;
      }
      const fullPaths =
        scope.nested &&
        !paths.includes(walletSubmissionTests) &&
        scope.editable(walletSubmissionTests)
          ? [...paths, walletSubmissionTests]
          : paths;
      const project: LocalProjectContext = {
        head: observed.head,
        paths: fullPaths,
        ...scopeFacts(fullPaths, scope, task),
      };
      const documents = team
        ? projectGuidance(
            project,
            (path) => entries.has(path),
            (path) => read(path, localGuidanceLimits.fileBytes),
          )
        : undefined;
      return {
        observed,
        project: { ...project, ...(documents ? { documents } : {}) },
        scope,
        files,
      };
    });
    function verify(initial: boolean) {
      return guardProject(() => {
        sameDirectories();
        withProjectGit(root, (git) => {
          if (initial) clean(git);
          sameHead(observed, observeHead(git, root));
        });
        if (initial) for (const file of files) file.verify();
        sameDirectories();
        return observed.head;
      });
    }
    return {
      project,
      scope,
      verifyInitial: () => verify(true),
      verifyHead: () => verify(false),
    };
  });
}
