import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { localJavaScope, walletSubmissionTests } from "../../domain/local.js";
import {
  containsHistoryCredential,
  safePath,
} from "../../domain/review/history/bounds.js";
import type {
  WorkspaceHistoryObservation,
  WorkspaceHistoryStatus,
} from "../../domain/review/history/checkpoints.js";
import { containerPolicy } from "../checks/docker.js";
import { directory, parents, safeInventory, stat } from "../git/files.js";
import { GitSession, records, text } from "../git/repository.js";
import { sha256 } from "../review-history/diff.js";
import {
  observedStatuses,
  readHistoryStatus,
} from "../review-history/git-observation.js";
import { systemGit } from "./system-git.js";

const testPath = /^test\/.*Test\.java$/u;
const publicChecks = "src/test/java/PublicChecks.java";
const imageId = /^sha256:[a-f0-9]{64}$/u;
const maxFileBytes = 32 * 1024;
const maxContextBytes = 256 * 1024;
const maxFiles = 64;
const maxOutputBytes = 64 * 1024;
const docker = "/usr/local/bin/docker";

type Edit = Readonly<{ path: string; content: string }>;
type File = Readonly<{ content: string; mode: number }>;
type Files = ReadonlyMap<string, File>;
type Scope = ReturnType<typeof localJavaScope>;

export class WorkspaceError extends Error {}

function requireWorkspace(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) throw new WorkspaceError(message);
}

function guarded<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError(
      "The local checkout could not be verified. Inspect its Git state and paths.",
    );
  }
}

function inTemporaryDirectory<T>(operation: (path: string) => T): T {
  const temp = mkdtempDisposableSync(
    join(realpathSync(tmpdir()), "ai-runner-local-"),
  );
  try {
    return operation(temp.path);
  } finally {
    temp.remove();
  }
}

function withGit<T>(root: string, operation: (git: GitSession) => T): T {
  return inTemporaryDirectory((privateRoot) => {
    const worktreeRoot = join(privateRoot, "unused-worktrees");
    // GitSession requires separate roots for its write-capable operations.
    const gitRoot = join(privateRoot, "git");
    mkdirSync(worktreeRoot, { mode: 0o700 });
    mkdirSync(gitRoot, { mode: 0o700 });
    return operation(
      new GitSession({
        executable: systemGit(),
        repository: root,
        gitCommonDirectory: join(root, ".git"),
        privateRoot: gitRoot,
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
  });
}

type WorkspaceGit = Pick<GitSession, "operate">;
function gitState(git: WorkspaceGit, readStatus = records) {
  const head = text(
    git.operate(["rev-parse", "--verify", "HEAD^{commit}"]).bytes,
  );
  const branch = text(
    git.operate(["symbolic-ref", "-q", "HEAD"], { statuses: [0, 1] }).bytes,
  );
  const index = git.operate(["ls-files", "-v", "--stage", "-z"]).bytes;
  const status = readStatus(
    git.operate([
      "-c",
      "core.fileMode=true",
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--ignored=matching",
    ]).bytes,
  );
  return { head, branch, index, status };
}

function directoryIdentity(path: string) {
  const { dev, ino, birthtimeMs } = directory(path);
  return `${dev}:${ino}:${birthtimeMs}`;
}

function absoluteAncestors(path: string) {
  const chain = [path];
  while (dirname(path) !== path) {
    path = dirname(path);
    chain.push(path);
  }
  return chain.reverse();
}

function pinDirectories(root: string, linked: boolean) {
  const pinned = new Map<string, string>();

  function verify(paths: Iterable<string> = pinned.keys()) {
    for (const path of paths) {
      requireWorkspace(
        pinned.has(path) && directoryIdentity(path) === pinned.get(path),
        "The local checkout directory changed.",
      );
    }
  }
  function pin(path: string) {
    for (const ancestor of absoluteAncestors(path)) {
      if (pinned.has(ancestor)) verify([ancestor]);
      else pinned.set(ancestor, directoryIdentity(ancestor));
    }
  }

  pin(linked ? root : join(root, ".git"));
  return {
    pin,
    verify,
    verifyParent: (path: string) => verify(absoluteAncestors(dirname(path))),
  };
}

function readFile(path: string): File {
  const entry = stat(path);
  requireWorkspace(
    entry !== undefined && entry.isFile() && entry.nlink === 1,
    "The local workspace requires regular, unlinked files.",
  );
  requireWorkspace(
    entry.size <= maxFileBytes,
    "A workspace file exceeds the size limit.",
  );
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(fd);
    requireWorkspace(
      opened.dev === entry.dev &&
        opened.ino === entry.ino &&
        opened.nlink === 1,
      "The local checkout changed during verification.",
    );
    const bytes = Buffer.alloc(maxFileBytes + 1);
    const count = readSync(fd, bytes);
    const after = fstatSync(fd);
    requireWorkspace(
      count === entry.size &&
        after.mtimeMs === entry.mtimeMs &&
        after.ctimeMs === entry.ctimeMs,
      "The local checkout changed during verification.",
    );
    try {
      const content = text(bytes.subarray(0, count));
      if (!content.includes("\0")) return { content, mode: entry.mode & 0o777 };
    } catch {
      // Unsupported input is reported without exposing file bytes.
    }
    throw new WorkspaceError("Workspace context must contain UTF-8 text.");
  } finally {
    closeSync(fd);
  }
}

function capture(
  root: string,
  paths: Iterable<string>,
  verifyParent: (path: string) => void,
): Files {
  const files = new Map<string, File>();
  for (const path of paths) {
    const absolute = join(root, path);
    verifyParent(absolute);
    files.set(path, readFile(absolute));
    verifyParent(absolute);
  }
  enforceLimits(files);
  return files;
}

function enforceLimits(files: Files) {
  const total = [...files.values()].reduce(
    (sum, file) => sum + Buffer.byteLength(file.content),
    0,
  );
  requireWorkspace(
    files.size <= maxFiles && total <= maxContextBytes,
    "The local workspace exceeds the context limit.",
  );
}

function difference(baseline: Files, current: Files) {
  return [...current.keys()]
    .filter(
      (path) => baseline.get(path)?.content !== current.get(path)?.content,
    )
    .sort();
}

function initialFiles(index: Buffer) {
  const rows = records(index);
  requireWorkspace(
    rows.length <= maxFiles,
    "The local workspace exceeds the tracked file limit.",
  );
  const paths = rows.map((row) => {
    const match = /^H 100(?:644|755) [a-f0-9]{40} 0\t(.+)$/u.exec(row);
    requireWorkspace(
      match?.[1],
      "The local workspace requires regular files and an ordinary Git index.",
    );
    return match[1];
  });
  safeInventory(paths);
  requireWorkspace(
    !paths.some((path) => path.split("/").at(-1) === ".gitattributes"),
    "The local workspace requires default Git attributes.",
  );
  const java = paths.filter(
    (path) => /^(src|test)\//u.test(path) && /\.java$/iu.test(path),
  );
  const scope = localJavaScope(paths);
  requireWorkspace(
    java.every(scope.java) &&
      java.some(scope.production) &&
      (scope.nested
        ? java.includes(publicChecks)
        : java.some((path) => testPath.test(path))),
    scope.nested
      ? "Use src/main/java and src/test/java with simple Java names and a tracked PublicChecks.java."
      : "Use src/*.java and test/*Test.java with simple file names.",
  );
  return { paths, context: paths.filter(scope.context), scope };
}

function editFiles(
  root: string,
  git: WorkspaceGit,
  tracked: readonly string[],
  previous: Files,
  edits: readonly Edit[],
  scope: Scope,
  verifyParent: (path: string) => void,
) {
  requireWorkspace(
    edits.length <= maxFiles,
    "The edit batch exceeds the file limit.",
  );
  const files = new Map(previous);
  const names = new Map(
    [...tracked, ...files.keys()].map((path) => [path.toLowerCase(), path]),
  );
  const targets = new Set<string>();
  for (const { path, content } of edits) {
    requireWorkspace(
      scope.editable(path),
      "An edit is outside the local Java workspace scope.",
    );
    verifyParent(join(root, path));
    const spelling = names.get(path.toLowerCase());
    requireWorkspace(
      !spelling || spelling === path,
      "An edit collides with an existing file name by case.",
    );
    requireWorkspace(
      !targets.has(path),
      "An edit batch contains a duplicate path.",
    );
    const bytes = Buffer.from(content);
    requireWorkspace(
      bytes.length <= maxFileBytes,
      "An edit exceeds the file size limit.",
    );
    requireWorkspace(
      bytes.toString() === content && !content.includes("\0"),
      "Workspace edits must contain UTF-8 text.",
    );
    if (!files.has(path)) {
      const ignored = git.operate(["check-ignore", "--quiet", "--", path], {
        statuses: [0, 1],
      });
      requireWorkspace(
        ignored.status === 1,
        "An edit targets a Git-ignored path.",
      );
      requireWorkspace(
        !stat(join(root, path)),
        "An edit targets an existing path outside the workspace snapshot.",
      );
    }
    files.set(path, { content, mode: files.get(path)?.mode ?? 0o644 });
    names.set(path.toLowerCase(), path);
    targets.add(path);
  }
  enforceLimits(files);
  return { files, targets };
}

function replaceFile(
  path: string,
  previous: File | undefined,
  next: File | undefined,
  verifyParent: (path: string) => void,
) {
  verifyParent(path);
  if (previous) {
    const current = readFile(path);
    requireWorkspace(
      current.content === previous.content && current.mode === previous.mode,
      "The local checkout changed before an edit could be written.",
    );
  }
  if (!next) {
    verifyParent(path);
    unlinkSync(path);
    return;
  }
  const candidate = join(dirname(path), `.ai-runner-local-${randomUUID()}`);
  const fd = openSync(candidate, "wx", next.mode);
  try {
    writeFileSync(fd, next.content);
    fchmodSync(fd, next.mode);
    verifyParent(path);
    const observed = stat(candidate);
    const prepared = fstatSync(fd);
    requireWorkspace(
      observed?.dev === prepared.dev &&
        observed.ino === prepared.ino &&
        observed.nlink === 1,
      "The prepared Java edit changed before it could be written.",
    );
    if (previous) renameSync(candidate, path);
    else linkSync(candidate, path);
  } finally {
    const prepared = fstatSync(fd);
    closeSync(fd);
    verifyParent(path);
    const entry = stat(candidate);
    if (entry?.dev === prepared.dev && entry.ino === prepared.ino)
      unlinkSync(candidate);
  }
}

function saveEdits(
  root: string,
  previous: Files,
  next: Files,
  targets: Iterable<string>,
  verify: () => void,
  verifyParent: (path: string) => void,
) {
  const written: string[] = [];
  try {
    for (const path of targets) {
      if (previous.get(path)?.content === next.get(path)?.content) continue;
      replaceFile(
        join(root, path),
        previous.get(path),
        next.get(path),
        verifyParent,
      );
      written.push(path);
    }
    verify();
  } catch (error) {
    for (const path of written.reverse()) {
      replaceFile(
        join(root, path),
        next.get(path),
        previous.get(path),
        verifyParent,
      );
    }
    throw error;
  }
}

const unpackJava = `
set -eu
/bin/tar --no-same-owner --no-overwrite-dir -xf - -C /candidate
cd /candidate
`;

const flatCheck = `${unpackJava}
mkdir /tmp/classes
javac -proc:none -d /tmp/classes src/*.java test/*.java
failed=0
for source in test/*Test.java; do
  name=$(basename "$source" .java)
  file=$(find /tmp/classes -type f -name "$name.class")
  if [ ! -f "$file" ]; then
    printf 'Missing or ambiguous compiled test class %s\n' "$name" >&2
    failed=1
    continue
  fi
  class=$(printf '%s' "$file" | sed -e 's;^/tmp/classes/;;' -e 's/[.]class$//' | tr / .)
  printf 'Running %s\n' "$class"
  java -ea -cp /tmp/classes "$class" || failed=1
done
exit "$failed"
`;

const nestedCheck = `${unpackJava}
mkdir /tmp/product /tmp/public /tmp/submitted
find src/main/java -name '*.java' -type f > /tmp/production-sources
javac --release 21 -encoding UTF-8 -proc:none -cp /tmp/product -d /tmp/product @/tmp/production-sources
javac --release 21 -encoding UTF-8 -proc:none -cp /tmp/public -d /tmp/public "${publicChecks}"
failed=0
printf 'Running PublicChecks\n'
java -ea -Dproduct=/tmp/product -cp /tmp/public PublicChecks || failed=1
if [ "$1" = candidate ]; then
  if [ ! -f "${walletSubmissionTests}" ]; then
    printf 'Missing %s\n' "${walletSubmissionTests}" >&2
    exit 1
  fi
  find src/test/java -name '*.java' -type f ! -path "${publicChecks}" > /tmp/submission-sources
  javac --release 21 -encoding UTF-8 -proc:none -cp /tmp/product:/tmp/public -d /tmp/submitted @/tmp/submission-sources
  printf 'Running SubmissionTests\n'
  java -ea -Dproduct=/tmp/product -cp /tmp/public:/tmp/submitted:/tmp/product SubmissionTests || failed=1
fi
exit "$failed"
`;

function javaCheckInCopy(
  files: Files,
  image: string,
  scope: Scope,
  candidate: boolean,
) {
  const socket = [
    join(homedir(), ".docker/run/docker.sock"),
    "/var/run/docker.sock",
  ].find((path) => statSync(path, { throwIfNoEntry: false })?.isSocket());
  requireWorkspace(socket, "The local Docker socket is unavailable.");
  return inTemporaryDirectory((root) => {
    const env = { HOME: root, PATH: "/usr/bin:/bin" };
    const invoke = (args: readonly string[], timeout: number, input?: Buffer) =>
      spawnSync(
        docker,
        ["--host", `unix://${socket}`, "--config", root, ...args],
        {
          cwd: root,
          env,
          input,
          timeout,
          maxBuffer: maxOutputBytes,
          killSignal: "SIGKILL",
        },
      );
    const details = invoke(
      [
        "image",
        "inspect",
        "--format",
        "{{.Id}} {{.Os}} {{json .Config.Volumes}}",
        image,
      ],
      5_000,
    );
    requireWorkspace(
      details.status === 0 &&
        [`${image} linux null`, `${image} linux {}`].includes(
          details.stdout.toString().trim(),
        ),
      "The approved local Java image is unavailable or declares volumes.",
    );
    const archiveRoots = scope.nested ? ["src"] : ["src", "test"];
    for (const [path, file] of files) {
      if (!scope.java(path)) continue;
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.content, { flag: "wx" });
    }
    const tarOptions = process.platform === "darwin" ? ["--no-xattrs"] : [];
    const archive = spawnSync(
      "/usr/bin/tar",
      [...tarOptions, "-cf", "-", ...archiveRoots],
      {
        cwd: root,
        env: { ...env, COPYFILE_DISABLE: "1" },
        timeout: 5_000,
        maxBuffer: 512 * 1024,
      },
    );
    requireWorkspace(
      archive.status === 0,
      "The isolated Java test input could not be prepared.",
    );
    const name = `ai-runner-local-${randomUUID()}`;
    const result = invoke(
      [
        "run",
        "--rm",
        "--name",
        name,
        ...containerPolicy,
        image,
        "-c",
        scope.nested ? nestedCheck : flatCheck,
        "ai-runner-local",
        candidate ? "candidate" : "baseline",
      ],
      45_000,
      archive.stdout,
    );
    if (result.error || result.status === null) {
      invoke(["container", "rm", "--force", name], 5_000);
      const remaining = invoke(
        ["container", "ls", "--all", "--quiet", "--filter", `name=^/${name}$`],
        5_000,
      );
      requireWorkspace(
        remaining.status === 0 && remaining.stdout.length === 0,
        "The Java test container could not be cleaned up.",
      );
      return {
        passed: false,
        output: "The Java check timed out or exceeded its output limit.",
      };
    }
    const printed = Buffer.concat([result.stdout, result.stderr])
      .subarray(0, maxOutputBytes)
      .toString();
    const output = printed
      .replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
        char === "\n" || char === "\t" ? char : "",
      )
      .trim();
    return {
      passed: result.status === 0,
      output: output || `Java check exited with status ${result.status}.`,
    };
  });
}

export function localWorkspace(
  repo: string,
  image: string,
  linked?: { open: () => WorkspaceGit; candidate: boolean },
) {
  return guarded(() => {
    requireWorkspace(
      imageId.test(image),
      "Use an approved local Java image ID.",
    );
    const selected = resolve(repo);
    requireWorkspace(
      stat(selected)?.isDirectory(),
      "Supply the primary checkout root of a local Git repository.",
    );
    const root = realpathSync(selected);
    const directories = pinDirectories(root, !!linked);
    function session<T>(operation: (git: WorkspaceGit) => T) {
      return linked ? operation(linked.open()) : withGit(root, operation);
    }
    const baseline = session(gitState);
    requireWorkspace(
      baseline.status.length === 0,
      "Start from a clean Git checkout without untracked or ignored files.",
    );
    const { paths, context, scope } = initialFiles(baseline.index);
    for (const path of parents(paths)) directories.pin(join(root, path));
    const original = capture(root, context, directories.verifyParent);
    let expected = original;

    function expectedStatuses(files: Files) {
      return new Set(
        difference(original, files).map(
          (path) => `${original.has(path) ? " M" : "??"} ${path}`,
        ),
      );
    }
    function samePin(current: ReturnType<typeof gitState>) {
      return (
        current.head === baseline.head &&
        current.branch === baseline.branch &&
        current.index.equals(baseline.index)
      );
    }
    function sameStatus(
      current: readonly string[],
      statuses: ReadonlySet<string>,
    ) {
      return (
        current.length === statuses.size &&
        new Set(current).size === current.length &&
        current.every((status) => statuses.has(status))
      );
    }
    function verifyContents(files: Files) {
      for (const [path, file] of files) {
        const absolute = join(root, path);
        directories.verifyParent(absolute);
        const observed = readFile(absolute);
        directories.verifyParent(absolute);
        requireWorkspace(
          observed.content === file.content && observed.mode === file.mode,
          "The local checkout changed outside this run.",
        );
      }
    }

    function verify(git: WorkspaceGit, files: Files) {
      directories.verify();
      const current = gitState(git);
      directories.verify();
      requireWorkspace(
        samePin(current) && sameStatus(current.status, expectedStatuses(files)),
        "The local checkout changed outside this run.",
      );
      verifyContents(files);
    }

    function historyObservation(): WorkspaceHistoryObservation {
      let status: readonly WorkspaceHistoryStatus[] = Object.freeze([]);
      try {
        return session((git) => {
          const statuses = expectedStatuses(expected);
          function observeGit() {
            directories.verify();
            const current = gitState(git, readHistoryStatus);
            directories.verify();
            status = observedStatuses(current.status, statuses);
            if (!samePin(current)) return "checkout-pin-mismatch" as const;
            if (!sameStatus(current.status, statuses))
              return "checkout-changed" as const;
            return null;
          }
          const before = observeGit();
          if (before)
            return Object.freeze({ kind: "refused", reason: before, status });
          verifyContents(expected);
          const after = observeGit();
          if (after)
            return Object.freeze({ kind: "refused", reason: after, status });
          const files = [...expected.keys()].sort().map((path) =>
            Object.freeze({
              path,
              ...expected.get(path)!,
              tracked: original.has(path),
            }),
          );
          const pin = Object.freeze({
            head: baseline.head.replace(/\n$/u, ""),
            branch: baseline.branch.replace(/\n$/u, ""),
            index: sha256(baseline.index),
          });
          if (
            containsHistoryCredential({ files, pin }) ||
            files.some(({ path }) => !safePath(path))
          )
            return Object.freeze({
              kind: "refused",
              reason: "unsafe-evidence",
              status,
            });
          return Object.freeze({
            kind: "observed",
            pin,
            files: Object.freeze(files),
            status,
          });
        });
      } catch {
        return Object.freeze({
          kind: "refused",
          reason: "checkout-unverified",
          status,
        });
      }
    }

    function observe<T>(operation: (git: WorkspaceGit) => T) {
      return guarded(() => {
        directories.verify();
        return session((git) => {
          verify(git, expected);
          return operation(git);
        });
      });
    }

    return {
      historyObservation,
      read: (): Readonly<Record<string, string>> =>
        observe(() =>
          Object.freeze(
            Object.fromEntries(
              [...expected].map(([path, file]) => [path, file.content]),
            ),
          ),
        ),
      apply: (edits: readonly Edit[]) =>
        observe((git) => {
          const next = editFiles(
            root,
            git,
            paths,
            expected,
            edits,
            scope,
            directories.verifyParent,
          );
          if (linked)
            requireWorkspace(
              new Set([...paths, ...next.files.keys()]).size <= maxFiles,
              "The linked checkout exceeds the tracked file limit.",
            );
          saveEdits(
            root,
            expected,
            next.files,
            next.targets,
            () => verify(git, next.files),
            directories.verifyParent,
          );
          expected = next.files;
        }),
      check: () =>
        observe((git) => {
          const result = javaCheckInCopy(
            expected,
            image,
            scope,
            linked?.candidate || difference(original, expected).length > 0,
          );
          verify(git, expected);
          return result;
        }),
      diff: (base = "HEAD") =>
        observe((git) => {
          const options = [
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--text",
            "--src-prefix=a/",
            "--dst-prefix=b/",
          ];
          const patch = [git.operate(["diff", ...options, base, "--"]).bytes];
          for (const path of difference(original, expected)) {
            if (!original.has(path))
              patch.push(
                git.operate(
                  [
                    "-C",
                    root,
                    "diff",
                    "--no-index",
                    ...options,
                    "--",
                    "/dev/null",
                    path,
                  ],
                  { statuses: [1] },
                ).bytes,
              );
          }
          requireWorkspace(
            patch.reduce((sum, part) => sum + part.length, 0) <= maxOutputBytes,
            "The worktree diff exceeds the output limit.",
          );
          directories.verify();
          return text(Buffer.concat(patch));
        }),
      changed: (): readonly string[] =>
        observe(() => difference(original, expected)),
    };
  });
}
