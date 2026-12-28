import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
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
import { containerPolicy } from "../checks/docker.js";
import { directory, safeInventory, stat } from "../git/files.js";
import { GitSession, records, text } from "../git/repository.js";
import { systemGit } from "./system-git.js";

const javaPath = /^(src|test)\/[A-Za-z][A-Za-z0-9_]*\.java$/u;
const testPath = /^test\/.*Test\.java$/u;
const imageId = /^sha256:[a-f0-9]{64}$/u;
const maxFileBytes = 32 * 1024;
const maxContextBytes = 256 * 1024;
const maxFiles = 64;
const maxOutputBytes = 64 * 1024;
const docker = "/usr/local/bin/docker";

type Edit = Readonly<{ path: string; content: string }>;
type File = Readonly<{ content: string; mode: number }>;
type Files = ReadonlyMap<string, File>;

class WorkspaceError extends Error {}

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

function gitState(git: GitSession) {
  const head = text(
    git.operate(["rev-parse", "--verify", "HEAD^{commit}"]).bytes,
  );
  const branch = text(
    git.operate(["symbolic-ref", "-q", "HEAD"], { statuses: [0, 1] }).bytes,
  );
  const index = git.operate(["ls-files", "-v", "--stage", "-z"]).bytes;
  const status = records(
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

function capture(root: string, paths: Iterable<string>): Files {
  const files = new Map<string, File>();
  for (const path of paths) files.set(path, readFile(join(root, path)));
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
  requireWorkspace(
    java.every((path) => javaPath.test(path)) &&
      java.some((path) => path.startsWith("src/")) &&
      java.some((path) => testPath.test(path)),
    "Use src/*.java and test/*Test.java with simple file names.",
  );
  return {
    paths,
    context: paths.filter(
      (path) => javaPath.test(path) || path === "README.md",
    ),
  };
}

function editFiles(
  root: string,
  git: GitSession,
  tracked: readonly string[],
  previous: Files,
  edits: readonly Edit[],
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
      javaPath.test(path),
      "An edit is outside the local Java workspace scope.",
    );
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
) {
  directory(dirname(path));
  if (previous) {
    const current = readFile(path);
    requireWorkspace(
      current.content === previous.content && current.mode === previous.mode,
      "The local checkout changed before an edit could be written.",
    );
  }
  if (!next) {
    unlinkSync(path);
    return;
  }
  const scratch = mkdtempDisposableSync(
    join(dirname(path), ".ai-runner-local-"),
  );
  try {
    const candidate = join(scratch.path, "candidate");
    writeFileSync(candidate, next.content, { mode: next.mode, flag: "wx" });
    chmodSync(candidate, next.mode);
    if (previous) renameSync(candidate, path);
    else linkSync(candidate, path);
  } finally {
    scratch.remove();
  }
}

function saveEdits(
  root: string,
  previous: Files,
  next: Files,
  targets: Iterable<string>,
  verify: () => void,
) {
  const written: string[] = [];
  try {
    for (const path of targets) {
      if (previous.get(path)?.content === next.get(path)?.content) continue;
      replaceFile(join(root, path), previous.get(path), next.get(path));
      written.push(path);
    }
    verify();
  } catch (error) {
    for (const path of written.reverse()) {
      replaceFile(join(root, path), next.get(path), previous.get(path));
    }
    throw error;
  }
}

const javaCheck = `
set -eu
/bin/tar --no-same-owner --no-overwrite-dir -xf - -C /candidate
cd /candidate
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

function javaCheckInCopy(files: Files, image: string) {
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
    for (const folder of ["src", "test"]) mkdirSync(join(root, folder));
    for (const [path, file] of files) {
      if (javaPath.test(path))
        writeFileSync(join(root, path), file.content, { flag: "wx" });
    }
    const tarOptions = process.platform === "darwin" ? ["--no-xattrs"] : [];
    const archive = spawnSync(
      "/usr/bin/tar",
      [...tarOptions, "-cf", "-", "src", "test"],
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
        javaCheck,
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

export function localWorkspace(repo: string, image: string) {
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
    const directories = new Map(
      ["", ".git", "src", "test"].map((path) => [
        path,
        directoryIdentity(join(root, path)),
      ]),
    );
    const baseline = withGit(root, gitState);
    requireWorkspace(
      baseline.status.length === 0,
      "Start from a clean Git checkout without untracked or ignored files.",
    );
    const { paths, context } = initialFiles(baseline.index);
    const original = capture(root, context);
    let expected = original;

    function verifyDirectories() {
      for (const [path, identity] of directories) {
        requireWorkspace(
          directoryIdentity(join(root, path)) === identity,
          "The local checkout directory changed.",
        );
      }
    }

    function verify(git: GitSession, files: Files) {
      verifyDirectories();
      const current = gitState(git);
      const statuses = new Set(
        difference(original, files).map(
          (path) => `${original.has(path) ? " M" : "??"} ${path}`,
        ),
      );
      requireWorkspace(
        current.head === baseline.head &&
          current.branch === baseline.branch &&
          current.index.equals(baseline.index) &&
          current.status.length === statuses.size &&
          current.status.every((status) => statuses.has(status)),
        "The local checkout changed outside this run.",
      );
      for (const [path, file] of files) {
        const observed = readFile(join(root, path));
        requireWorkspace(
          observed.content === file.content && observed.mode === file.mode,
          "The local checkout changed outside this run.",
        );
      }
    }

    function observe<T>(operation: (git: GitSession) => T) {
      return guarded(() => {
        verifyDirectories();
        return withGit(root, (git) => {
          verify(git, expected);
          return operation(git);
        });
      });
    }

    return {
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
          const next = editFiles(root, git, paths, expected, edits);
          saveEdits(root, expected, next.files, next.targets, () =>
            verify(git, next.files),
          );
          expected = next.files;
        }),
      check: () =>
        observe((git) => {
          const result = javaCheckInCopy(expected, image);
          verify(git, expected);
          return result;
        }),
      diff: () =>
        observe((git) => {
          const options = [
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--text",
            "--src-prefix=a/",
            "--dst-prefix=b/",
          ];
          const patch = [git.operate(["diff", ...options, "HEAD", "--"]).bytes];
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
          return text(Buffer.concat(patch));
        }),
      changed: (): readonly string[] =>
        observe(() => difference(original, expected)),
    };
  });
}
