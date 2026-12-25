import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";

export const id = z.string().trim().min(1);
export const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
export const owner = z.strictObject({
  runId: id,
  planRef: id,
  repository: z.string().startsWith("/"),
});

export type Owner = Readonly<z.infer<typeof owner>>;
/** Current, independently observed Git inputs to an authorized sync subject. */
export type SyncBinding = Readonly<{
  repository: string;
  taskRef: string;
  taskHead: string;
  mainRef: string;
  mainTip: string;
  targetPinId: string | null;
  previewId: string;
}>;
export function syncBindingMatches(
  expected: SyncBinding,
  observed: SyncBinding | null | undefined,
) {
  return (
    !!observed &&
    expected.repository === observed.repository &&
    expected.taskRef === observed.taskRef &&
    expected.taskHead === observed.taskHead &&
    expected.mainRef === observed.mainRef &&
    expected.mainTip === observed.mainTip &&
    expected.targetPinId === observed.targetPinId &&
    expected.previewId === observed.previewId
  );
}

export type Worktree = Readonly<
  Owner & {
    id: string;
    claimId: string;
    generation: number;
    attemptId: string;
    path: string;
    ref: string;
    head: string;
    access: "read" | "write";
  }
>;
export type WorktreeCustodian = Readonly<{
  worktree: Worktree;
  gitCommonDirectory: string;
  state: "pending" | "linked" | "uncertain";
}>;
export type WorktreeCustody = Readonly<{
  path: WorktreeCustodian | null;
  ref: WorktreeCustodian | null;
}>;
/** A canonical worktree path is exclusive across repos and runs. A Git ref is
 * exclusive in its canonical common directory, including before physical creation. */
export function worktreeCustodyKeys(w: Worktree, gitCommonDirectory: string) {
  return [
    ["worktree-path", w.path],
    ["worktree-ref", gitCommonDirectory, w.ref],
  ] as const;
}
export function holdsCustody(
  c: WorktreeCustody | null | undefined,
  w: Worktree,
  gitCommonDirectory: string,
  state: WorktreeCustodian["state"],
) {
  return (
    !!c &&
    c.path?.state === state &&
    c.ref?.state === state &&
    c.path.gitCommonDirectory === gitCommonDirectory &&
    c.ref.gitCommonDirectory === gitCommonDirectory &&
    same(c.path.worktree, w) &&
    same(c.ref.worktree, w)
  );
}

export type RoleScope =
  | Readonly<{ kind: "card"; cardId: string }>
  | Readonly<{ kind: "stage" }>
  | Readonly<{ kind: "sync"; previewId: string }>;

export interface ModelAssignment extends Owner {
  readonly id: string;
  readonly attemptId: string;
  readonly generation: number;
  readonly role:
    "implementer" | "reviewer" | "correction" | "conflict-resolution";
  readonly scope: RoleScope;
  readonly actor: string;
  readonly sessionId: string;
  readonly profileId: string;
  readonly requested: Readonly<{
    provider: string;
    client: string;
    model: string;
    effort: string;
  }>;
  readonly worktree: Worktree;
  readonly files: readonly string[];
  readonly input: string;
  readonly reviewId: string | null;
  readonly reviewSubject?: Readonly<{
    worker: string;
    ref: string;
    claimId: string | null;
    generation: number | null;
    workerAttemptId: string | null;
    head: string;
  }>;
  readonly toolPolicy: "restricted-v1";
}

export function sameOwner(a: Owner, b: Owner): boolean {
  return (
    a.runId === b.runId &&
    a.planRef === b.planRef &&
    a.repository === b.repository
  );
}
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        same(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    )
  );
}
export function snapshot<T>(value: T): DeepReadonly<T> {
  return freeze(structuredClone(value));
}
export function validVersion(version: number) {
  return Number.isSafeInteger(version) && version >= 0;
}
