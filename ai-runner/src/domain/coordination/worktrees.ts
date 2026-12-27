import { relativePath, relativePattern } from "../contracts.js";
import {
  decideCardCommit,
  type CardCommitIntent,
  type CardCommitPort,
} from "../delivery/evidence.js";
import {
  gitObject,
  id,
  same,
  sameOwner,
  snapshot,
  type Owner,
  type Worktree,
  type WorktreeCustody,
  holdsCustody,
  worktreeCustodyKeys,
} from "./identity.js";
import {
  worktreeEffectKey,
  type EffectSlot,
  type EffectReservation,
  type RefUpdate,
} from "./effect-identity.js";

function isSafePath(path: string) {
  return (
    relativePath.safeParse(path).success &&
    path.split("/").every((part) => part.toLowerCase() !== ".git")
  );
}
function matchPattern(pattern: string, path: string): boolean {
  const segments = pattern.split("/");
  const parts = path.split("/");
  const matches = new Set([0]);
  for (const [segmentIndex, segment] of segments.entries()) {
    const next = new Set<number>();
    for (const index of matches) {
      if (segment === "**") {
        for (
          let position = index + Number(segmentIndex === segments.length - 1);
          position <= parts.length;
          position++
        )
          next.add(position);
      } else {
        const expression = new RegExp(
          `^${segment
            .split("*")
            .map((text) => text.replaceAll(".", "\\."))
            .join(".*")}$`,
        );
        if (index < parts.length && expression.test(parts[index]!))
          next.add(index + 1);
      }
    }
    matches.clear();
    for (const index of next) matches.add(index);
  }
  return matches.has(parts.length);
}
/** Each changed path is compared as a whole path. Adapters supply both endpoints of renames
 * and independently confirm canonical paths, symlink boundaries and tracked/untracked inventory. */
export function pathsWithinScope(
  scope: readonly string[],
  paths: readonly string[],
) {
  return (
    scope.length > 0 &&
    scope.every((pattern) => relativePattern.safeParse(pattern).success) &&
    paths.every(
      (path) =>
        isSafePath(path) &&
        scope.some((pattern) => matchPattern(pattern, path)),
    )
  );
}

type WorktreeObservation =
  | Readonly<{ kind: "absent"; canonicalPath: string }>
  | Readonly<{ kind: "unknown" }>
  | Readonly<{
      kind: "linked";
      worktree: Worktree;
      canonicalPath: string;
      gitCommonDirectory: string;
      worker: "running" | "stopped" | "unknown";
      dirtyPaths: readonly string[];
      unsafePaths: readonly string[];
    }>;
type RemovalProof = Readonly<{
  kind: "integrated";
  id: string;
  worktree: Worktree;
  candidate: string;
}>;
type WorktreeFacts = Readonly<{
  version: number;
  root: string;
  gitCommonDirectory: string;
  taskRef: string;
  worktrees: readonly Worktree[];
  custody: WorktreeCustody;
  reserved: Worktree;
  release?: RemovalProof | null;
  effectSlot: EffectSlot | null;
  retry?: Readonly<{
    id: string;
    previousReservationId: string;
    nextReservationId: string;
  }>;
}>;
type WorktreeCommand = Readonly<{
  kind: "materialize" | "cleanup";
  owner: Owner;
  expectedVersion: number;
  reservationId: string;
  worktree: Worktree;
  observed: WorktreeObservation;
  proof: RemovalProof | null;
  retryId?: string;
}>;
function nested(path: string, root: string) {
  return (
    root.startsWith("/") &&
    !root.endsWith("/") &&
    path.startsWith(`${root}/`) &&
    isSafePath(path.slice(root.length + 1))
  );
}
function overlaps(path: string, other: string) {
  return (
    path === other ||
    path.startsWith(`${other}/`) ||
    other.startsWith(`${path}/`)
  );
}
function validWorktree(tree: Worktree, facts: WorktreeFacts) {
  return (
    nested(tree.path, facts.root) &&
    !overlaps(tree.path, tree.repository) &&
    tree.ref.startsWith("refs/heads/codex/") &&
    tree.ref !== facts.taskRef &&
    isSafePath(tree.ref) &&
    !tree.ref.includes("..") &&
    tree.ref
      .split("/")
      .every(
        (part) =>
          !part.startsWith(".") &&
          !part.endsWith(".lock") &&
          !part.endsWith("."),
      ) &&
    gitObject.safeParse(tree.head).success &&
    Number.isSafeInteger(tree.generation) &&
    tree.generation > 0 &&
    [tree.id, tree.claimId, tree.attemptId].every(
      (value) => id.safeParse(value).success,
    )
  );
}
function validateWorktreeInput(c: WorktreeCommand, f: WorktreeFacts) {
  const { worktree: w, owner, reservationId: idValue, expectedVersion } = c;
  if (
    expectedVersion !== f.version ||
    !id.safeParse(idValue).success ||
    !validWorktree(w, f) ||
    !sameOwner(owner, w) ||
    !same(w, f.reserved)
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "stale-worktree" as const,
    });
  const target = {
    kind:
      c.kind === "materialize"
        ? ("create-worktree" as const)
        : ("remove-worktree" as const),
    worktree: w,
    gitCommonDirectory: f.gitCommonDirectory,
  };
  const slot = f.effectSlot;
  const retry = f.retry;
  if (
    slot === undefined ||
    (slot === null && c.retryId !== undefined) ||
    (slot &&
      (slot.state !== "verified-absent" ||
        !retry ||
        retry.id !== c.retryId ||
        !id.safeParse(retry.id).success ||
        retry.previousReservationId !== slot.reservation.id ||
        retry.nextReservationId !== idValue ||
        retry.nextReservationId === retry.previousReservationId ||
        !same(slot.reservation.target, target) ||
        !sameOwner(slot.reservation.owner, owner)))
  )
    return snapshot({
      kind: "rejected" as const,
      reason: "worktree-reservation-unavailable" as const,
    });
  const reservation = {
    id: idValue,
    expectedVersion,
    owner,
    target,
  } satisfies EffectReservation<typeof target>;
  return { kind: "validated" as const, reservation };
}

function overlapsWorktree(w: Worktree, existing: Worktree) {
  return (
    overlaps(w.path, existing.path) ||
    (w.repository === existing.repository && w.ref === existing.ref) ||
    w.id === existing.id
  );
}

function validateMaterialization(c: WorktreeCommand, f: WorktreeFacts) {
  const { worktree: w, observed } = c;
  const { custody } = f;
  if (
    !custody ||
    (!(custody.path === null && custody.ref === null) &&
      !holdsCustody(custody, w, f.gitCommonDirectory, "pending")) ||
    observed.kind !== "absent" ||
    observed.canonicalPath !== w.path ||
    c.proof !== null ||
    f.worktrees.some((existing) => overlapsWorktree(w, existing))
  )
    return null;
  return observed;
}

function validateCleanup(c: WorktreeCommand, f: WorktreeFacts) {
  const { worktree: w, observed: o } = c;
  const linked = f.worktrees.filter((existing) =>
    overlapsWorktree(w, existing),
  );
  if (
    !holdsCustody(f.custody, w, f.gitCommonDirectory, "linked") ||
    linked.length !== 1 ||
    !same(linked[0], w) ||
    o.kind !== "linked" ||
    !same(o.worktree, w) ||
    o.canonicalPath !== w.path ||
    o.gitCommonDirectory !== f.gitCommonDirectory ||
    o.worker !== "stopped" ||
    o.dirtyPaths.length ||
    o.unsafePaths.length ||
    !c.proof ||
    !same(c.proof, f.release) ||
    !same(c.proof.worktree, w) ||
    !gitObject.safeParse(c.proof.candidate).success ||
    !id.safeParse(c.proof.id).success
  )
    return null;
  return o;
}

/** Compare both global canonical-path and repository/ref custody rows and any
 * overlapping inventory in the transaction that records the effect. Preserve
 * both custody rows until independently observing the exact cleanup. */
export function decideWorktree(c: WorktreeCommand, f: WorktreeFacts) {
  const input = validateWorktreeInput(c, f);
  if (input.kind === "rejected") return input;
  const custody = f.custody;
  if (
    custody?.path?.state === "uncertain" ||
    custody?.ref?.state === "uncertain"
  )
    return snapshot({
      kind: "preserved" as const,
      reason: "custody-uncertain" as const,
    });
  const observation =
    c.kind === "materialize"
      ? validateMaterialization(c, f)
      : validateCleanup(c, f);
  if (!observation)
    return c.kind === "materialize"
      ? snapshot({
          kind: "rejected" as const,
          reason: "path-unavailable" as const,
        })
      : snapshot({
          kind: "preserved" as const,
          reason: "cleanup-unverified" as const,
        });
  const { reservation } = input;
  return snapshot({
    kind: "eligible" as const,
    reservation,
    expected: f,
    observation,
    effectKey: worktreeEffectKey(
      c.owner.repository,
      reservation.target.kind,
      c.worktree,
    ),
    custodyKeys: worktreeCustodyKeys(c.worktree, f.gitCommonDirectory),
  });
}

type CommitWorktree = Extract<WorktreeObservation, { kind: "linked" }>;
type CommitGuard = Readonly<{
  reservationId: string;
  expectedVersion: number;
  taskRef: string;
  taskHead: string;
  resultTree: string;
  allowedPaths: readonly string[];
  worktree: Worktree;
  observation: CommitWorktree;
  gitCommonDirectory: string;
  effectSlot: EffectSlot | null;
}>;

type CommitCandidate = Omit<
  CommitGuard,
  "expectedVersion" | "reservationId" | "effectSlot"
>;

export type OrdinaryCommitGit = CommitCandidate &
  Readonly<{ expectedChild: RefUpdate }>;

function validateCommitCandidate(d: CardCommitIntent, guard: CommitCandidate) {
  const approved = d.state.history.at(-1)!;
  const w = guard.worktree;
  const o = guard.observation;
  // The reviewer may retain the branch's short name. The owned worktree and
  // its custody key retain the actual full ref.
  const reviewedRef = d.subject.ref;
  const sameWorkerRef =
    w.ref === reviewedRef ||
    (!reviewedRef.startsWith("refs/") && w.ref === `refs/heads/${reviewedRef}`);
  const scope =
    approved.profile.cards.find((card) => card.id === d.intent.cardId)
      ?.allowedFiles ?? [];
  if (
    guard.taskRef !== `refs/heads/${approved.profile.target.branch}` ||
    guard.taskHead !== d.intent.parent ||
    guard.resultTree !== d.intent.tree ||
    w.repository !== approved.profile.target.repository ||
    w.runId !== d.state.runId ||
    w.planRef !== d.planRef ||
    w.attemptId !== d.subject.workerAttemptId ||
    w.generation !== d.subject.workerGeneration ||
    !sameWorkerRef ||
    w.head !== d.intent.parent ||
    w.access !== "write" ||
    !same(w, o.worktree) ||
    o.canonicalPath !== w.path ||
    o.gitCommonDirectory !== guard.gitCommonDirectory ||
    o.worker !== "stopped" ||
    o.unsafePaths.length ||
    !same(guard.allowedPaths, scope) ||
    !pathsWithinScope(scope, o.dirtyPaths)
  )
    return false;
  return true;
}

/** Recheck the live candidate and independently derived child before advancing the ref. */
export function commitCandidateCurrent(
  d: CardCommitIntent,
  git: OrdinaryCommitGit,
  update: RefUpdate,
) {
  return (
    validateCommitCandidate(d, git) &&
    same(git.expectedChild, update) &&
    same(update, commitUpdate(d, git.taskRef))
  );
}

function commitUpdate(d: CardCommitIntent, ref: string): RefUpdate {
  return {
    ref,
    commit: d.intent.commit,
    tree: d.intent.tree,
    parents: [d.intent.parent],
    mainTip: null,
  };
}

function validateCommitReservationGuard(
  d: CardCommitIntent,
  guard: CommitGuard,
) {
  return (
    id.safeParse(guard.reservationId).success &&
    guard.effectSlot === null &&
    guard.expectedVersion === d.expectedVersion &&
    validateCommitCandidate(d, guard)
  );
}

/** Reuses the F3b scheduling, exact check, correction and independent review gates before
 * inspecting a single-parent update on the approved task branch. Effect
 * reservation additionally requires authoritative ordinary checker provenance. */
export function inspectGuardedCommit(
  raw: unknown,
  guard: CommitGuard,
  port: Omit<CardCommitPort, "apply">,
) {
  const decision = decideCardCommit(raw, port);
  if (decision.kind !== "eligible") return decision;
  const d = decision.intent;
  if (!validateCommitReservationGuard(d, guard))
    return snapshot({
      kind: "rejected" as const,
      reason: "git-scope-mismatch" as const,
    });
  const update = commitUpdate(d, guard.taskRef);
  return snapshot({ kind: "eligible" as const, update, delivery: d, guard });
}
