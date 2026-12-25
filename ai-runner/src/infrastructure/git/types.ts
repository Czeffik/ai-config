import type { RefUpdate } from "../../domain/coordination/effects.js";
import type {
  Worktree,
  WorktreeCustody,
} from "../../domain/coordination/identity.js";

export type WorktreeRole = "worker" | "integration";

export type Candidate = Readonly<{
  worktree: Worktree;
  baseTree: string;
  tree: string;
  scope: readonly string[];
  changes: readonly string[];
}>;

export type Projection = Readonly<{
  worktree: Worktree;
  path: string;
  baseTree: string;
  scope: readonly string[];
}>;

export type CommitSignature = Readonly<{
  name: string;
  email: string;
  timestamp: number;
  message: string;
}>;

export type OrdinaryUpdate = RefUpdate &
  Readonly<{ parents: readonly [string]; mainTip: null }>;

export type TargetSyncUpdate = RefUpdate &
  Readonly<{ parents: readonly [string, string]; mainTip: string }>;

export type PreparedCommit<U extends RefUpdate = OrdinaryUpdate> = Readonly<{
  update: U;
  signature: CommitSignature;
}>;

export type IntegratedReceipt = Readonly<{
  id: string;
  intentId: string;
  update: OrdinaryUpdate;
  worktree: Worktree;
  integration: Worktree;
}>;

export type TaskHead = Readonly<{
  ref: string;
  head: string;
  tree: string;
}>;

export type IntegrationRenewal = Readonly<{
  id: string;
  kind: "renew-integration";
  previous: Worktree;
  next: Worktree;
  observed: TaskHead;
}>;

export type GitIntent =
  | IntegrationRenewal
  | Readonly<{
      id: string;
      kind: "create";
      worktree: Worktree;
      role: "worker";
    }>
  | Readonly<{
      id: string;
      kind: "create-integration";
      worktree: Worktree;
      role: "integration";
    }>
  | Readonly<{
      id: string;
      kind: "advance";
      integration: Worktree;
      candidate: Candidate;
      update: OrdinaryUpdate;
    }>
  | Readonly<
      {
        id: string;
        worktree: Worktree;
        receipt: IntegratedReceipt;
        snapshot: string;
      } & ({ kind: "snapshot" } | { kind: "remove"; snapshotIntentId: string })
    >;

export type RemovalCompletion = Readonly<{
  observationId: string;
  intent: Extract<GitIntent, { kind: "remove" }>;
}>;

/**
 * Trusted application state, supplied by the coordinator. Record atomically
 * fences the exact intent against current domain authorization and stable
 * effect identity, including conflicting custody, task-ref and checker holds.
 * Only the recorded winner may attempt Git. Reads supply durable facts from
 * that same state. A failed or unknown write requires reconciliation.
 *
 * Integration creation uses distinct task admission. Record the
 * create-integration intent only for the current approved execution,
 * exact task ref, baseline and pending integration custody.
 *
 * For integration renewal, record compares the approved successor's exact
 * run, plan transition, target ref and baseline, the old linked custody
 * and absence of conflicting activity. It atomically replaces both linked
 * custody rows with the successor and stores this exact renewal. A matching
 * Git head or an unapproved proposal alone cannot authorize the transition.
 *
 * Snapshot and removal authorization match the original worker custody
 * and integrated receipt. A newer approved plan on the same task permits
 * cleanup through verified custody succession.
 */
export interface GitAuthority {
  /** Read the current path and ref entries for the supplied custody keys. */
  custody(worktree: Worktree): WorktreeCustody;
  use(worktree: Worktree): "idle" | "exited" | "live" | "unknown";
  record(intent: GitIntent): Promise<"recorded" | "conflict">;
  /** A stopped prior executor and an exclusive grant for exact cleanup recovery. */
  resumeCleanup(
    intent: Extract<GitIntent, { kind: "snapshot" | "remove" }>,
  ): Promise<"recorded" | "conflict">;
  intent(id: string): GitIntent | null;
  integration(id: string): IntegratedReceipt | null;
  /** Look up the durable authorized renewal from this exact historical
   * integration custody. Used only to verify an incorporated worker's
   * cleanup as the task continues under newer approved plans. */
  cleanupSuccessor(integration: Worktree): string | null;
  /** Return only a durable, independently verified removal observation
   * settled for the exact intent with both custody keys released. The
   * observation transaction compares the stopped worker and linked custody. */
  removalCompletion(intentId: string): RemovalCompletion | null;
}

export type LocalGitOptions = Readonly<{
  executable: string;
  repository: string;
  gitCommonDirectory: string;
  worktreeRoot: string;
  privateRoot: string;
  authority: GitAuthority;
}>;
