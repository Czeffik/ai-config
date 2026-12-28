import { z } from "zod";
import { freeze } from "../../contract-values.js";
import {
  byteLength,
  containsHistoryCredential,
  canonicalJson,
  encode,
  historyLimits,
  type Json,
  safePath,
  safeText,
  sha256Digest,
  type Sha256,
} from "./bounds.js";
import { type HistoryScope, sameScopeIdentity } from "./rounds.js";

export { historyLimits } from "./bounds.js";

export type { Sha256 } from "./bounds.js";
export type SnapshotFile = Readonly<{
  path: string;
  mode: number;
  tracked: boolean;
  content: string;
}>;
export type CheckoutPin = Readonly<{
  head: string;
  branch: string;
  index: string;
}>;
export type SnapshotInput = Readonly<{
  scope: HistoryScope;
  pin: CheckoutPin;
  baselineRef: string | null;
  parentRef: string | null;
  approvedPlanRef: string | null;
  recipe: string;
  files: readonly SnapshotFile[];
  plan: Json;
}>;
export type Snapshot = SnapshotInput & Readonly<{ ref: string }>;
export type FileChange = Readonly<{
  path: string;
  kind: "added" | "deleted" | "modified" | "mode-only" | "tracking-only";
  before: SnapshotFile | null;
  after: SnapshotFile | null;
}>;

type SnapshotRefusal =
  | "invalid-snapshot"
  | "snapshot-bound-exceeded"
  | "unsafe-evidence"
  | "snapshot-reference-mismatch"
  | "checkout-pin-mismatch"
  | "snapshot-scope-mismatch"
  | "snapshot-ancestry-mismatch";
function refuse(reason: SnapshotRefusal) {
  return Object.freeze({ kind: "refused" as const, reason });
}

const snapshotRef = /^sha256:[a-f0-9]{64}(?![\s\S])/;
const storedSnapshot = z.strictObject({
  ref: z.string(),
  scope: z.strictObject({
    runId: z.string(),
    milestone: z.string(),
    artifact: z.enum(["plan", "code"]),
    requirement: z.string(),
    criteria: z.array(z.string()).max(historyLimits.output),
  }),
  pin: z.strictObject({
    head: z.string(),
    branch: z.string(),
    index: z.string(),
  }),
  baselineRef: z.string().nullable(),
  parentRef: z.string().nullable(),
  approvedPlanRef: z.string().nullable(),
  recipe: z.string(),
  files: z
    .array(
      z.strictObject({
        path: z.string(),
        mode: z.number(),
        tracked: z.boolean(),
        content: z.string(),
      }),
    )
    .max(historyLimits.files),
  plan: z.custom<Json>(),
});
function validMetadata(input: SnapshotInput) {
  const { scope, pin, baselineRef, parentRef, approvedPlanRef, plan } = input;
  return (
    /^[a-f0-9]{40}(?:[a-f0-9]{24})?(?![\s\S])/.test(pin.head) &&
    sha256Digest.test(pin.index) &&
    pin.branch.trim().length > 0 &&
    (scope.artifact === "code" || scope.artifact === "plan") &&
    Boolean(
      scope.runId.trim() &&
      scope.milestone.trim() &&
      scope.requirement.trim() &&
      input.recipe.trim(),
    ) &&
    scope.criteria.every((criterion) => criterion.trim().length > 0) &&
    (baselineRef === null || snapshotRef.test(baselineRef)) &&
    (parentRef === null || snapshotRef.test(parentRef)) &&
    (baselineRef !== null || parentRef === null) &&
    (baselineRef !== null || plan === null) &&
    (scope.artifact === "code"
      ? plan === null &&
        approvedPlanRef !== null &&
        snapshotRef.test(approvedPlanRef)
      : approvedPlanRef === null && (baselineRef === null || plan !== null))
  );
}

function validateInventory(files: readonly SnapshotFile[]) {
  if (files.length > historyLimits.files)
    return refuse("snapshot-bound-exceeded");
  const paths = new Set<string>();
  let total = 0;
  for (const { path, mode, tracked, content } of files) {
    const key = path.toLowerCase();
    if (
      !safePath(path) ||
      paths.has(key) ||
      !Number.isInteger(mode) ||
      mode < 0 ||
      mode > 0o777 ||
      typeof tracked !== "boolean" ||
      typeof content !== "string"
    )
      return refuse("invalid-snapshot");
    paths.add(key);
    if (content.length > historyLimits.file)
      return refuse("snapshot-bound-exceeded");
    const bytes = byteLength(content);
    if (bytes > historyLimits.file) return refuse("snapshot-bound-exceeded");
    total += bytes;
    if (total > historyLimits.context) return refuse("snapshot-bound-exceeded");
    if (!safeText(content)) return refuse("invalid-snapshot");
    if (containsHistoryCredential(path) || containsHistoryCredential(content))
      return refuse("unsafe-evidence");
  }
  return { kind: "valid" as const };
}

function frames(parts: readonly string[]) {
  return encode(parts.map((part) => `${byteLength(part)}:${part}`).join(""));
}

type SnapshotOutcome =
  | Readonly<{ kind: "snapshot"; snapshot: Snapshot }>
  | ReturnType<typeof refuse>;

export function createSnapshot(
  input: SnapshotInput,
  sha256: Sha256,
): SnapshotOutcome {
  const inventory = validateInventory(input.files);
  if (inventory.kind === "refused") return inventory;
  if (!validMetadata(input)) return refuse("invalid-snapshot");
  const { runId, milestone, artifact, requirement, criteria } = input.scope;
  const { head, branch, index } = input.pin;
  const metadata = {
    scope: { runId, milestone, artifact, requirement, criteria: [...criteria] },
    pin: { head, branch, index },
    baselineRef: input.baselineRef,
    parentRef: input.parentRef,
    approvedPlanRef: input.approvedPlanRef,
    recipe: input.recipe,
  };
  const manifest = canonicalJson(metadata);
  const plan = canonicalJson(input.plan);
  if (manifest === null || plan === null)
    return refuse("snapshot-bound-exceeded");
  if (
    containsHistoryCredential(metadata) ||
    containsHistoryCredential(input.plan)
  )
    return refuse("unsafe-evidence");

  const files = input.files
    .map(({ path, mode, tracked, content }) => ({
      path,
      mode,
      tracked,
      content,
    }))
    .sort((left, right) =>
      left.path < right.path ? -1 : Number(left.path > right.path),
    );
  const bytes = frames([
    "local-review-snapshot-v1",
    manifest,
    plan,
    String(files.length),
    ...files.flatMap(({ path, mode, tracked, content }) => [
      path,
      mode.toString(8),
      String(tracked),
      content,
    ]),
  ]);
  const hash = sha256(bytes);
  if (!sha256Digest.test(hash)) return refuse("invalid-snapshot");
  const selected: Snapshot = Object.freeze({
    ...freeze(metadata),
    files: freeze(files),
    plan: freeze(JSON.parse(plan)) as Json,
    ref: `sha256:${hash}`,
  });
  return Object.freeze({ kind: "snapshot", snapshot: selected });
}

function decodeStoredSnapshot(snapshot: unknown) {
  return storedSnapshot.safeParse(snapshot);
}

export function verifySnapshot(
  snapshot: unknown,
  sha256: Sha256,
): SnapshotOutcome {
  const decoded = decodeStoredSnapshot(snapshot);
  if (!decoded.success) return refuse("invalid-snapshot");
  const result = createSnapshot(decoded.data, sha256);
  if (result.kind === "refused") return result;
  return result.snapshot.ref === decoded.data.ref
    ? result
    : refuse("snapshot-reference-mismatch");
}

export function inventoryChanges(from: Snapshot, to: Snapshot) {
  const before = new Map(from.files.map((file) => [file.path, file]));
  const after = new Map(to.files.map((file) => [file.path, file]));
  const files = new Array<FileChange>();
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(path) ?? null;
    const next = after.get(path) ?? null;
    if (!old) files.push({ path, kind: "added", before: old, after: next });
    else if (!next)
      files.push({ path, kind: "deleted", before: old, after: next });
    else if (old.content !== next.content)
      files.push({ path, kind: "modified", before: old, after: next });
    else if (old.mode !== next.mode)
      files.push({ path, kind: "mode-only", before: old, after: next });
    else if (old.tracked !== next.tracked)
      files.push({ path, kind: "tracking-only", before: old, after: next });
  }
  return {
    files,
    planChanged: canonicalJson(from.plan) !== canonicalJson(to.plan),
  };
}

function samePin(left: CheckoutPin, right: CheckoutPin) {
  return (
    left.head === right.head &&
    left.branch === right.branch &&
    left.index === right.index
  );
}

// Compare verified snapshots. The selected path union never implies rename intent.
export function compareSnapshots({
  baseline,
  previous,
  current,
}: Readonly<{
  baseline: Snapshot;
  previous: Snapshot | null;
  current: Snapshot;
}>) {
  const snapshots = previous ? [previous, current] : [current];
  if (snapshots.some(({ pin }) => !samePin(pin, baseline.pin)))
    return refuse("checkout-pin-mismatch");
  if (
    snapshots.some(
      ({ scope, approvedPlanRef, recipe }) =>
        !sameScopeIdentity(scope, baseline.scope) ||
        approvedPlanRef !== baseline.approvedPlanRef ||
        recipe !== baseline.recipe ||
        (scope.artifact === "code" &&
          (scope.criteria.length !== baseline.scope.criteria.length ||
            scope.criteria.some(
              (criterion, index) =>
                criterion !== baseline.scope.criteria[index],
            ))),
    )
  )
    return refuse("snapshot-scope-mismatch");
  if (
    baseline.baselineRef !== null ||
    baseline.parentRef !== null ||
    snapshots.some(({ baselineRef }) => baselineRef !== baseline.ref) ||
    current.parentRef !== (previous?.ref ?? null)
  )
    return refuse("snapshot-ancestry-mismatch");
  return freeze({
    kind: "compared" as const,
    delta: inventoryChanges(previous ?? baseline, current),
    cumulative: inventoryChanges(baseline, current),
  });
}
