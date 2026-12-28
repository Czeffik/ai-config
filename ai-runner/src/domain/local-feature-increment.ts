import { freeze, isCredential } from "./contract-values.js";
import {
  isLocalFeatureCommitId,
  type LocalFeatureReservation,
} from "./local-feature.js";
import {
  blockingFindings,
  localJavaScope,
  maxCorrections,
  walletSubmissionTests,
  type Check,
  type Plan,
  type Review,
} from "./local.js";

export const localFeatureCheckRecipe = "local-java";

type CheckRecipe = Readonly<{ recipe: string; image: string }>;

export type LocalFeaturePlanEvidence = Readonly<{
  plan: Plan;
  digest: string;
  currentDigest: string;
  decision: Readonly<{
    ownerUid: number;
    digest: string;
    kind: "accepted" | "declined";
  }> | null;
  review: Review | null;
  baselinePaths: readonly string[];
  check: CheckRecipe;
  rationale: string;
}>;

export type LocalFeatureApprovedPlan = Readonly<{
  reservation: LocalFeatureReservation;
  digest: string;
  task: Readonly<{ id: string; paths: readonly string[]; rationale: string }>;
  check: CheckRecipe;
}>;

type Subject = Readonly<{
  planDigest: string;
  taskId: string;
  attempt: number;
  parent: string;
  tree: string;
}>;

type CheckEvidence = CheckRecipe &
  Readonly<{ subject: Subject; result: Check }>;
type ReviewEvidence = Readonly<{
  subject: Subject;
  independent: boolean;
  result: Review;
}>;

export type LocalFeatureCandidate = Readonly<{
  subject: Subject;
  paths: readonly string[];
  roleExited: boolean;
  exactSnapshot: boolean;
  check: CheckEvidence | null;
  review: ReviewEvidence | null;
  correctionOf: number | null;
}>;

export type LocalFeatureRevision = Readonly<{
  reservation: LocalFeatureReservation;
  subject: Subject;
  paths: readonly string[];
  correctionOf: number | null;
  approvedCheck: CheckRecipe;
  rationale: string;
  check: CheckEvidence | null;
  review: ReviewEvidence | null;
  commit: string | null;
}>;

export type LocalFeatureVerifiedRevision = LocalFeatureRevision &
  Readonly<{ check: CheckEvidence; review: ReviewEvidence; commit: null }>;

export type LocalFeatureCommitFacts = Readonly<{
  taskId: string;
  featureRef: string;
  head: string;
  tree: string;
  paths: readonly string[];
  owned: boolean;
  exactSnapshot: boolean;
}>;

export type LocalFeatureCommitObservation = Readonly<{
  taskId: string;
  featureRef: string;
  head: string;
  tree: string;
  parents: readonly string[];
  owned: boolean;
  clean: boolean;
}>;

type Signature = Readonly<{
  name: string;
  email: string;
  timestamp: number;
  message: string;
}>;

export type LocalFeatureCommitIntent = Readonly<{
  revision: LocalFeatureVerifiedRevision;
  commit: string;
  signature: Signature;
}>;

const digestPattern = /^[a-f0-9]{64}(?![\s\S])/u;
const imagePattern = /^sha256:[a-f0-9]{64}(?![\s\S])/u;
const taskIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?![\s\S])/u;

function immutable<T>(value: T) {
  return freeze(structuredClone(value));
}

function reject<Reason extends string>(reason: Reason) {
  return freeze({ kind: "rejected", reason } as const);
}

function testPath(scope: ReturnType<typeof localJavaScope>, path: string) {
  return (
    scope.java(path) &&
    path.startsWith(`${scope.roots.tests}/`) &&
    (scope.nested || path.endsWith("Test.java"))
  );
}

function validApprovedTask(evidence: LocalFeaturePlanEvidence) {
  const [task] = evidence.plan.tasks;
  if (
    !task ||
    evidence.plan.tasks.length !== 1 ||
    !taskIdPattern.test(task.id) ||
    task.dependsOn.length !== 0 ||
    !evidence.plan.tests.length
  ) {
    return null;
  }
  const scope = localJavaScope(evidence.baselinePaths);
  const known = new Set(evidence.baselinePaths);
  const editable = new Set(task.files);
  if (
    task.files.length > scope.limits.edits ||
    new Set(task.files.map((path) => path.toLowerCase())).size !==
      task.files.length ||
    !task.files.every(scope.editable) ||
    !task.files.some(scope.production) ||
    !task.files.some((path) => testPath(scope, path)) ||
    (scope.nested &&
      !known.has(walletSubmissionTests) &&
      !editable.has(walletSubmissionTests)) ||
    task.contextFiles.length > scope.limits.taskContext ||
    new Set(task.contextFiles).size !== task.contextFiles.length ||
    !task.contextFiles.every(
      (path) => scope.context(path) && known.has(path) && !editable.has(path),
    )
  ) {
    return null;
  }
  return task;
}

function safeRationale(rationale: string) {
  return (
    rationale.trim() &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(rationale) &&
    !isCredential(rationale)
  );
}

export function approveLocalFeaturePlan(
  reservation: LocalFeatureReservation,
  evidence: LocalFeaturePlanEvidence,
) {
  const { review, decision, digest, currentDigest, check, rationale } =
    evidence;
  if (
    reservation.plan !== "pending" ||
    reservation.recovery !== "clear" ||
    reservation.integration !== "pending" ||
    decision?.kind !== "accepted" ||
    decision.ownerUid !== reservation.ownerUid ||
    !digestPattern.test(digest) ||
    currentDigest !== digest ||
    decision.digest !== digest
  ) {
    return reject("plan-approval-required");
  }
  if (!review || blockingFindings(review).length)
    return reject("plan-review-required");

  const task = validApprovedTask(evidence);
  if (!task || !safeRationale(rationale)) return reject("invalid-task-scope");
  if (
    check.recipe !== localFeatureCheckRecipe ||
    !imagePattern.test(check.image)
  ) {
    return reject("invalid-check-recipe");
  }
  const plan: LocalFeatureApprovedPlan = {
    reservation,
    digest,
    task: { id: task.id, paths: task.files, rationale: rationale.trim() },
    check,
  };
  return immutable({ kind: "approved", plan } as const);
}

function sameSubject(a: Subject, b: Subject) {
  return (
    a.planDigest === b.planDigest &&
    a.taskId === b.taskId &&
    a.attempt === b.attempt &&
    a.parent === b.parent &&
    a.tree === b.tree
  );
}

function validCandidate(
  plan: LocalFeatureApprovedPlan,
  candidate: LocalFeatureCandidate,
) {
  const { subject, paths, correctionOf } = candidate;
  const scope = localJavaScope(plan.task.paths);
  return (
    candidate.roleExited === true &&
    candidate.exactSnapshot === true &&
    subject.planDigest === plan.digest &&
    subject.taskId === plan.task.id &&
    subject.parent === plan.reservation.start &&
    isLocalFeatureCommitId(subject.tree) &&
    Number.isInteger(subject.attempt) &&
    subject.attempt >= 1 &&
    subject.attempt <= maxCorrections + 1 &&
    correctionOf === (subject.attempt === 1 ? null : subject.attempt - 1) &&
    new Set(paths).size === paths.length &&
    paths.every((path) => plan.task.paths.includes(path)) &&
    (subject.attempt > 1 || paths.length === plan.task.paths.length) &&
    paths.some(scope.production) &&
    paths.some((path) => testPath(scope, path))
  );
}

function currentPassingCheck(
  revision: LocalFeatureRevision,
  check: CheckEvidence | null,
): check is CheckEvidence {
  return (
    !!check &&
    sameSubject(check.subject, revision.subject) &&
    revision.approvedCheck.recipe === localFeatureCheckRecipe &&
    check.recipe === revision.approvedCheck.recipe &&
    check.image === revision.approvedCheck.image &&
    check.result.passed === true
  );
}

function currentIndependentReview(
  revision: LocalFeatureRevision,
  review: ReviewEvidence | null,
): review is ReviewEvidence {
  return (
    !!review &&
    sameSubject(review.subject, revision.subject) &&
    review.independent === true &&
    blockingFindings(review.result).length === 0
  );
}

export function prepareLocalFeatureRevision(
  plan: LocalFeatureApprovedPlan,
  candidate: LocalFeatureCandidate,
) {
  if (!validCandidate(plan, candidate)) return reject("invalid-candidate");

  const { subject, paths, correctionOf, check, review } = candidate;
  const revision = {
    reservation: plan.reservation,
    subject,
    paths: [...paths].sort(),
    correctionOf,
    approvedCheck: plan.check,
    rationale: plan.task.rationale,
    check,
    review,
    commit: null,
  };
  if (!currentPassingCheck(revision, check)) {
    return immutable({
      kind: "unverified",
      reason: "check-required",
      revision,
    } as const);
  }
  if (!currentIndependentReview(revision, review)) {
    return immutable({
      kind: "unverified",
      reason: "review-required",
      revision,
    } as const);
  }
  return immutable({
    kind: "verified",
    revision: { ...revision, check, review },
  } as const);
}

export function localFeatureSignature(
  revision: LocalFeatureVerifiedRevision,
  timestamp: number,
): Signature {
  // The branch leaf is validated owner input. The reviewed reason can be published locally.
  const description = revision.reservation.branch.name.split("/").at(-1) ?? "";
  const subject =
    description.charAt(0).toUpperCase() +
    description.slice(1).replaceAll("-", " ");
  return freeze({
    name: "ai-runner",
    email: "ai-runner@localhost",
    timestamp,
    message: `${subject}\n\n${revision.rationale}\n`,
  });
}

function samePaths(a: readonly string[], b: readonly string[]) {
  const sorted = [...b].sort();
  return (
    a.length === sorted.length &&
    a.every((path, index) => path === sorted[index])
  );
}

export function intendLocalFeatureCommit(
  revision: LocalFeatureVerifiedRevision,
  fresh: LocalFeatureCommitFacts,
  commit: string,
  timestamp: number,
) {
  const { reservation, subject } = revision;
  if (
    fresh.owned !== true ||
    fresh.exactSnapshot !== true ||
    fresh.taskId !== reservation.taskId ||
    fresh.featureRef !== reservation.branch.ref ||
    fresh.head !== subject.parent ||
    fresh.tree !== subject.tree ||
    !samePaths(revision.paths, fresh.paths)
  ) {
    return reject("stale-candidate");
  }
  if (
    revision.commit !== null ||
    !currentPassingCheck(revision, revision.check) ||
    !currentIndependentReview(revision, revision.review) ||
    !isLocalFeatureCommitId(commit) ||
    commit === subject.parent ||
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0
  ) {
    return reject("invalid-commit-intent");
  }

  const intent: LocalFeatureCommitIntent = {
    revision,
    commit,
    signature: localFeatureSignature(revision, timestamp),
  };
  return immutable({ kind: "intent", intent } as const);
}

export function confirmLocalFeatureCommit(
  intent: LocalFeatureCommitIntent,
  observed: LocalFeatureCommitObservation,
) {
  const { reservation, subject } = intent.revision;
  if (
    observed.owned !== true ||
    observed.clean !== true ||
    observed.taskId !== reservation.taskId ||
    observed.featureRef !== reservation.branch.ref ||
    observed.head !== intent.commit ||
    observed.tree !== subject.tree ||
    observed.parents.length !== 1 ||
    observed.parents[0] !== subject.parent
  ) {
    return reject("unconfirmed-commit");
  }

  return immutable({
    kind: "recorded",
    revision: { ...intent.revision, commit: intent.commit },
  } as const);
}
