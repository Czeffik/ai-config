import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { emptyPrivateView, type PrivateView } from "./private-view.js";
import type { RefUpdate } from "../../domain/coordination/effects.js";
import {
  holdsCustody,
  same,
  sameOwner,
  snapshot,
  type Worktree,
} from "../../domain/coordination/identity.js";
import {
  applyFiles,
  changed,
  identity,
  inScope,
  parents,
  readRegular,
  requireFiles,
  requireGit,
  scan,
  stat,
  validateScope,
  type File,
} from "./files.js";
import {
  checkAdditions,
  commitId,
  exactIndex,
  filesAt,
  inspectCommit,
  indexMatches,
  stage,
  treeOf,
  writeCommit,
  writeTree,
} from "./objects.js";
import { GitSession, gitRef, oid, type Link } from "./repository.js";
import type {
  Candidate,
  CommitSignature,
  GitIntent,
  IntegratedReceipt,
  IntegrationRenewal,
  LocalGitOptions,
  PreparedCommit,
  Projection,
  TargetSyncUpdate,
  TaskHead,
  WorktreeRole,
} from "./types.js";

export type {
  Candidate,
  CommitSignature,
  GitAuthority,
  GitIntent,
  IntegratedReceipt,
  IntegrationRenewal,
  LocalGitOptions,
  PreparedCommit,
  Projection,
  RemovalCompletion,
  TargetSyncUpdate,
  TaskHead,
} from "./types.js";

type Binding = Readonly<{
  worktree: Worktree;
  role: WorktreeRole;
  identity: ReturnType<typeof physicalIdentity>;
}>;

type CleanupIntent = Extract<GitIntent, { kind: "snapshot" | "remove" }>;
type WorkerSnapshot = CleanupIntent & { readonly kind: "snapshot" };
type Removal = CleanupIntent & { readonly kind: "remove" };
function refResult<U extends RefUpdate>(update: U) {
  return snapshot({
    kind: "ref-updated" as const,
    update,
    clean: true as const,
  });
}

function integrationIdentity(worktree: Worktree) {
  return [
    worktree.repository,
    worktree.runId,
    worktree.id,
    worktree.claimId,
    worktree.generation,
    worktree.attemptId,
    worktree.path,
    worktree.ref,
    worktree.access,
  ] as const;
}

function physicalIdentity(link: Link) {
  return {
    path: identity(link.workTree),
    pointer: identity(join(link.workTree, ".git")),
    admin: identity(link.gitDir),
  };
}

function snapshotSignature(receipt: IntegratedReceipt): CommitSignature {
  return {
    name: "ai-runner",
    email: "worker-snapshot@ai-runner.invalid",
    timestamp: 0,
    message: `Worker snapshot for integrated commit ${receipt.update.commit}`,
  };
}

export class LocalGit {
  readonly #options: LocalGitOptions;
  constructor(options: LocalGitOptions) {
    requireGit(
      isAbsolute(options.executable),
      "A trusted absolute Git executable is required",
    );
    this.#options = Object.freeze({
      ...options,
      executable: realpathSync(options.executable),
    });
  }

  #session() {
    return new GitSession(this.#options);
  }

  #marker(
    category: "binding" | "integration" | "projection",
    key: readonly (string | number)[],
  ) {
    const name = createHash("sha256").update(JSON.stringify(key)).digest("hex");
    return join(this.#options.privateRoot, `${category}-${name}.json`);
  }

  #bindingPath(worktree: Worktree, role: WorktreeRole) {
    if (role === "integration")
      return this.#marker("integration", integrationIdentity(worktree));
    return this.#marker("binding", [
      worktree.repository,
      worktree.runId,
      worktree.planRef,
      worktree.id,
      worktree.claimId,
      worktree.generation,
      worktree.path,
      worktree.ref,
    ]);
  }

  #read<T>(path: string): T {
    return JSON.parse(readRegular(path).bytes.toString("utf8")) as T;
  }

  #save(path: string, value: unknown) {
    writeFileSync(path, JSON.stringify(value), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
  }

  #validateClaim(git: GitSession, worktree: Worktree, role: WorktreeRole) {
    git.verifyOwnedPath(worktree.path);
    gitRef(worktree.ref);
    oid(worktree.head);
    requireGit(
      worktree.repository === this.#options.repository &&
        worktree.access === "write" &&
        Number.isSafeInteger(worktree.generation) &&
        worktree.generation > 0 &&
        [
          worktree.id,
          worktree.claimId,
          worktree.attemptId,
          worktree.runId,
          worktree.planRef,
        ].every((id) => id.trim().length > 0) &&
        (role === "integration" ||
          worktree.ref.startsWith("refs/heads/codex/")),
      "Git worktree claim is invalid",
    );
  }

  #custody(
    worktree: Worktree,
    states: readonly ("pending" | "linked")[],
    allowUnclaimed = false,
  ) {
    const custody = this.#options.authority.custody(worktree);
    requireGit(
      (allowUnclaimed && custody.path === null && custody.ref === null) ||
        states.some((state) =>
          holdsCustody(
            custody,
            worktree,
            this.#options.gitCommonDirectory,
            state,
          ),
        ),
      "Git path and ref custody are unverified",
    );
  }

  #use(worktree: Worktree, expected: "inactive" | "exited") {
    const use = this.#options.authority.use(worktree);
    requireGit(
      use === "exited" || (expected === "inactive" && use === "idle"),
      "Git worktree use or process exit is unverified",
    );
  }

  #binding(worktree: Worktree, role: WorktreeRole) {
    const binding = this.#read<Binding>(this.#bindingPath(worktree, role));
    requireGit(
      binding.role === role &&
        (role === "integration"
          ? same(
              integrationIdentity(binding.worktree),
              integrationIdentity(worktree),
            )
          : same(binding.worktree, worktree)),
      "Worktree binding belongs to a different claim",
    );
    return binding;
  }

  #link(
    git: GitSession,
    worktree: Worktree,
    role: WorktreeRole,
    expected?: string,
    custody: readonly ("pending" | "linked")[] = ["linked"],
  ) {
    this.#validateClaim(git, worktree, role);
    this.#custody(worktree, custody);
    const binding = this.#binding(worktree, role);
    const link = git.linked(worktree.path, worktree.ref);
    requireGit(
      same(binding.identity, physicalIdentity(link)),
      "Owned worktree or its admin directory was replaced",
    );
    requireGit(
      expected === undefined || link.head === expected,
      "Worktree parent is stale",
    );
    return link;
  }

  async #record(intent: GitIntent) {
    requireGit(intent.id.trim(), "Git intent identity is required");
    const immutable = snapshot(intent);
    requireGit(
      (await this.#options.authority.record(immutable)) === "recorded" &&
        same(this.#options.authority.intent(intent.id), immutable),
      "Git intent could not be durably reserved",
    );
  }

  observeCreation(worktree: Worktree, role: WorktreeRole) {
    const git = this.#session();
    this.#validateClaim(git, worktree, role);
    this.#custody(worktree, ["pending"], true);
    this.#use(worktree, "inactive");
    git.ensurePathAvailable(worktree.path, worktree.ref);
    requireGit(
      !stat(this.#bindingPath(worktree, role)),
      "Worktree claim is already materialized",
    );
    return snapshot({ kind: "absent" as const, canonicalPath: worktree.path });
  }

  async create(id: string, worktree: Worktree, role: WorktreeRole) {
    worktree = snapshot(worktree);
    const before = this.#session();
    this.#validateClaim(before, worktree, role);
    this.#custody(worktree, ["pending"]);
    this.#use(worktree, "inactive");
    before.ensurePathAvailable(worktree.path, worktree.ref);
    filesAt(before, treeOf(before, worktree.head));
    requireGit(
      !stat(this.#bindingPath(worktree, role)),
      "Worktree claim is already materialized",
    );
    await this.#record(
      role === "worker"
        ? { id, kind: "create", worktree, role }
        : { id, kind: "create-integration", worktree, role },
    );

    const git = this.#session();
    this.#validateClaim(git, worktree, role);
    this.#custody(worktree, ["pending", "linked"]);
    this.#use(worktree, "inactive");
    git.ensurePathAvailable(worktree.path, worktree.ref);
    const tree = treeOf(git, worktree.head);
    const files = filesAt(git, tree);
    git.operate([
      "worktree",
      "add",
      "--no-checkout",
      "-b",
      worktree.ref.slice("refs/heads/".length),
      worktree.path,
      worktree.head,
    ]);
    const link = git.linked(worktree.path, worktree.ref);
    requireGit(
      link.head === worktree.head,
      "New worktree has an unexpected head",
    );
    requireFiles(worktree.path, new Map(), true);
    applyFiles(worktree.path, new Map(), files);
    stage(git, link, tree);
    requireFiles(worktree.path, files, true);
    this.#save(this.#bindingPath(worktree, role), {
      worktree,
      role,
      identity: physicalIdentity(link),
    });
    return snapshot({
      kind:
        role === "worker"
          ? ("worktree-created" as const)
          : ("integration-created" as const),
      worktree,
    });
  }

  /**
   * The scope is a verified restriction of the approved domain scope. Accepts
   * literal files and slash-terminated directory prefixes. Composition checks
   * the resulting paths against the approved domain patterns before reservation.
   */
  project(
    worktree: Worktree,
    scope: readonly string[],
    managed?: PrivateView,
  ): Projection {
    validateScope(scope);
    const git = this.#session();
    const link = this.#link(git, worktree, "worker", worktree.head);
    this.#use(worktree, "inactive");
    const baseTree = treeOf(git, link.head);
    const files = filesAt(git, baseTree);
    exactIndex(git, link, baseTree);
    requireFiles(worktree.path, files, true);
    const path = managed
      ? this.#managedProjection(managed)
      : mkdtempSync(join(this.#options.privateRoot, "projection-"));
    const projection = snapshot({ worktree, path, scope, baseTree });
    const allowed = new Map(
      [...files].filter(([file]) => inScope(file, scope)),
    );
    applyFiles(path, new Map(), allowed);
    this.#save(this.#projectionMarker(path), {
      projection,
      identity: identity(path),
    });
    return projection;
  }

  #managedProjection(view: PrivateView) {
    const path = join(
      emptyPrivateView(view, this.#options.privateRoot, "projection"),
      "view",
    );
    mkdirSync(path, { mode: 0o700 });
    return path;
  }

  #projectionMarker(path: string) {
    if (dirname(path) === this.#options.privateRoot)
      return this.#marker("projection", [path]);
    requireGit(
      basename(path) === "view" &&
        dirname(dirname(path)) === this.#options.privateRoot &&
        basename(dirname(path)).startsWith("projection-"),
      "Projection is outside its private root",
    );
    return join(dirname(path), "projection.json");
  }

  collect(
    projection: Projection,
    declaredChanges: readonly string[],
  ): Candidate {
    const git = this.#session();
    const { worktree, scope, path, baseTree } = projection;
    validateScope(scope);
    const registration = this.#read<{
      projection: Projection;
      identity: ReturnType<typeof identity>;
    }>(this.#projectionMarker(path));
    requireGit(
      same(registration.projection, projection) &&
        same(registration.identity, identity(path)),
      "Projection has stale ownership",
    );
    const link = this.#link(git, worktree, "worker", worktree.head);
    this.#use(worktree, "exited");
    requireGit(
      baseTree === treeOf(git, link.head),
      "Projection baseline is stale",
    );
    const before = filesAt(git, baseTree);
    exactIndex(git, link, baseTree);
    requireFiles(worktree.path, before, true);

    const projected = new Map(
      [...before].filter(([file]) => inScope(file, scope)),
    );
    const returned = scan(path);
    const expectedDirectories = parents([
      ...projected.keys(),
      ...returned.files.keys(),
    ]);
    requireGit(
      [...returned.directories].every((dir) => expectedDirectories.has(dir)),
      "Projection contains undeclared directories",
    );
    const changes = changed(projected, returned.files);
    requireGit(
      changes.length > 0 &&
        changes.every((file) => inScope(file, scope)) &&
        same(changes, [...declaredChanges].sort()),
      "Candidate paths differ from the declared, approved Git scope",
    );
    const files = new Map(before);
    for (const file of changes) {
      const replacement = returned.files.get(file);
      if (replacement) files.set(file, replacement);
      else files.delete(file);
    }
    checkAdditions(
      git,
      link,
      this.#options.privateRoot,
      files,
      changes.filter((file) => !before.has(file)),
    );
    const tree = writeTree(git, this.#options.privateRoot, files, baseTree);
    this.#use(worktree, "exited");
    requireFiles(worktree.path, before, true);
    applyFiles(worktree.path, before, files);
    requireFiles(worktree.path, files, true);
    return snapshot({ worktree, baseTree, tree, scope, changes });
  }

  materialize(tree: string, managed?: PrivateView): string {
    const git = this.#session();
    const files = filesAt(git, tree);
    const path = managed
      ? emptyPrivateView(managed, this.#options.privateRoot, "candidate")
      : mkdtempSync(join(this.#options.privateRoot, "candidate-"));
    applyFiles(path, new Map(), files);
    requireFiles(path, files, false);
    return path;
  }

  #candidate(git: GitSession, candidate: Candidate) {
    const { worktree, baseTree, tree, scope } = candidate;
    const link = this.#link(git, worktree, "worker", worktree.head);
    this.#use(worktree, "exited");
    validateScope(scope);
    requireGit(
      treeOf(git, link.head) === baseTree,
      "Worker candidate has a stale base tree",
    );
    exactIndex(git, link, baseTree);
    const before = filesAt(git, baseTree);
    const files = filesAt(git, tree);
    const paths = changed(before, files);
    requireGit(
      paths.length > 0 &&
        same(paths, candidate.changes) &&
        paths.every((path) => inScope(path, scope)),
      "Candidate tree no longer matches approved paths",
    );
    requireFiles(worktree.path, files, true);
    return { link, files, before };
  }

  observeCandidate(candidate: Candidate) {
    this.#candidate(this.#session(), candidate);
    return snapshot({
      kind: "linked" as const,
      worktree: candidate.worktree,
      canonicalPath: candidate.worktree.path,
      gitCommonDirectory: this.#options.gitCommonDirectory,
      worker: "stopped" as const,
      dirtyPaths: candidate.changes,
      unsafePaths: [],
    });
  }

  #observeTask(git: GitSession, integration: Worktree): TaskHead {
    const link = this.#link(git, integration, "integration");
    this.#use(integration, "inactive");
    const tree = treeOf(git, link.head);
    exactIndex(git, link, tree);
    requireFiles(integration.path, filesAt(git, tree), true);
    return snapshot({ ref: link.ref, head: link.head, tree });
  }

  observeTask(integration: Worktree): TaskHead {
    return this.#observeTask(this.#session(), integration);
  }

  /** Move only the plan's authority for the existing integration checkout. */
  async renewIntegration(
    id: string,
    previous: Worktree,
    next: Worktree,
    observed: TaskHead,
  ) {
    const intent = snapshot({
      kind: "renew-integration" as const,
      id,
      previous,
      next,
      observed,
    });
    const git = this.#session();
    this.#checkRenewal(git, intent);
    requireGit(
      same(this.#observeTask(git, intent.previous), intent.observed),
      "Integration baseline changed before renewal",
    );
    await this.#record(intent);
    return this.#observeRenewal(this.#session(), intent);
  }

  #checkRenewal(git: GitSession, intent: IntegrationRenewal) {
    const { previous, next, observed } = intent;
    this.#validateClaim(git, previous, "integration");
    this.#validateClaim(git, next, "integration");
    requireGit(
      previous.planRef !== next.planRef &&
        same(integrationIdentity(previous), integrationIdentity(next)) &&
        next.ref === observed.ref &&
        next.head === observed.head,
      "Integration renewal must keep the same owned checkout and exact baseline",
    );
  }

  #observeRenewal(git: GitSession, intent: IntegrationRenewal) {
    this.#checkRenewal(git, intent);
    const current = this.#observeTask(git, intent.next);
    requireGit(
      same(current, intent.observed),
      "Integration baseline changed during renewal",
    );
    return current;
  }

  #advanceFacts(git: GitSession, integration: Worktree, candidate: Candidate) {
    requireGit(
      sameOwner(integration, candidate.worktree) &&
        integration.ref !== candidate.worktree.ref,
      "Candidate and integration worktree belong to different runs",
    );
    const link = this.#link(
      git,
      integration,
      "integration",
      candidate.worktree.head,
    );
    this.#use(integration, "inactive");
    const result = this.#candidate(git, candidate);
    requireGit(
      treeOf(git, link.head) === candidate.baseTree,
      "Task worktree has a stale parent tree",
    );
    exactIndex(git, link, candidate.baseTree);
    requireFiles(integration.path, result.before, true);
    return { link, before: result.before, files: result.files };
  }

  prepare(
    integration: Worktree,
    candidate: Candidate,
    signature: CommitSignature,
  ): PreparedCommit {
    const git = this.#session();
    const { link } = this.#advanceFacts(git, integration, candidate);
    const parents = [link.head] as const;
    return snapshot({
      update: {
        ref: integration.ref,
        commit: commitId(git, candidate.tree, parents, signature),
        tree: candidate.tree,
        parents,
        mainTip: null,
      },
      signature,
    });
  }

  /**
   * Separate target-sync contract for the later adapter. The first parent
   * is the exact current task ref and the second is the pinned local main tip.
   * Planning the object performs no ref change or merge.
   */
  prepareTargetSync(
    integration: Worktree,
    pin: Readonly<{
      taskRef: string;
      taskHead: string;
      mainRef: "refs/heads/main";
      mainTip: string;
      tree: string;
    }>,
    signature: CommitSignature,
  ): PreparedCommit<TargetSyncUpdate> {
    const git = this.#session();
    requireGit(
      pin.taskRef === integration.ref &&
        pin.mainRef === "refs/heads/main" &&
        pin.taskHead !== pin.mainTip &&
        git.ref(pin.mainRef) === pin.mainTip,
      "Pinned task and local main inputs are stale",
    );
    const link = this.#link(git, integration, "integration", pin.taskHead);
    this.#use(integration, "inactive");
    const currentTree = treeOf(git, pin.taskHead);
    exactIndex(git, link, currentTree);
    requireFiles(integration.path, filesAt(git, currentTree), true);
    filesAt(git, pin.tree);
    const parents = [pin.taskHead, pin.mainTip] as const;
    return snapshot({
      update: {
        ref: pin.taskRef,
        commit: commitId(git, pin.tree, parents, signature),
        tree: pin.tree,
        parents,
        mainTip: pin.mainTip,
      },
      signature,
    });
  }

  #observeCommit<U extends RefUpdate>(
    git: GitSession,
    integration: Worktree,
    update: U,
  ) {
    requireGit(
      integration.ref === update.ref,
      "Commit intent targets a different ref",
    );
    const link = this.#link(git, integration, "integration", update.commit);
    this.#use(integration, "inactive");
    const observed = inspectCommit(git, link.head);
    requireGit(
      observed.tree === update.tree && same(observed.parents, update.parents),
      "Git commit tree or parents differ from the durable intent",
    );
    exactIndex(git, link, update.tree);
    requireFiles(integration.path, filesAt(git, update.tree), true);
    return refResult(update);
  }

  #update(
    git: GitSession,
    link: Link,
    before: ReadonlyMap<string, File>,
    files: ReadonlyMap<string, File>,
    prepared: PreparedCommit<RefUpdate>,
  ) {
    const { update } = prepared;
    requireGit(
      update.ref === link.ref && link.head === update.parents[0],
      "Git ref or parent is stale",
    );
    const observedIdentity = physicalIdentity(link);
    requireFiles(link.workTree, before, true);
    writeCommit(git, prepared);
    applyFiles(link.workTree, before, files);
    stage(git, link, update.tree);
    requireFiles(link.workTree, files, true);
    const current = git.linked(link.workTree, link.ref);
    requireGit(
      current.gitDir === link.gitDir &&
        current.head === link.head &&
        same(observedIdentity, physicalIdentity(current)),
      "Task or worker ref changed during preparation",
    );
    // Its checked-out worktree and index already hold the exact target tree.
    // The local ref CAS is the final step and addresses only the observed ref.
    git.operate(
      ["update-ref", "--no-deref", update.ref, update.commit, link.head],
      { context: link },
    );
  }

  async advance(
    id: string,
    integration: Worktree,
    candidate: Candidate,
    prepared: PreparedCommit,
  ) {
    integration = snapshot(integration);
    candidate = snapshot(candidate);
    prepared = snapshot(prepared);
    requireGit(
      same(this.prepare(integration, candidate, prepared.signature), prepared),
      "Prepared commit or parent differs from the exact candidate",
    );
    await this.#record({
      id,
      kind: "advance",
      integration,
      candidate,
      update: prepared.update,
    });

    const git = this.#session();
    const { link, before, files } = this.#advanceFacts(
      git,
      integration,
      candidate,
    );
    this.#update(git, link, before, files, prepared);
    return this.#observeCommit(git, integration, prepared.update);
  }

  #receipt(worktree: Worktree, id: string) {
    const authority = this.#options.authority;
    const receipt = authority.integration(id);
    const intent = receipt && authority.intent(receipt.intentId);
    requireGit(
      receipt &&
        receipt.id === id &&
        intent?.kind === "advance" &&
        same(receipt.worktree, worktree) &&
        same(intent.candidate.worktree, worktree) &&
        same(receipt.integration, intent.integration) &&
        same(receipt.update, intent.update) &&
        sameOwner(receipt.integration, worktree) &&
        receipt.update.ref === receipt.integration.ref &&
        receipt.update.parents.length === 1 &&
        receipt.update.parents[0] === worktree.head &&
        receipt.update.mainTip === null,
      "Integrated worker receipt is unverified",
    );
    return snapshot(receipt);
  }

  #descends(git: GitSession, head: string, ancestor: string) {
    return (
      git.operate(["merge-base", "--is-ancestor", ancestor, head], {
        statuses: [0, 1],
      }).status === 0
    );
  }

  #integrated(git: GitSession, receipt: IntegratedReceipt) {
    const { update } = receipt;
    const commit = inspectCommit(git, update.commit);
    requireGit(
      commit.tree === update.tree && same(commit.parents, update.parents),
      "Integrated commit differs from the exact intent",
    );

    const { authority, gitCommonDirectory } = this.#options;
    let integration = receipt.integration;
    let baseline = update.commit;
    const visited = new Set([integration.planRef]);

    // Old custody proves the receipt's owner, while the recorded renewal
    // chain identifies the same checkout under its current approved owner.
    while (
      !holdsCustody(
        authority.custody(integration),
        integration,
        gitCommonDirectory,
        "linked",
      )
    ) {
      const id = authority.cleanupSuccessor(integration);
      const renewal = id && authority.intent(id);
      requireGit(
        renewal &&
          renewal.kind === "renew-integration" &&
          renewal.id === id &&
          same(renewal.previous, integration) &&
          !visited.has(renewal.next.planRef),
        "Integration custody succession is unverified",
      );
      this.#checkRenewal(git, renewal);
      requireGit(
        treeOf(git, renewal.observed.head) === renewal.observed.tree &&
          this.#descends(git, renewal.observed.head, baseline),
        "Integration renewal baseline does not retain the exact incorporated history",
      );
      baseline = renewal.observed.head;
      integration = renewal.next;
      visited.add(integration.planRef);
    }

    const task = this.#link(git, integration, "integration");
    requireGit(
      this.#descends(git, task.head, baseline),
      "Integrated commit is unavailable on the exact task ref",
    );
  }

  #removed(git: GitSession, worktree: Worktree) {
    return (
      !stat(worktree.path) &&
      !git.ref(worktree.ref) &&
      git
        .worktrees()
        .every(
          (entry) => entry.path !== worktree.path && entry.ref !== worktree.ref,
        )
    );
  }

  #cleanupPlan(git: GitSession, worktree: Worktree, receiptId: string) {
    const receipt = this.#receipt(worktree, receiptId);
    this.#validateClaim(git, worktree, "worker");
    this.#integrated(git, receipt);
    requireGit(
      worktree.ref !== receipt.integration.ref,
      "Task ref cannot be removed",
    );
    const commit = commitId(
      git,
      receipt.update.tree,
      [worktree.head],
      snapshotSignature(receipt),
    );
    return { worktree, receipt, snapshot: commit };
  }

  #verifySnapshot(
    git: GitSession,
    plan: Pick<CleanupIntent, "worktree" | "receipt" | "snapshot">,
  ) {
    const { worktree, receipt } = plan;
    this.#use(worktree, "exited");
    const link = this.#link(git, worktree, "worker", plan.snapshot);
    const commit = inspectCommit(git, link.head);
    requireGit(
      commit.tree === receipt.update.tree &&
        same(commit.parents, [worktree.head]),
      "Worker snapshot is not the exact incorporated content",
    );
    exactIndex(git, link, receipt.update.tree);
    requireFiles(worktree.path, filesAt(git, receipt.update.tree), true);
  }

  #requireSnapshot(
    intentId: string,
    expected: Omit<WorkerSnapshot, "id" | "kind">,
  ) {
    requireGit(
      same(this.#options.authority.intent(intentId), {
        id: intentId,
        kind: "snapshot",
        ...expected,
      }),
      "The exact worker snapshot intent is missing",
    );
  }

  observeCleanup(
    snapshotIntentId: string,
    worktree: Worktree,
    receiptId: string,
  ) {
    const git = this.#session();
    const planned = this.#cleanupPlan(git, worktree, receiptId);
    this.#requireSnapshot(snapshotIntentId, planned);
    this.#verifySnapshot(git, planned);
    return snapshot({
      kind: "linked" as const,
      worktree,
      canonicalPath: worktree.path,
      gitCommonDirectory: this.#options.gitCommonDirectory,
      worker: "stopped" as const,
      dirtyPaths: [],
      unsafePaths: [],
    });
  }

  async #resume(intent: CleanupIntent) {
    requireGit(
      (await this.#options.authority.resumeCleanup(intent)) === "recorded",
      "Interrupted cleanup requires exclusive recovery authority",
    );
  }

  /** Snapshot the incorporated result before the domain observes a clean
   * worker and reserves its non-forced removal. */
  async snapshotWorker(id: string, worktree: Worktree, receiptId: string) {
    worktree = snapshot(worktree);
    const initial = this.#session();
    const plan: WorkerSnapshot = snapshot({
      id,
      kind: "snapshot" as const,
      ...this.#cleanupPlan(initial, worktree, receiptId),
    });
    this.#use(worktree, "exited");
    const worker = this.#link(initial, worktree, "worker");
    const recorded = this.#options.authority.intent(id);
    if (recorded) {
      requireGit(
        same(recorded, plan),
        "Snapshot intent belongs to a different resource",
      );
      if (worker.head === plan.snapshot) {
        this.#verifySnapshot(initial, plan);
        return this.observeCleanup(id, worktree, receiptId);
      }
      requireGit(
        worker.head === worktree.head,
        "Worker ref changed before snapshot recovery",
      );
      await this.#resume(plan);
    } else {
      requireGit(
        worker.head === worktree.head,
        "Worker ref changed before snapshot creation",
      );
      exactIndex(initial, worker, treeOf(initial, worktree.head));
      requireFiles(
        worktree.path,
        filesAt(initial, plan.receipt.update.tree),
        true,
      );
      await this.#record(plan);
    }

    const git = this.#session();
    const current = this.#cleanupPlan(git, worktree, receiptId);
    requireGit(
      same(current.receipt, plan.receipt),
      "Integrated receipt changed before snapshot",
    );
    this.#use(worktree, "exited");
    const link = this.#link(git, worktree, "worker", worktree.head);
    const tree = plan.receipt.update.tree;
    const baseline = treeOf(git, worktree.head);
    requireGit(
      indexMatches(git, link, baseline) || indexMatches(git, link, tree),
      "Worker index differs from the baseline and recorded snapshot",
    );
    const files = filesAt(git, tree);
    const prepared: PreparedCommit = {
      signature: snapshotSignature(plan.receipt),
      update: {
        ref: worktree.ref,
        commit: plan.snapshot,
        tree,
        parents: [worktree.head],
        mainTip: null,
      },
    };
    this.#update(git, link, files, files, prepared);
    return this.observeCleanup(id, worktree, receiptId);
  }

  #verifyRemovalAuthority(plan: Removal) {
    const { authority } = this.#options;
    const custody = authority.custody(plan.worktree);
    if (custody.path === null && custody.ref === null) {
      const completed = authority.removalCompletion(plan.id);
      requireGit(
        completed?.observationId.trim() &&
          same(completed.intent, plan) &&
          authority.use(plan.worktree) !== "live",
        "Released worker removal completion is unverified",
      );
      return;
    }
    this.#use(plan.worktree, "exited");
    this.#custody(plan.worktree, ["linked"]);
  }

  #removeWorker(git: GitSession, plan: Removal) {
    const { worktree, receipt } = plan;
    this.#integrated(git, receipt);
    this.#binding(worktree, "worker");
    if (this.#removed(git, worktree)) {
      this.#verifyRemovalAuthority(plan);
      return;
    }

    this.#use(worktree, "exited");
    this.#custody(worktree, ["linked"]);
    if (stat(worktree.path)) {
      this.#verifySnapshot(git, plan);
      git.operate(["worktree", "remove", worktree.path]);
    }
    const observed = git.ref(worktree.ref);
    requireGit(
      !stat(worktree.path) &&
        observed === plan.snapshot &&
        git
          .worktrees()
          .every(
            (entry) =>
              entry.path !== worktree.path && entry.ref !== worktree.ref,
          ),
      "Owned worktree removal or disposable ref is uncertain",
    );
    const workerCommit = inspectCommit(git, plan.snapshot);
    requireGit(
      workerCommit.tree === receipt.update.tree &&
        same(workerCommit.parents, [worktree.head]),
      "Disposable worker ref is not the exact incorporated snapshot",
    );
    git.operate([
      "update-ref",
      "--no-deref",
      "-d",
      worktree.ref,
      plan.snapshot,
    ]);
    requireGit(this.#removed(git, worktree), "Owned Git cleanup is uncertain");
    this.#verifyRemovalAuthority(plan);
  }

  async cleanup(
    id: string,
    worktree: Worktree,
    receiptId: string,
    snapshotIntentId = `${id}:snapshot`,
  ) {
    worktree = snapshot(worktree);
    const initial = this.#session();
    const plan: Removal = snapshot({
      id,
      kind: "remove" as const,
      snapshotIntentId,
      ...this.#cleanupPlan(initial, worktree, receiptId),
    });
    const recorded = this.#options.authority.intent(id);
    if (recorded) {
      requireGit(
        same(recorded, plan),
        "Cleanup intent belongs to a different resource",
      );
      if (!this.#removed(initial, worktree)) await this.#resume(plan);
    } else {
      const current = this.#link(initial, worktree, "worker");
      if (current.head === worktree.head)
        await this.snapshotWorker(snapshotIntentId, worktree, receiptId);
      this.observeCleanup(snapshotIntentId, worktree, receiptId);
      await this.#record(plan);
    }
    const latest = this.#receipt(worktree, receiptId);
    this.#requireSnapshot(snapshotIntentId, {
      worktree,
      receipt: latest,
      snapshot: plan.snapshot,
    });
    requireGit(
      same(latest, plan.receipt),
      "Integrated receipt changed before cleanup",
    );
    this.#removeWorker(this.#session(), plan);
    return snapshot({
      kind: "removed" as const,
      worktree,
      snapshot: plan.snapshot,
    });
  }

  /** Reconciliation observes only. No absence grants a retry. */
  recover(id: string) {
    const intent = this.#options.authority.intent(id);
    try {
      requireGit(intent?.id === id, "Git intent is missing");
      const git = this.#session();
      if (intent.kind === "renew-integration") {
        return snapshot({
          status: "observed" as const,
          result: {
            kind: "integration-renewed" as const,
            worktree: intent.next,
            observed: this.#observeRenewal(git, intent),
          },
        });
      }
      if (intent.kind === "advance") {
        const { update, integration } = intent;
        if (git.ref(update.ref) === update.parents[0]) {
          this.#advanceFacts(git, integration, intent.candidate);
          return snapshot({ status: "absent" as const });
        }
        return snapshot({
          status: "observed" as const,
          result: this.#observeCommit(git, integration, update),
        });
      }
      if (intent.kind === "create" || intent.kind === "create-integration") {
        const { worktree, role } = intent;
        if (!stat(worktree.path) && !stat(this.#bindingPath(worktree, role))) {
          git.ensurePathAvailable(worktree.path, worktree.ref);
          return snapshot({ status: "absent" as const });
        }
        const link = this.#link(git, worktree, role, worktree.head, [
          "pending",
          "linked",
        ]);
        this.#use(worktree, "inactive");
        const tree = treeOf(git, link.head);
        exactIndex(git, link, tree);
        requireFiles(worktree.path, filesAt(git, tree), true);
        const result =
          intent.kind === "create"
            ? { kind: "worktree-created" as const, worktree }
            : { kind: "integration-created" as const, worktree };
        return snapshot({ status: "observed" as const, result });
      }
      this.#binding(intent.worktree, "worker");
      requireGit(
        same(intent.receipt, this.#receipt(intent.worktree, intent.receipt.id)),
        "Cleanup receipt changed",
      );
      if (intent.kind === "snapshot") {
        const planned = this.#cleanupPlan(
          git,
          intent.worktree,
          intent.receipt.id,
        );
        this.#requireSnapshot(intent.id, planned);
        this.#verifySnapshot(git, planned);
        return snapshot({
          status: "observed" as const,
          result: {
            kind: "worker-snapshotted" as const,
            worktree: intent.worktree,
            snapshot: intent.snapshot,
          },
        });
      }
      this.#requireSnapshot(intent.snapshotIntentId, {
        worktree: intent.worktree,
        receipt: intent.receipt,
        snapshot: intent.snapshot,
      });
      this.#integrated(git, intent.receipt);
      if (this.#removed(git, intent.worktree)) {
        this.#verifyRemovalAuthority(intent);
        return snapshot({
          status: "observed" as const,
          result: {
            kind: "worktree-removed" as const,
            worktree: intent.worktree,
          },
        });
      }
    } catch {
      return snapshot({ status: "unknown" as const });
    }
    return snapshot({ status: "unknown" as const });
  }
}
