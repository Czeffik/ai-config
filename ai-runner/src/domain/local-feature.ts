import { freeze, isCredential } from "./contract-values.js";

export type LocalFeatureName = Readonly<{ name: string; ref: string }>;
type RequestedName = Readonly<{ type: string; description: string }>;

export type LocalFeatureNamespace = Readonly<{
  // Include all direct and symbolic refs, plus refs and paths held by reservations.
  refs: readonly string[];
  paths: readonly string[];
  ambiguous: boolean;
}>;

export type LocalFeatureCheckout = Readonly<{
  ownerUid: number;
  repository: Readonly<{ root: string; commonDirectory: string }>;
  objectFormat: string;
  primary: boolean;
  safe: boolean;
  clean: boolean;
  headRef: string | null;
  head: string | null;
  main: Readonly<{ direct: boolean; commit: string }> | null;
}>;

const mainRef = "refs/heads/main";
export type LocalFeatureReservation = Readonly<{
  taskId: string;
  ownerUid: number;
  repository: LocalFeatureCheckout["repository"];
  worktreePath: string;
  branch: LocalFeatureName;
  start: string;
  targetRef: typeof mainRef;
  targetCommit: string;
  plan: "pending";
  recovery: "clear";
  integration: "pending";
}>;

type AdmissionRequest = RequestedName &
  Readonly<{
    taskId: string;
    ownerUid: number;
    worktreePath: string;
    gitAuthorized: boolean;
  }>;

const segment = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?![\s\S])/u;
const taskId = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?![\s\S])/u;

export function isLocalFeatureCommitId(sha: string | null): sha is string {
  return (
    typeof sha === "string" &&
    /^[a-f0-9]{40}(?![\s\S])/u.test(sha) &&
    sha !== "0".repeat(40)
  );
}

function reject<Reason extends string>(reason: Reason) {
  return freeze({ kind: "rejected", reason } as const);
}

function branchName(type: string, description: string): LocalFeatureName {
  const name = `ai-runner/${type}/${description}`;
  return { name, ref: `refs/heads/${name}` };
}

export function validateLocalFeatureName({ type, description }: RequestedName) {
  if (
    typeof type !== "string" ||
    typeof description !== "string" ||
    type.length > 100 ||
    description.length > 100 ||
    !segment.test(type) ||
    !segment.test(description) ||
    isCredential(type) ||
    isCredential(description)
  ) {
    return reject("invalid-branch-name");
  }
  return freeze({
    kind: "valid",
    branch: branchName(type, description),
  } as const);
}

function overlaps(a: string, b: string) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function allocateLocalFeatureBranch(
  requested: RequestedName,
  namespace: LocalFeatureNamespace,
) {
  const validated = validateLocalFeatureName(requested);
  if (validated.kind === "rejected") return validated;
  if (namespace.ambiguous !== false) return reject("ambiguous-namespace");
  const refs = new Set(namespace.refs.map((ref) => ref.toLowerCase()));
  let branch = validated.branch;
  let suffix = 2;
  for (;;) {
    for (const ref of refs) {
      if (ref !== branch.ref && overlaps(ref, branch.ref)) {
        return reject("branch-prefix-conflict");
      }
    }
    if (!refs.has(branch.ref))
      return freeze({ kind: "allocated", branch } as const);
    branch = branchName(requested.type, `${requested.description}-${suffix}`);
    suffix++;
  }
}

function absolutePath(path: string) {
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    !path.includes("\0") &&
    path
      .slice(1)
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

export function decideLocalFeatureAdmission(
  request: AdmissionRequest,
  checkout: LocalFeatureCheckout,
  namespace: LocalFeatureNamespace,
) {
  const { ownerUid, worktreePath } = request;
  if (
    request.gitAuthorized !== true ||
    !Number.isSafeInteger(ownerUid) ||
    ownerUid < 0 ||
    checkout.ownerUid !== ownerUid
  ) {
    return reject("git-authorization-required");
  }
  const { root, commonDirectory } = checkout.repository;
  if (
    checkout.primary !== true ||
    checkout.safe !== true ||
    checkout.clean !== true ||
    checkout.objectFormat !== "sha1" ||
    checkout.headRef !== mainRef ||
    !isLocalFeatureCommitId(checkout.head) ||
    checkout.main?.direct !== true ||
    checkout.main.commit !== checkout.head ||
    !absolutePath(root) ||
    !absolutePath(commonDirectory)
  ) {
    return reject("unsafe-checkout");
  }
  if (!taskId.test(request.taskId) || !absolutePath(worktreePath)) {
    return reject("invalid-reservation");
  }
  const allocated = allocateLocalFeatureBranch(request, namespace);
  if (allocated.kind === "rejected") return allocated;
  if (
    [root, commonDirectory, ...namespace.paths].some((path) =>
      overlaps(path.toLowerCase(), worktreePath.toLowerCase()),
    )
  ) {
    return reject("worktree-path-conflict");
  }

  const reservation: LocalFeatureReservation = {
    taskId: request.taskId,
    ownerUid,
    repository: { root, commonDirectory },
    worktreePath,
    branch: allocated.branch,
    start: checkout.head,
    targetRef: mainRef,
    targetCommit: checkout.main.commit,
    plan: "pending",
    recovery: "clear",
    integration: "pending",
  };
  return freeze({ kind: "admitted", reservation } as const);
}
