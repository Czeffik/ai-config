import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { same, snapshot } from "../../domain/coordination/identity.js";
import {
  directory,
  identity,
  readRegular,
  requireFiles,
  requireGit,
  stat,
} from "./files.js";
import { filesAtCommit, inspectCommit } from "./objects.js";
import { gitRef, oid, text, type GitSession, type Link } from "./repository.js";

const main = "refs/heads/main";
const heads = "refs/heads/";

export type LocalFeatureRoots = Readonly<{
  repository: string;
  common: string;
  privateRoot: string;
}>;

type DirectoryBinding = Readonly<{
  path: string;
  physical: ReturnType<typeof identity>;
}>;
type Ancestors = readonly DirectoryBinding[];

export type LocalFeatureBaseline = Readonly<{
  repository: string;
  common: string;
  ref: typeof main;
  head: string;
  tree: string;
  indexDigest: string;
  physical: Ancestors;
}>;

export type LocalFeatureAllocation = Readonly<{
  ref: string;
  path: string;
  ancestors: Ancestors;
}>;

export type LocalFeatureBinding = Readonly<{
  baseline: LocalFeatureBaseline;
  ref: string;
  path: string;
  physical: ReturnType<typeof linkedIdentity>;
  directories: Ancestors;
}>;

function ancestors(path: string): Ancestors {
  const result: DirectoryBinding[] = [];
  for (;;) {
    const { dev, ino, birthtimeMs } = directory(path);
    result.push({ path, physical: { dev, ino, birthtime: birthtimeMs } });
    const parent = dirname(path);
    if (parent === path) return result;
    path = parent;
  }
}

function verifyAncestors(expected: Ancestors) {
  requireGit(
    expected[0] && same(ancestors(expected[0].path), expected),
    "Git directory or one of its ancestors was replaced",
  );
}

function primaryContext(roots: LocalFeatureRoots) {
  return { gitDir: roots.common, workTree: roots.repository };
}

export function observePrimary(
  git: GitSession,
  roots: LocalFeatureRoots,
): LocalFeatureBaseline {
  requireGit(
    roots.common === join(roots.repository, ".git"),
    "A primary Git checkout is required",
  );
  const physical = ancestors(roots.common);
  const context = primaryContext(roots);
  for (const name of [
    "MERGE_HEAD",
    "MERGE_MSG",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "REBASE_HEAD",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "BISECT_LOG",
    "BISECT_START",
    "index.lock",
    "HEAD.lock",
    "packed-refs.lock",
    "refs/heads/main.lock",
  ]) {
    requireGit(
      !stat(join(roots.common, name)),
      "Unresolved primary Git operation",
    );
  }
  const head = git.ref(main);
  const branch = text(
    git.operate(["symbolic-ref", "--quiet", "--no-recurse", "HEAD"], {
      context,
      statuses: [0, 1],
    }).bytes,
  );
  requireGit(
    head && branch === `${main}\n`,
    "The primary checkout must be on direct local main",
  );
  const view = git
    .worktrees()
    .filter((entry) => entry.path === roots.repository || entry.ref === main);
  requireGit(
    view.length === 1 &&
      view[0]?.path === roots.repository &&
      view[0].ref === main &&
      view[0].head === head &&
      !view[0].locked,
    "Primary Git registration or HEAD is ambiguous",
  );
  const index = join(roots.common, "index");
  const indexBytes = readRegular(index).bytes;
  const link: Link = { ...context, head, ref: main, locked: false };
  const { tree, files } = filesAtCommit(git, head, link);
  requireGit(
    inspectCommit(git, head).tree === tree,
    "Primary HEAD must be an exact commit",
  );
  requireFiles(roots.repository, files, true);
  verifyAncestors(physical);
  requireGit(
    readRegular(index).bytes.equals(indexBytes),
    "Primary Git index changed during observation",
  );
  return snapshot({
    repository: roots.repository,
    common: roots.common,
    ref: main,
    head,
    tree,
    indexDigest: createHash("sha256").update(indexBytes).digest("hex"),
    physical,
  });
}

function folded(value: string) {
  return value.normalize("NFC").toLowerCase();
}

function collision(a: string, b: string, separator: string) {
  const first = folded(a);
  const second = folded(b);
  return (
    first === second ||
    first.startsWith(second + separator) ||
    second.startsWith(first + separator)
  );
}

function duplicateFolded(values: readonly string[]) {
  return new Set(values.map(folded)).size !== values.length;
}

function looseRefs(common: string) {
  const refs: string[] = [];
  let locked = false;
  function collect(path: string, prefix: string) {
    if (!stat(path)) return;
    directory(path);
    for (const name of readdirSync(path)) {
      const entry = join(path, name);
      if (name.endsWith(".lock")) locked = true;
      else if (stat(entry)?.isDirectory()) collect(entry, `${prefix}${name}/`);
      else {
        readRegular(entry);
        refs.push(prefix + name);
      }
    }
  }
  collect(join(common, "refs", "heads"), heads);
  return { refs, locked };
}

export function observeNamespace(git: GitSession, roots: LocalFeatureRoots) {
  directory(roots.common);
  const listed = git.operate(["for-each-ref", "--format=%(refname)", heads]);
  const direct = text(listed.bytes).split("\n").filter(Boolean);
  const loose = looseRefs(roots.common);
  // Git's enumeration omits dangling symbolic refs. The loose inventory still
  // reserves their filesystem names, including their spelling.
  const refs = [...new Set([...direct, ...loose.refs])].sort();
  const registered = git.worktrees().map(({ path, ref }) => ({
    path,
    ref: ref ?? null,
  }));
  const registeredRefs = registered.flatMap(({ ref }) =>
    ref === null ? [] : [ref],
  );
  return {
    refs,
    registered,
    ambiguous:
      loose.locked ||
      listed.diagnostics.length > 0 ||
      duplicateFolded(refs) ||
      duplicateFolded(registered.map(({ path }) => path)) ||
      duplicateFolded(registeredRefs),
  };
}

function requireFreeRefPath(common: string, ref: string) {
  const parts = ref.split("/");
  let parent = common;
  for (const [index, part] of parts.entries()) {
    const names = readdirSync(parent).filter(
      (name) => folded(name) === folded(part),
    );
    if (names.length === 0) return;
    const path = join(parent, part);
    requireGit(
      names.length === 1 &&
        names[0] === part &&
        index < parts.length - 1 &&
        stat(path)?.isDirectory(),
      "Feature ref path is occupied or ambiguous",
    );
    directory(path);
    parent = path;
  }
}

function refPathConflict(ref: string, existing: string) {
  if (collision(ref, existing, "/")) return true;
  const requested = ref.split("/");
  const observed = existing.split("/");
  for (const [index, part] of requested.entries()) {
    const other = observed[index];
    if (other === undefined || folded(part) !== folded(other)) return false;
    if (part !== other) return true;
  }
  return false;
}

export function assertAvailable(
  git: GitSession,
  roots: LocalFeatureRoots,
  ref: string,
  path: string,
): LocalFeatureAllocation {
  gitRef(ref);
  requireGit(
    ref.startsWith(`${heads}ai-runner/`),
    "Feature ref is outside the local runner namespace",
  );
  git.verifyOwnedPath(path);
  const physical = ancestors(dirname(path));
  const namespace = observeNamespace(git, roots);
  requireGit(
    !namespace.ambiguous &&
      namespace.refs.every((entry) => !refPathConflict(ref, entry)) &&
      namespace.registered.every(
        (entry) =>
          !collision(path, entry.path, sep) &&
          (entry.ref === null || !refPathConflict(ref, entry.ref)),
      ) &&
      readdirSync(dirname(path)).every(
        (name) => folded(join(dirname(path), name)) !== folded(path),
      ),
    "Feature ref or worktree path is occupied or ambiguous",
  );
  requireFreeRefPath(roots.common, ref);
  git.ensurePathAvailable(path, ref);
  verifyAncestors(physical);
  return snapshot({ ref, path, ancestors: physical });
}

function linkedIdentity(link: Link) {
  return {
    worktree: ancestors(link.workTree),
    pointer: identity(join(link.workTree, ".git")),
    admin: ancestors(link.gitDir),
  };
}

export function bindLink(
  baseline: LocalFeatureBaseline,
  link: Link,
  dirs: Iterable<string> = [],
): LocalFeatureBinding {
  return snapshot({
    baseline,
    ref: link.ref,
    path: link.workTree,
    physical: linkedIdentity(link),
    directories: [...dirs].map((dir) => {
      const path = join(link.workTree, dir);
      directory(path);
      return { path, physical: identity(path) };
    }),
  });
}

export function ownedLink(
  git: GitSession,
  roots: LocalFeatureRoots,
  binding: LocalFeatureBinding,
  expectedHead: string,
) {
  gitRef(binding.ref);
  git.verifyOwnedPath(binding.path);
  requireGit(
    binding.baseline.repository === roots.repository &&
      binding.baseline.common === roots.common &&
      binding.baseline.physical[0]?.path === roots.common,
    "Feature worktree belongs to another repository",
  );
  verifyAncestors(binding.baseline.physical);
  const link = git.linked(binding.path, binding.ref);
  requireGit(
    same(binding.physical, linkedIdentity(link)),
    "Owned worktree, Git pointer or admin directory was replaced",
  );
  requireGit(
    link.head === oid(expectedHead),
    "Feature worktree parent or ref changed",
  );
  for (const entry of binding.directories) {
    directory(entry.path);
    requireGit(
      same(identity(entry.path), entry.physical),
      "Owned source directory was replaced",
    );
  }
  readRegular(join(link.gitDir, "index"));
  return link;
}
