import type { Owner, Worktree } from "./identity.js";

export type RefUpdate = Readonly<{
  ref: string;
  commit: string;
  tree: string;
  parents: readonly [string] | readonly [string, string];
  mainTip: string | null;
}>;

export type EffectReservation<T> = Readonly<{
  id: string;
  expectedVersion: number;
  owner: Owner;
  target: T;
}>;

export type EffectStatus =
  "reserved" | "executing" | "uncertain" | "observed" | "verified-absent";

export type EffectSlot<T = unknown> = Readonly<{
  reservation: EffectReservation<T>;
  state: EffectStatus;
  generation?: number;
}>;

export function worktreeEffectKey(
  repository: string,
  kind: "create-worktree" | "remove-worktree",
  worktree: Worktree,
): readonly string[] {
  return [
    repository,
    kind,
    worktree.id,
    worktree.claimId,
    String(worktree.generation),
  ];
}
