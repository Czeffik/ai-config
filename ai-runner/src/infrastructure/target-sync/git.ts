import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import {
  decideEffect,
  type EffectIntent,
  type EffectSlot,
  validEffectReservation,
} from "../../domain/coordination/effects.js";
import {
  type TargetBranches,
  sameTargetBranches,
} from "../../domain/conflicts/target.js";
import { verifySyncCommit } from "../../domain/conflicts/sync.js";
import {
  same,
  sameOwner,
  snapshot,
  type SyncBinding,
  type Worktree,
} from "../../domain/coordination/identity.js";
import { pathsWithinScope } from "../../domain/coordination/worktrees.js";
import type { ConflictPacket } from "../../domain/operations.js";
import {
  LocalGit,
  type CommitSignature,
  type LocalGitOptions,
} from "../git/index.js";
import {
  applyFiles,
  changed,
  requireFiles,
  requireGit,
  type File,
} from "../git/files.js";
import {
  filesAt,
  inspectCommit,
  stage,
  writeCommit,
  writeTree,
} from "../git/objects.js";
import { GitSession, gitRef, oid, text } from "../git/repository.js";
import { mergePreview, samePacket } from "./merge.js";
import {
  exactMaterialization,
  readCheckoutPreparation,
  recordCheckoutPreparation,
  refWriterMessage,
  requireRefWriter,
  restoreCheckout,
} from "./checkout.js";

const mainRef = "refs/heads/main";
type Pin = TargetBranches & Pick<SyncBinding, "previewId">;
type Edit = Readonly<
  { path: string } & (
    { operation: "replace"; content: string } | { operation: "delete" }
  )
>;
type ObservedSync = Extract<
  ReturnType<typeof verifySyncCommit>,
  { kind: "verified" }
>["observation"];
type RefObservation = Parameters<typeof decideEffect>[1];
type DurableEffect = (id: string) => RefObservation;

export class LocalTargetSync {
  readonly #options: LocalGitOptions;
  readonly #local: LocalGit;

  constructor(options: LocalGitOptions) {
    this.#options = options;
    this.#local = new LocalGit(options);
  }

  #branches(git: GitSession, integration: Worktree): TargetBranches {
    gitRef(integration.ref);
    const task = this.#local.observeTask(integration);
    const mainTip = git.ref(mainRef);
    requireGit(mainTip, "Local main is unavailable");
    return {
      repository: this.#options.repository,
      taskRef: task.ref,
      taskHead: task.head,
      mainRef,
      mainTip,
    };
  }

  branches(integration: Worktree) {
    return snapshot(this.#branches(new GitSession(this.#options), integration));
  }

  #verify(git: GitSession, integration: Worktree, pin: TargetBranches) {
    requireGit(
      sameTargetBranches(pin, this.#branches(git, integration)),
      "Pinned task or local main has moved",
    );
  }

  advancement(integration: Worktree, branch: TargetBranches, from: string) {
    const git = new GitSession(this.#options);
    this.#verify(git, integration, branch);
    const { status } = git.operate(
      ["merge-base", "--is-ancestor", oid(from), oid(branch.mainTip)],
      { statuses: [0, 1] },
    );
    this.#verify(git, integration, branch);
    return snapshot({
      from,
      to: branch.mainTip,
      ancestry: status === 0 ? ("forward" as const) : ("rewritten" as const),
    });
  }

  #merge(git: GitSession, integration: Worktree, pin: Pin, version: number) {
    const { privateRoot, gitCommonDirectory } = this.#options;
    this.#verify(git, integration, pin);
    // Drop caller metadata before constructing the domain preview.
    const { repository, taskRef, taskHead, mainRef, mainTip, previewId } = pin;
    const merged = mergePreview(
      git,
      privateRoot,
      gitCommonDirectory,
      { repository, taskRef, taskHead, mainRef, mainTip },
      previewId,
      version,
    );
    this.#verify(git, integration, pin);
    return merged;
  }

  preview(integration: Worktree, pin: Pin, version: number) {
    const { ancestors, preview } = this.#merge(
      new GitSession(this.#options),
      integration,
      pin,
      version,
    );
    return snapshot({ ancestors, preview });
  }

  #conflict(
    git: GitSession,
    integration: Worktree,
    pin: Pin,
    packet: ConflictPacket,
  ) {
    const observed = this.#merge(git, integration, pin, 0);
    requireGit(
      observed.provisional &&
        samePacket(packet, integration, observed) &&
        pathsWithinScope(
          packet.scope,
          packet.hunks.map(({ path }) => path),
        ),
      "Conflict packet differs from the observed pinned merge",
    );
    return observed.provisional;
  }

  history(integration: Worktree, pin: Pin, packet: ConflictPacket) {
    const git = new GitSession(this.#options);
    this.#conflict(git, integration, pin, packet);
    const history = packet.targetHistory.map((commit) => ({
      commit,
      summary:
        text(
          git.operate(["show", "-s", "--format=%s", oid(commit), "--"]).bytes,
        ).trim() || "(no subject)",
    }));
    this.#verify(git, integration, pin);
    return snapshot(history);
  }

  projectConflict(integration: Worktree, pin: Pin, packet: ConflictPacket) {
    const git = new GitSession(this.#options);
    this.#conflict(git, integration, pin, packet);
    const task = filesAt(git, inspectCommit(git, packet.taskHead).tree);
    const files = new Map<string, File>();
    for (const { path } of packet.hunks) {
      const file = task.get(path);
      if (file) files.set(path, file);
    }
    const directory = mkdtempSync(
      join(this.#options.privateRoot, "conflict-view-"),
    );
    applyFiles(directory, new Map(), files);
    requireFiles(directory, files, false);
    return snapshot({
      directory,
      object: packet.taskHead,
      access: "read" as const,
    });
  }

  resolve(
    integration: Worktree,
    pin: Pin,
    packet: ConflictPacket,
    edits: readonly Edit[],
  ) {
    const git = new GitSession(this.#options);
    const { tree: provisional, merged } = this.#conflict(
      git,
      integration,
      pin,
      packet,
    );
    const files = new Set(packet.hunks.map(({ path }) => path));
    requireGit(
      edits.length === files.size,
      "Proposal must account for each conflict",
    );
    const resolved = new Map(merged);
    for (const edit of edits) {
      requireGit(
        files.delete(edit.path),
        "Proposal edits an unrelated or repeated path",
      );
      if (edit.operation === "delete") resolved.delete(edit.path);
      else {
        const { content, path } = edit;
        const bytes = Buffer.from(content);
        requireGit(
          edit.operation === "replace" &&
            text(bytes) === content &&
            !content.includes("\0") &&
            !/^(?:<{7}|\|{7}|={7}|>{7})(?: |\r?$)/mu.test(content),
          "Proposal contains unresolved or unsupported content",
        );
        resolved.set(path, {
          mode: merged.get(path)!.mode,
          bytes,
        });
      }
    }
    const tree = writeTree(
      git,
      this.#options.privateRoot,
      resolved,
      provisional,
    );
    const delta = changed(merged, filesAt(git, tree));
    requireGit(
      delta.every((path) => edits.some((edit) => edit.path === path)),
      "Resolution changed an unrelated path",
    );
    this.#verify(git, integration, pin);
    return snapshot({ tree, changedPaths: delta, unresolvedPaths: [] });
  }

  prepare(
    integration: Worktree,
    pin: TargetBranches,
    tree: string,
    signature: CommitSignature,
  ) {
    const git = new GitSession(this.#options);
    this.#verify(git, integration, pin);
    return this.#local.prepareTargetSync(
      integration,
      { ...pin, mainRef, tree },
      signature,
    );
  }

  #reserved(integration: Worktree, slot: EffectSlot | null | undefined) {
    const reservation = slot?.reservation;
    requireGit(
      reservation?.target.kind === "sync" &&
        validEffectReservation(reservation) &&
        sameOwner(reservation.owner, integration) &&
        reservation.target.binding.repository === integration.repository &&
        reservation.target.binding.mainRef === mainRef &&
        reservation.target.update.ref === integration.ref,
      "Target sync effect does not own this task checkout",
    );
    gitRef(integration.ref);
    return { ...reservation, target: reservation.target };
  }

  /** Only the winner of the fully checked F8a start may call this operation. */
  update(
    integration: Worktree,
    intent: EffectIntent,
    signature: CommitSignature,
    readEffect: DurableEffect,
  ) {
    const { expected } = intent;
    const reservation = this.#reserved(integration, expected.slot);
    const { binding, update } = reservation.target;
    const active = readEffect(reservation.id);
    requireGit(
      intent.disposition === "start" &&
        intent.next === "executing" &&
        expected.state === "reserved" &&
        same(expected.reservation, reservation) &&
        active?.state === "executing" &&
        active.slot?.state === "executing" &&
        same(active.slot.reservation, reservation) &&
        same(active.reservation, reservation) &&
        same(active.sync, binding) &&
        same(active.stageCheckGate, expected.stageCheckGate) &&
        same(active.refHold, intent.refHold) &&
        active.checkerHold === null,
      "Target sync effect did not acquire the durable ref hold",
    );
    const prepared = this.prepare(integration, binding, update.tree, signature);
    requireGit(
      same(prepared.update, update),
      "Commit differs from durable sync intent",
    );

    const git = new GitSession(this.#options);
    const link = git.linked(integration.path, update.ref);
    const previousTree = inspectCommit(git, binding.taskHead).tree;
    const before = filesAt(git, previousTree);
    const after = filesAt(git, update.tree);
    this.#verify(git, integration, binding);
    requireFiles(link.workTree, before, true);

    const preparation = recordCheckoutPreparation(
      this.#options.privateRoot,
      reservation,
      integration,
      link,
    );
    writeCommit(git, prepared);
    const currentCheckout = () =>
      exactMaterialization(
        git,
        integration,
        this.#options,
        binding.taskHead,
        preparation.identity,
      );
    try {
      applyFiles(link.workTree, before, after);
      stage(git, link, update.tree);
      requireFiles(link.workTree, after, true);
      currentCheckout();
      // Prepare compares both direct refs as one transaction. Only the task
      // ref changes, and its checkout and index already hold the tree.
      git.operate(
        [
          "update-ref",
          "--create-reflog",
          "-m",
          refWriterMessage(preparation),
          "--stdin",
        ],
        {
          context: link,
          input: Buffer.from(
            `start\noption no-deref\nverify ${mainRef} ${oid(binding.mainTip)}\noption no-deref\nupdate ${update.ref} ${oid(update.commit)} ${oid(binding.taskHead)}\nprepare\ncommit\n`,
          ),
        },
      );
    } catch (error) {
      // An interrupted process or changed task may have completed the CAS.
      // Only a still-owned checkout at the untouched parent can be repaired.
      restoreCheckout(
        git,
        currentCheckout(),
        before,
        after,
        previousTree,
        update.tree,
      );
      throw error;
    }
  }

  /** The trusted supervisor must first confirm the writer exited and own
   * reconciliation exclusively. This operation never updates a Git ref. */
  restoreUnapplied(integration: Worktree, slot: EffectSlot) {
    try {
      requireGit(
        slot.state === "executing" || slot.state === "uncertain",
        "No interrupted target sync effect to restore",
      );
      const reservation = this.#reserved(integration, slot);
      const { binding, update } = reservation.target;
      const git = new GitSession(this.#options);
      const preparation = readCheckoutPreparation(
        this.#options.privateRoot,
        reservation,
        integration,
      );
      const link = exactMaterialization(
        git,
        integration,
        this.#options,
        binding.taskHead,
        preparation.identity,
      );
      const previousTree = inspectCommit(git, binding.taskHead).tree;
      restoreCheckout(
        git,
        link,
        filesAt(git, previousTree),
        filesAt(git, update.tree),
        previousTree,
        update.tree,
      );
      return this.inspect(integration, slot);
    } catch {
      return { status: "unknown" } as const;
    }
  }

  /** Observe the exact reserved effect without advancing any ref. */
  inspect(integration: Worktree, slot: EffectSlot) {
    try {
      return this.#inspect(integration, slot);
    } catch {
      return { status: "unknown" } as const;
    }
  }

  #inspect(integration: Worktree, slot: EffectSlot) {
    const reservation = this.#reserved(integration, slot);
    const { binding, update } = reservation.target;
    const git = new GitSession(this.#options);
    const branches = this.#branches(git, integration);
    if (branches.taskHead === binding.taskHead) {
      this.#verify(git, integration, branches);
      return { status: "absent" } as const;
    }
    if (branches.taskHead !== update.commit)
      return { status: "unknown" } as const;
    const preparation = readCheckoutPreparation(
      this.#options.privateRoot,
      reservation,
      integration,
    );
    exactMaterialization(
      git,
      integration,
      this.#options,
      update.commit,
      preparation.identity,
    );
    const { tree, parents } = inspectCommit(git, branches.taskHead);
    this.#verify(git, integration, branches);
    requireRefWriter(
      this.#options.gitCommonDirectory,
      update.ref,
      binding.taskHead,
      update.commit,
      preparation,
    );
    const result = verifySyncCommit(
      { ...binding, commit: update.commit, tree: update.tree },
      { ...branches, commit: branches.taskHead, tree, parents, clean: true },
    );
    return result.kind === "verified"
      ? snapshot({
          status: "observed" as const,
          observation: result.observation satisfies ObservedSync,
        })
      : ({ status: "unknown" } as const);
  }
}
