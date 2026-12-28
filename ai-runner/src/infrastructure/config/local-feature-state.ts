import {
  confirmIntegration,
  authorizeIntegration,
  previewIntegration,
  type IntegrationPair,
  type IntegrationConsent,
  type IntegrationObservation,
} from "../../domain/local-feature-integration.js";
import type { observeIntegration } from "../git/local-feature-integration.js";
import { randomUUID } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { containsCredential } from "../../domain/contract-values.js";
import {
  decideLocalFeatureAdmission,
  validateLocalFeatureName,
  type LocalFeatureReservation,
} from "../../domain/local-feature.js";
import type {
  LocalFeaturePlanEvidence,
  LocalFeatureRevision,
  LocalFeatureCommitIntent,
} from "../../domain/local-feature-increment.js";
import {
  completeFeature,
  localFeatureActions,
  type FinalReview,
} from "../../domain/local-feature-progress.js";
import { blockingFindings } from "../../domain/local.js";
import type { Check, Files, Request } from "../../domain/local.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { localTaskText } from "../../interfaces/cli/local-feature.js";
import { identity, requireGit, stat } from "../git/files.js";
import { LocalFeatureGit } from "../git/local-feature.js";
import { GitSession } from "../git/repository.js";
import {
  createTaskDirectory,
  guard,
  loadSnapshot,
  privateDirectory,
  privateJson,
  reserveFile,
  saveSnapshot,
} from "./local-journal.js";
import { hash, isInside } from "./repository.js";
import type { localSettings } from "./local-settings.js";
import { systemGit } from "./system-git.js";
import { localOperator } from "./store.js";

export type FeatureInput = Readonly<{
  home: string;
  repository: string;
  task: string;
  image: string;
  type: string;
  description: string;
  gitAuthorized: boolean;
  team?: ReturnType<typeof localSettings>;
}>;
export type FeatureState = Readonly<{
  format: 1;
  version: number;
  writerPid: number | null;
  recorded: readonly LocalFeatureCommitIntent[];
  integration: Readonly<{
    pair: IntegrationPair;
    consent: IntegrationConsent;
    writerId: string;
    before: ReturnType<typeof observeIntegration>;
    check: Check;
    after: IntegrationObservation | null;
  }> | null;
  phase:
    | "reserved"
    | "linked"
    | "resumable"
    | "absent"
    | "planning"
    | "declined"
    | "implementing"
    | "checking"
    | "committing"
    | "integrating"
    | "integrated"
    | "ready"
    | "stopped";
  input: FeatureInput;
  reservation: LocalFeatureReservation;
  baseline: ReturnType<LocalFeatureGit["observePrimary"]>;
  allocation: ReturnType<LocalFeatureGit["assertAvailable"]>;
  binding: ReturnType<LocalFeatureGit["create"]> | null;
  baselineCheck: Check | null;
  original: Files;
  evidence: LocalFeaturePlanEvidence | null;
  active: Pick<Request, "role" | "taskId"> | null;
  attempts: readonly LocalFeatureRevision[];
  reviews: readonly FinalReview[];
  assignment: { taskId: string; fixOf: string | null } | null;
  reopened: boolean;
  patch: string;
  changed: readonly string[];
  pending: {
    intent: LocalFeatureCommitIntent;
    git: ReturnType<LocalFeatureGit["intent"]>;
  } | null;
}>;

function paths(home: string, id: string) {
  requireGit(/^task-[a-f0-9-]{36}$/u.test(id), "Invalid local task ID.");
  const root = home + "-local";
  const directory = join(root, id);
  const trees = join(root, "worktrees");
  return { root, directory, trees, worktree: join(trees, id) };
}

function owner() {
  localOperator();
  return process.getuid!();
}

function reservationRoot(common: string, create = false) {
  return privateDirectory(join(common, "ai-runner-local"), create);
}

function ownership(state: FeatureState) {
  const { input, reservation } = state;
  const { directory } = paths(input.home, reservation.taskId);
  return { reservation, directory, identity: identity(directory) };
}

function reservationPath(state: FeatureState) {
  return join(
    reservationRoot(state.reservation.repository.commonDirectory),
    state.reservation.taskId + ".json",
  );
}

export function requireOwnership(state: FeatureState) {
  requireGit(
    state.reservation.ownerUid === owner() &&
      JSON.stringify(privateJson(reservationPath(state))) ===
        JSON.stringify(ownership(state)),
    "Task reservation lost.",
  );
}

export function featureGit(input: FeatureInput, id: string) {
  const { repository, home } = input;
  const { directory: privateRoot, trees: worktreeRoot } = paths(home, id);
  const common = join(repository, ".git");
  const git = new GitSession({
    executable: systemGit(),
    repository,
    gitCommonDirectory: common,
    privateRoot,
    worktreeRoot,
    authority: {
      custody: () => ({ path: null, ref: null }),
      use: () => "unknown",
      record: async () => "conflict",
      resumeCleanup: async () => "conflict",
      intent: () => null,
      integration: () => null,
      cleanupSuccessor: () => null,
      removalCompletion: () => null,
    },
  });
  return {
    git,
    adapter: new LocalFeatureGit(git, { repository, common, privateRoot }),
  };
}

export function featureDigest(
  state: FeatureState,
  plan: LocalFeaturePlanEvidence["plan"],
  review: LocalFeaturePlanEvidence["review"],
) {
  const { reservation, input, original } = state;
  return hash(JSON.stringify({ reservation, input, original, plan, review }));
}

export function tip(state: FeatureState) {
  return (
    state.attempts.filter((a) => a.commit).at(-1)?.commit ??
    state.reservation.start
  );
}

export function verifiedIntegrationIntent(state: FeatureState) {
  const { integration, phase } = state;
  if (
    !integration ||
    !state.binding ||
    state.active !== null ||
    state.assignment !== null ||
    state.pending !== null ||
    state.reopened !== false ||
    state.baselineCheck?.passed !== true ||
    (phase !== "integrating" && phase !== "integrated")
  )
    return false;
  const { pair, check, before, consent, after, writerId } = integration;
  if (
    pair.version + (phase === "integrating" ? 1 : 2) !== state.version ||
    !/^[a-f0-9-]{36}$/u.test(writerId) ||
    (phase === "integrating"
      ? after !== null
      : !after || state.writerPid !== null)
  )
    return false;
  const preview = previewIntegration(state, {
    ...before,
    clean: true,
    custody: true,
    version: pair.version,
    ownerUid: process.getuid!(),
    image: state.input.image,
    check,
    pending: localFeatureActions({
      version: pair.version,
      observed: pair.version,
      plan: state.evidence?.decision?.kind ?? state.reservation.plan,
      approved: state.evidence?.decision?.digest ?? null,
      digest: state.evidence
        ? featureDigest(state, state.evidence.plan, state.evidence.review)
        : null,
      recovery: state.reservation.recovery,
      integration: state.reservation.integration,
      verified: completeFeature(state),
    }).pending,
  });
  return (
    preview.kind === "preview" &&
    authorizeIntegration(pair, preview.pair, consent).kind === "authorized" &&
    !!state.evidence
  );
}

export function actions(
  state: FeatureState,
  observed: number,
  current: boolean,
) {
  const {
    evidence,
    baselineCheck,
    binding,
    active,
    pending,
    phase,
    reopened,
    reservation,
  } = state;
  const running = writerStatus(state.writerPid) === "active";
  const integrated =
    phase === "integrated" &&
    state.integration?.after &&
    verifiedIntegrationIntent(state) &&
    confirmIntegration(state.integration.pair, state.integration.after).kind ===
      "integrated";
  return localFeatureActions({
    version: state.version,
    observed,
    plan:
      reopened !== false
        ? "reopened"
        : (evidence?.decision?.kind ?? reservation.plan),
    approved: evidence?.decision?.digest ?? null,
    digest: evidence
      ? featureDigest(state, evidence.plan, evidence.review)
      : null,
    recovery:
      !current ||
      (!running &&
        (pending ||
          active ||
          (!binding && phase !== "absent") ||
          state.writerPid !== null))
        ? "required"
        : reservation.recovery,
    integration: integrated ? "integrated" : reservation.integration,
    verified:
      ((phase === "ready" && state.integration === null) || !!integrated) &&
      baselineCheck?.passed === true &&
      completeFeature(state),
  });
}

function remainingWork(state: FeatureState, pending: readonly string[]) {
  if (state.phase === "absent")
    return {
      remaining: [],
      next: "Start a new task if still needed. The missing allocation stays reserved.",
    };
  const done = new Set(
    state.attempts.filter((a) => a.commit).map((a) => a.subject.taskId),
  );
  const remaining =
    state.evidence?.plan.tasks.map((t) => t.id).filter((id) => !done.has(id)) ??
    [];
  const review = state.reviews.at(-1);
  const next = pending.includes("recovery")
    ? "Inspect local-status and request local-recover after the writer stops."
    : state.phase === "resumable"
      ? !state.evidence
        ? "Authorize local-resume for planning."
        : remaining.length
          ? "Authorize local-resume for the remaining tasks."
          : review?.head === tip(state) &&
              blockingFindings(review.review).length
            ? "Review required corrections before local-resume."
            : "Authorize local-resume for cumulative review."
      : null;
  return { remaining, next };
}

export function summary(
  state: FeatureState,
  observed = state.version,
  current = true,
) {
  const { reservation: r, input, phase, version } = state;
  const result = actions(state, observed, current);
  const review = state.reviews.at(-1);
  return {
    ...remainingWork(state, result.pending),
    active: state.active,
    writer: writerStatus(state.writerPid),
    assignment: state.assignment,
    verified: result.kind === "verified",
    integrated: result.kind === "verified" && phase === "integrated",
    integration: state.integration
      ? { pair: state.integration.pair, after: state.integration.after }
      : null,
    pending: result.pending,
    revisions: state.attempts.map(
      ({ subject, paths, commit, check, review, correctionOf, fixOf }) => ({
        ...subject,
        paths,
        commit,
        correctionOf,
        fixOf,
        check: check ? (check.result.passed ? "pass" : "fail") : "unknown",
        review: review
          ? blockingFindings(review.result).length
            ? "blocked"
            : "pass"
          : "unknown",
      }),
    ),
    cumulativeReview: review
      ? blockingFindings(review.review).length
        ? "blocked"
        : "pass"
      : "unknown",
    risks: [
      ...new Set([
        ...(state.evidence?.review?.risks ?? []),
        ...state.attempts.flatMap((a) => a.review?.result.risks ?? []),
        ...(review?.review.risks ?? []),
      ]),
    ],
    taskId: r.taskId,
    directory: paths(input.home, r.taskId).directory,
    repository: r.repository.root,
    start: r.start,
    targetRef: r.targetRef,
    ref: r.branch.ref,
    worktree: r.worktreePath,
    phase,
    version,
  };
}

export function readTask(home: string, id: string) {
  const { root, directory, worktree } = paths(home, id);
  privateDirectory(root);
  const state = loadSnapshot(directory) as FeatureState;
  const r = state.reservation;
  requireGit(
    state.format === 1 &&
      r.taskId === id &&
      r.ownerUid === owner() &&
      state.input.home === home &&
      r.worktreePath === worktree &&
      state.input.repository === r.repository.root &&
      r.repository.commonDirectory === join(r.repository.root, ".git"),
    "Invalid local task identity.",
  );
  return state;
}

export function localStatus(home: string, id?: string) {
  const root = home + "-local";
  if (!stat(root) && !id)
    return {
      data: { kind: "local-tasks", tasks: [] },
      text: "No local tasks.\n",
    };
  try {
    const ids = id
      ? [id]
      : readdirSync(privateDirectory(root)).filter((name) =>
          name.startsWith("task-"),
        );
    const tasks = ids.flatMap((taskId) => {
      const path = paths(home, taskId).directory;
      if (!id && !stat(join(path, "journal.json"))) return [];
      const state = readTask(home, taskId);
      let current = true;
      try {
        requireOwnership(state);
        if (state.binding) {
          const { adapter } = featureGit(state.input, taskId);
          if (state.phase === "ready" || state.phase === "integrated")
            adapter.observe(state.binding, tip(state));
          else adapter.linked(state.binding, tip(state));
        }
      } catch {
        current = false;
      }
      const observed = readTask(home, taskId).version;
      if (observed !== state.version)
        throw new CliError("conflict", "Task changed during inspection.");
      return [summary(state, observed, current)];
    });
    return {
      data: { kind: "local-tasks", tasks },
      text: tasks.map(localTaskText).join("") || "No local tasks.\n",
    };
  } catch {
    throw new CliError(
      "store",
      "Cannot verify the local task journal and owner. Inspect private state.",
    );
  }
}

export function writer(initial: FeatureState, lock: ReturnType<typeof guard>) {
  let state = initial;
  const { input, reservation } = initial;
  const { directory } = paths(input.home, reservation.taskId);
  function verify() {
    lock.verify();
    requireOwnership(state);
    requireGit(
      JSON.stringify(loadSnapshot(directory)) === JSON.stringify(state),
      "Local journal changed.",
    );
  }
  function save(change: Partial<FeatureState>) {
    verify();
    const next = { ...state, ...change, version: state.version + 1 };
    saveSnapshot(directory, next);
    state = next;
  }
  function repositoryGuard() {
    verify();
    return guard(reservationRoot(reservation.repository.commonDirectory), 5000);
  }
  return {
    get state() {
      return state;
    },
    verify,
    save,
    repositoryGuard,
    directory,
    open() {
      verify();
      return featureGit(input, reservation.taskId);
    },
    [Symbol.dispose]() {
      lock[Symbol.dispose]();
    },
  };
}
export type FeatureWriter = ReturnType<typeof writer>;

export function allocate(input: FeatureInput, notice: (text: string) => void) {
  const { home, repository } = input;
  const id = "task-" + randomUUID();
  const { root, directory, trees, worktree } = paths(home, id);
  const uid = owner();
  requireGit(
    validateLocalFeatureName(input).kind === "valid",
    "Invalid branch name.",
  );
  requireGit(
    input.gitAuthorized && input.task.trim() && !containsCredential(input.task),
    "Missing Git authority or unsafe input.",
  );
  requireGit(
    realpathSync(dirname(home)) === dirname(home) &&
      !isInside(root, repository) &&
      !isInside(repository, root),
    "Separate private state from the target.",
  );
  privateDirectory(root, true);
  privateDirectory(trees, true);
  createTaskDirectory(directory);
  const lock = guard(directory);
  try {
    const { adapter } = featureGit(input, id);
    const baseline = adapter.observePrimary();
    const common = baseline.common;
    const resources = reservationRoot(common, true);
    using repo = guard(resources, 5000);
    const namespace = adapter.namespace();
    const reserved = readdirSync(resources)
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        const saved = privateJson(join(resources, name)) as ReturnType<
          typeof ownership
        >;
        const r = saved.reservation;
        requireGit(
          name === r.taskId + ".json" &&
            r.repository.commonDirectory === common &&
            r.ownerUid === uid,
          "Invalid repository reservation.",
        );
        return r;
      });
    const admission = decideLocalFeatureAdmission(
      {
        type: input.type,
        description: input.description,
        taskId: id,
        worktreePath: worktree,
        ownerUid: uid,
        gitAuthorized: input.gitAuthorized,
      },
      {
        ownerUid: uid,
        repository: { root: repository, commonDirectory: common },
        objectFormat: "sha1",
        primary: true,
        safe: true,
        clean: true,
        headRef: baseline.ref,
        head: baseline.head,
        main: { direct: true, commit: baseline.head },
      },
      {
        refs: [
          ...new Set([
            ...namespace.refs,
            ...reserved.map((r) => r.branch.ref),
            ...namespace.registered.flatMap((r) => (r.ref ? [r.ref] : [])),
          ]),
        ],
        paths: [
          ...new Set([
            ...namespace.registered.map((r) => r.path),
            ...reserved.map((r) => r.worktreePath),
          ]),
        ],
        ambiguous: namespace.ambiguous,
      },
    );
    if (admission.kind === "rejected")
      throw new CliError("git-state", admission.reason);
    const { reservation } = admission;
    const { ref } = reservation.branch;
    const allocation = adapter.assertAvailable(ref, worktree);
    const initial: FeatureState = {
      format: 1,
      version: 1,
      writerPid: process.pid,
      recorded: [],
      integration: null,
      phase: "reserved",
      input,
      reservation,
      baseline,
      allocation,
      binding: null,
      baselineCheck: null,
      original: {},
      evidence: null,
      active: null,
      attempts: [],
      reviews: [],
      assignment: null,
      reopened: false,
      patch: "",
      changed: [],
      pending: null,
    };
    saveSnapshot(directory, initial);
    reserveFile(reservationPath(initial), ownership(initial));
    const task = writer(initial, lock);
    notice(localTaskText(summary(initial)));
    repo.verify();
    const binding = task
      .open()
      .adapter.create(baseline, ref, worktree, allocation);
    repo.verify();
    task.save({ binding, phase: "linked" });
    task.open().adapter.observe(binding, baseline.head);
    notice(localTaskText(summary(task.state)));
    return task;
  } catch (error) {
    lock[Symbol.dispose]();
    throw error;
  }
}

export function writerStatus(
  pid: number | null,
): "active" | "stopped" | "unknown" {
  if (pid === null) return "stopped";
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  try {
    process.kill(pid, 0);
    return "active";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
      ? "stopped"
      : "unknown";
  }
}

export function reopenTask(home: string, id: string) {
  const state = readTask(home, id);
  requireOwnership(state);
  const lock = guard(paths(home, id).directory);
  try {
    const task = writer(state, lock);
    task.verify();
    requireGit(
      writerStatus(state.writerPid) === "stopped",
      "Prior local writer has not verifiably stopped.",
    );
    return task;
  } catch (error) {
    lock[Symbol.dispose]();
    throw error;
  }
}
