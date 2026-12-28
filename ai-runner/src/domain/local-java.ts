import type { Files, Plan } from "./local-types.js";
export const maxTasks = 4;
const flatLimits = { edits: 8, taskContext: 4, context: 8 };
const nestedLimits = { edits: 16, taskContext: 12, context: 12 };
const flatJava = /^(src|test)\/[A-Za-z][A-Za-z0-9_]*\.java(?![\s\S])/;
const nestedJava =
  /^src\/(main|test)\/java\/(?:[A-Za-z][A-Za-z0-9_]*\/)*[A-Za-z][A-Za-z0-9_]*\.java(?![\s\S])/;
const nestedRoots = { production: "src/main/java", tests: "src/test/java" };
const walletCompositionPackage = `${nestedRoots.production}/desk`;
export const walletSubmissionTests = `${nestedRoots.tests}/SubmissionTests.java`;
const taskId = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?![\s\S])/;
export function localJavaScope(paths: readonly string[]) {
  const nested = paths.some((path) => nestedJava.test(path));
  const roots = nested ? nestedRoots : { production: "src", tests: "test" };
  const java = (path: string) => (nested ? nestedJava : flatJava).test(path);
  const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
  const newFileDirectories = new Set(
    paths
      .filter(java)
      .map(parent)
      .filter((path) => path !== walletCompositionPackage),
  );
  const tracked = new Set(paths);
  return {
    nested,
    roots,
    newFileDirectories: [...newFileDirectories].sort(),
    limits: nested ? nestedLimits : flatLimits,
    java,
    production: (path: string) =>
      java(path) && path.startsWith(`${roots.production}/`),
    context: (path: string) =>
      java(path) || path === "README.md" || (nested && path === "TASK.md"),
    editable: (path: string) => {
      if (!nested) return java(path);
      if (path === "README.md") return tracked.has(path);
      return (
        java(path) &&
        (tracked.has(path) || newFileDirectories.has(parent(path))) &&
        path.split("/").at(-1)?.toLowerCase() !== "publicchecks.java"
      );
    },
  };
}

export type JavaScope = ReturnType<typeof localJavaScope>;

export function planningPolicies(scope: JavaScope) {
  const { limits } = scope;
  const editable = scope.nested
    ? "Edit existing Java files and add new Java files only in the directories listed in layout.newFileDirectories. Keep desk.Main as the sole composition root. Include edits to the operator instructions in README.md when it exists. Use simple ASCII Java names and preserve PublicChecks.java and TASK.md."
    : "Only src/*.java and test/*.java are editable, with simple ASCII Java filenames and no subdirectories.";
  const tests = scope.nested
    ? `Preserve existing test assertions. The candidate must have a default-package main in ${walletSubmissionTests}. If the file is absent, include that exact path in the plan's editable files.`
    : "Keep existing test assertions and add relevant coverage using Java test mains.";
  const context = scope.nested
    ? "Java files, README.md or TASK.md"
    : "Java files or README.md";
  return `Use up to ${maxTasks} ordered tasks and ${limits.edits} distinct editable paths. ${editable} ${tests} In each task, list up to ${limits.taskContext} existing ${context} in contextFiles when their unchanged contents are necessary to implement it. Choose only from the provided paths and skip files already editable in that task. Use at most ${limits.context} distinct context paths in the plan. Use an empty list when no extra context is needed.`;
}

export function validateJavaPlan(
  candidate: Plan | null,
  files: Files,
  scope: JavaScope,
): Plan | null {
  if (
    !candidate?.acceptanceCriteria.length ||
    !candidate.tests.length ||
    !candidate.tasks.length ||
    candidate.tasks.length > maxTasks
  )
    return null;

  const seen = new Set<string>();
  const paths = new Set<string>();
  const contextPaths = new Set<string>();
  const spellings = new Map(
    Object.keys(files).map((path) => [path.toLowerCase(), path]),
  );
  for (const task of candidate.tasks) {
    if (
      !taskId.test(task.id) ||
      seen.has(task.id) ||
      task.dependsOn.some((id) => !seen.has(id)) ||
      new Set(task.dependsOn).size !== task.dependsOn.length ||
      !task.files.length ||
      new Set(task.files).size !== task.files.length ||
      task.files.some((path) => !scope.editable(path)) ||
      !validTaskContext(task.contextFiles, task.files, files, scope)
    )
      return null;

    seen.add(task.id);
    for (const path of task.files) {
      const folded = path.toLowerCase();
      if (
        scope.nested &&
        spellings.has(folded) &&
        spellings.get(folded) !== path
      )
        return null;
      spellings.set(folded, path);
      paths.add(path);
    }
    for (const path of task.contextFiles) contextPaths.add(path);
  }
  if (
    paths.size > scope.limits.edits ||
    contextPaths.size > scope.limits.context ||
    ![...paths].some(scope.production) ||
    (scope.nested &&
      !Object.hasOwn(files, walletSubmissionTests) &&
      !paths.has(walletSubmissionTests))
  )
    return null;

  return candidate;
}

function validTaskContext(
  context: readonly string[],
  editable: readonly string[],
  files: Files,
  scope: JavaScope,
) {
  return (
    context.length <= scope.limits.taskContext &&
    new Set(context).size === context.length &&
    context.every(
      (path) =>
        scope.context(path) &&
        Object.hasOwn(files, path) &&
        !editable.includes(path),
    )
  );
}

export function sameFiles(expected: Files, actual: Files) {
  const paths = Object.keys(expected);
  return (
    paths.length === Object.keys(actual).length &&
    paths.every((path) => expected[path] === actual[path])
  );
}

export function selectFiles(files: Files, paths: readonly string[]) {
  return Object.fromEntries(paths.map((path) => [path, files[path] ?? null]));
}
