import { same, snapshot } from "../../domain/coordination/identity.js";
import {
  applyFiles,
  changed,
  directory,
  inScope,
  parents,
  requireFiles,
  requireGit,
  safeInventory,
  validateScope,
  type File,
} from "./files.js";
import {
  assertAvailable,
  bindLink,
  observeNamespace,
  observePrimary,
  ownedLink,
  type LocalFeatureAllocation,
  type LocalFeatureBaseline,
  type LocalFeatureBinding,
  type LocalFeatureRoots,
} from "./local-feature-repository.js";
import {
  checkAdditions,
  commitId,
  exactIndex,
  filesAt,
  filesAtCommit,
  inspectCommit,
  stage,
  treeOf,
  writeCommit,
  writeTree,
} from "./objects.js";
import { records, text, type GitSession } from "./repository.js";
import type { CommitSignature } from "./types.js";

export type {
  LocalFeatureAllocation,
  LocalFeatureBaseline,
  LocalFeatureBinding,
  LocalFeatureRoots,
} from "./local-feature-repository.js";

type EditedBytes = Readonly<Record<string, string>>;

export type LocalFeatureCandidate = Readonly<{
  parent: string;
  baseTree: string;
  tree: string;
  paths: readonly string[];
  diff: string;
}>;

export type LocalFeatureCommitIntent = Readonly<{
  binding: LocalFeatureBinding;
  candidate: LocalFeatureCandidate;
  commit: string;
  signature: CommitSignature;
}>;

/** The caller holds the repository and task guards and persists intent before effects. */
export class LocalFeatureGit {
  constructor(
    private readonly git: GitSession,
    private readonly roots: LocalFeatureRoots,
  ) {}

  observePrimary() {
    return observePrimary(this.git, this.roots);
  }

  namespace() {
    return observeNamespace(this.git, this.roots);
  }

  assertAvailable(ref: string, path: string) {
    return assertAvailable(this.git, this.roots, ref, path);
  }

  create(
    baseline: LocalFeatureBaseline,
    ref: string,
    path: string,
    allocation: LocalFeatureAllocation,
  ) {
    requireGit(
      same(this.observePrimary(), baseline),
      "Primary checkout changed after admission",
    );
    const { head, tree } = baseline;
    const files = filesAt(this.git, tree);
    requireGit(
      same(this.assertAvailable(ref, path), allocation),
      "Feature allocation changed before worktree creation",
    );
    this.git.operate([
      "worktree",
      "add",
      "--no-checkout",
      "-b",
      ref.slice("refs/heads/".length),
      path,
      head,
    ]);
    const link = this.git.linked(path, ref);
    requireGit(
      link.head === head,
      "New feature worktree has an unexpected head",
    );
    const initial = bindLink(baseline, link);
    requireFiles(path, new Map(), true);
    applyFiles(path, new Map(), files);
    const current = this.git.linked(path, ref);
    requireGit(
      current.head === head && same(initial, bindLink(baseline, current)),
      "Linked checkout changed during allocation",
    );
    const binding = bindLink(baseline, current, parents(files.keys()));
    requireFiles(path, files, true);
    stage(this.git, current, tree);
    this.observe(binding, head);
    return binding;
  }

  linked(binding: LocalFeatureBinding, expectedHead: string) {
    const link = ownedLink(this.git, this.roots, binding, expectedHead);
    exactIndex(this.git, link, treeOf(this.git, expectedHead));
    return link;
  }

  observe(binding: LocalFeatureBinding, expectedHead: string) {
    const link = ownedLink(this.git, this.roots, binding, expectedHead);
    const { tree, files } = filesAtCommit(this.git, link.head, link);
    requireFiles(binding.path, files, true);
    return snapshot({ head: link.head, tree });
  }

  #candidateFiles(
    binding: LocalFeatureBinding,
    parent: string,
    editedBytes: EditedBytes,
    scope: readonly string[],
  ) {
    validateScope(scope);
    const link = ownedLink(this.git, this.roots, binding, parent);
    const { tree: baseTree, files: before } = filesAtCommit(
      this.git,
      parent,
      link,
    );
    const files = new Map<string, File>(before);
    const edits = Object.entries(editedBytes);
    for (const [path, content] of edits) {
      requireGit(
        inScope(path, scope),
        "Candidate edit is outside the approved scope",
      );
      const bytes = Buffer.from(content);
      requireGit(
        text(bytes) === content && !content.includes("\0"),
        "Candidate edits must contain UTF-8 text",
      );
      files.set(path, { mode: before.get(path)?.mode ?? "100644", bytes });
    }
    const paths = changed(before, files);
    requireGit(
      paths.length > 0 && paths.length === edits.length,
      "Candidate must contain exact changed paths",
    );
    safeInventory(files.keys());
    requireFiles(binding.path, files, true);
    return {
      link,
      baseTree,
      files,
      paths,
      additions: paths.filter((path) => !before.has(path)),
    };
  }

  #scratchRoot() {
    const path = this.roots.privateRoot;
    const item = directory(path);
    requireGit(
      (item.mode & 0o077) === 0,
      "Feature Git scratch root is not private",
    );
    return path;
  }

  #diff(baseTree: string, tree: string, paths: readonly string[]) {
    const names = records(
      this.git.operate([
        "diff-tree",
        "--name-only",
        "-r",
        "-z",
        "--no-renames",
        baseTree,
        tree,
        "--",
      ]).bytes,
    ).sort();
    requireGit(
      same(names, paths),
      "Candidate tree differs from the declared staged delta",
    );
    return text(
      this.git.operate([
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--binary",
        "--full-index",
        "--no-renames",
        baseTree,
        tree,
        "--",
      ]).bytes,
    );
  }

  prepare(
    binding: LocalFeatureBinding,
    parent: string,
    editedBytes: EditedBytes,
    scope: readonly string[],
  ): LocalFeatureCandidate {
    const { link, baseTree, files, paths, additions } = this.#candidateFiles(
      binding,
      parent,
      editedBytes,
      scope,
    );
    const scratch = this.#scratchRoot();
    checkAdditions(this.git, link, scratch, files, additions);
    const tree = writeTree(this.git, scratch, files, baseTree);
    requireGit(
      changed(files, filesAt(this.git, tree)).length === 0,
      "Candidate index did not produce the exact approved inventory",
    );
    return snapshot({
      parent,
      baseTree,
      tree,
      paths,
      diff: this.#diff(baseTree, tree, paths),
    });
  }

  intent(
    binding: LocalFeatureBinding,
    candidate: LocalFeatureCandidate,
    signature: CommitSignature,
  ): LocalFeatureCommitIntent {
    const link = this.linked(binding, candidate.parent);
    requireGit(
      treeOf(this.git, link.head) === candidate.baseTree &&
        this.#diff(candidate.baseTree, candidate.tree, candidate.paths) ===
          candidate.diff,
      "Reviewed candidate differs from the exact Git tree",
    );
    requireFiles(binding.path, filesAt(this.git, candidate.tree), true);
    const commit = commitId(
      this.git,
      candidate.tree,
      [candidate.parent],
      signature,
    );
    return snapshot({ binding, candidate, commit, signature });
  }

  #verifyCommitId(intent: LocalFeatureCommitIntent) {
    const { candidate, signature, commit } = intent;
    requireGit(
      commitId(this.git, candidate.tree, [candidate.parent], signature) ===
        commit,
      "Exact commit does not match its saved intent",
    );
  }

  commit(
    intent: LocalFeatureCommitIntent,
    editedBytes: EditedBytes,
    scope: readonly string[],
  ) {
    const { binding, candidate, commit, signature } = intent;
    this.#verifyCommitId(intent);
    const { parent, tree } = candidate;
    const { baseTree, files, paths, additions } = this.#candidateFiles(
      binding,
      parent,
      editedBytes,
      scope,
    );
    requireGit(
      candidate.baseTree === baseTree &&
        same(paths, candidate.paths) &&
        changed(files, filesAt(this.git, tree)).length === 0 &&
        this.#diff(baseTree, tree, paths) === candidate.diff,
      "Workspace changed after candidate review",
    );
    checkAdditions(
      this.git,
      this.linked(binding, parent),
      this.#scratchRoot(),
      files,
      additions,
    );
    writeCommit(this.git, {
      signature,
      update: {
        ref: binding.ref,
        commit,
        tree,
        parents: [parent],
        mainTip: null,
      },
    });

    const link = this.linked(binding, parent);
    requireFiles(binding.path, files, true);
    stage(this.git, link, tree);
    const current = ownedLink(this.git, this.roots, binding, parent);
    exactIndex(this.git, current, tree);
    requireFiles(binding.path, files, true);
    // The branch changes only after the linked checkout and index hold the
    // approved tree. An interrupted or rejected CAS leaves them for inspection.
    this.git.operate(
      ["update-ref", "--no-deref", binding.ref, commit, parent],
      {
        context: current,
      },
    );
    return this.observeCommit(intent);
  }

  observeCommit(intent: LocalFeatureCommitIntent) {
    this.#verifyCommitId(intent);
    const { binding, candidate, commit } = intent;
    const actual = inspectCommit(this.git, commit);
    requireGit(
      actual.tree === candidate.tree &&
        same(actual.parents, [candidate.parent]),
      "Observed commit is not the exact direct child",
    );
    const observed = this.observe(binding, commit);
    requireGit(
      observed.tree === candidate.tree,
      "Observed feature tree differs from intent",
    );
    return observed;
  }
}

export function featurePatch(git: GitSession, start: string, head: string) {
  const trees = [treeOf(git, start), treeOf(git, head)];
  const options = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    ...trees,
    "--",
  ];
  const patch = git.operate([
    "diff",
    "--binary",
    "--full-index",
    ...options,
  ]).bytes;
  requireGit(
    patch.length <= 64 * 1024,
    "Cumulative patch exceeds the local limit.",
  );
  return {
    patch: text(patch),
    changed: records(
      git.operate(["diff", "--name-only", "-z", ...options]).bytes,
    ),
  };
}
