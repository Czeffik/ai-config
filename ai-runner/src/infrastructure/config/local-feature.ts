import { beginResume } from "./local-feature-recovery.js";
import { resumeLocalBranch } from "../../domain/local-feature-recovery.js";
import { containsCredential } from "../../domain/contract-values.js";
import {
  approveLocalFeaturePlan,
  confirmLocalFeatureCommit,
  intendLocalFeatureCommit,
  localFeatureSignature,
  localFeatureCheckRecipe,
  prepareLocalFeatureRevision,
  type LocalFeatureCandidate,
  type LocalFeaturePlanEvidence,
  type LocalFeatureVerifiedRevision,
} from "../../domain/local-feature-increment.js";
import {
  deliverLocalFeature,
  type Plan,
  type Ports,
  type Review,
} from "../../domain/local-feature-delivery.js";
import { requireGit } from "../git/files.js";
import { featurePatch, type LocalFeatureGit } from "../git/local-feature.js";
import {
  allocate,
  reopenTask,
  featureDigest,
  summary,
  tip,
  type FeatureInput,
  type FeatureWriter,
} from "./local-feature-state.js";
import { localWorkspace } from "./local-workspace.js";
import { localTaskText } from "../../interfaces/cli/local-feature.js";
import { completeFeature } from "../../domain/local-feature-progress.js";

type FeaturePorts = Readonly<{
  ask: Ports["ask"];
  approve(plan: Plan, digest: string): Promise<boolean>;
  notice(text: string): void;
}>;
type Candidate = ReturnType<LocalFeatureGit["prepare"]>;

export function linkedWorkspace(task: FeatureWriter, parent: string) {
  const { binding, input, reservation } = task.state;
  requireGit(binding, "No worktree binding.");
  return localWorkspace(binding.path, input.image, {
    candidate: parent !== reservation.start,
    open() {
      const { git, adapter } = task.open();
      const context = adapter.linked(binding, parent);
      return {
        operate: (args, options) => git.operate(args, { ...options, context }),
      };
    },
  });
}

function approval(task: FeatureWriter) {
  const { evidence, reservation, assignment, input, reopened } = task.state;
  requireGit(evidence && !reopened, "Missing plan evidence.");
  const assigned =
    evidence.plan.tasks.find((t) => t.id === assignment?.taskId) ??
    evidence.plan.tasks[0]!;
  const rationale = reason(input.description, assigned.files);
  const result = approveLocalFeaturePlan(
    reservation,
    {
      ...evidence,
      rationale,
      currentDigest: featureDigest(task.state, evidence.plan, evidence.review),
    },
    assignment?.taskId,
    tip(task.state),
    assignment?.fixOf ?? null,
  );
  requireGit(
    result.kind === "approved",
    "Missing approval for this exact plan.",
  );
  return result.plan;
}

function reason(description: string, files: readonly string[]) {
  return `To ${description.replaceAll("-", " ")}, keep ${files.map((path) => path.split("/").at(-1)).join(" and ")} together so regressions can be checked in isolation.`;
}

async function approve(
  task: FeatureWriter,
  ports: FeaturePorts,
  plan: Plan,
  review: Review,
) {
  const { reservation, input, original } = task.state;
  const digest = featureDigest(task.state, plan, review);
  const evidence: LocalFeaturePlanEvidence = {
    plan,
    review,
    digest,
    currentDigest: digest,
    decision: null,
    baselinePaths: Object.keys(original),
    check: { recipe: localFeatureCheckRecipe, image: input.image },
    rationale: reason(input.description, plan.tasks[0]!.files),
  };
  task.save({ evidence, active: null });
  const accepted = await ports.approve(plan, digest);
  const decision = {
    ownerUid: reservation.ownerUid,
    digest,
    kind: accepted ? ("accepted" as const) : ("declined" as const),
  };
  task.save({
    evidence: { ...evidence, decision },
    phase: accepted ? "implementing" : "declined",
  });
  if (accepted) approval(task);
  return accepted;
}

function record(
  task: FeatureWriter,
  revision: LocalFeatureVerifiedRevision,
  edits: Readonly<Record<string, string>>,
) {
  using guard = task.repositoryGuard();
  const { binding, reservation, attempts } = task.state;
  requireGit(binding, "Missing worktree binding.");
  const { paths } = approval(task).task;
  const { adapter } = task.open();
  const fresh = adapter.prepare(binding, revision.subject.parent, edits, paths);
  const timestamp = Math.floor(Date.now() / 1000);
  const git = adapter.intent(
    binding,
    fresh,
    localFeatureSignature(revision, timestamp),
  );
  const identity = {
    taskId: reservation.taskId,
    featureRef: reservation.branch.ref,
    owned: true,
  };
  const decision = intendLocalFeatureCommit(
    revision,
    {
      ...identity,
      head: fresh.parent,
      tree: fresh.tree,
      paths: fresh.paths,
      exactSnapshot: true,
    },
    git.commit,
    timestamp,
  );
  requireGit(decision.kind === "intent", "Cannot record a stale candidate.");
  const { intent } = decision;
  task.save({ phase: "committing", active: null, pending: { intent, git } });
  guard.verify();
  const observed = task.open().adapter.commit(git, edits, paths);
  guard.verify();
  const result = confirmLocalFeatureCommit(intent, {
    ...observed,
    ...identity,
    parents: [fresh.parent],
    clean: true,
  });
  requireGit(
    result.kind === "recorded",
    "Could not confirm the intended child.",
  );
  task.save({
    phase: "implementing",
    assignment: null,
    pending: null,
    recorded: [...task.state.recorded, intent],
    attempts: [...attempts.slice(0, -1), result.revision],
  });
}

export async function runFeature(input: FeatureInput, ports: FeaturePorts) {
  requireGit(input.gitAuthorized, "Missing Git authority.");
  const primary = localWorkspace(input.repository, input.image);
  requireGit(
    !containsCredential(primary.read()),
    "Review source files for credentials.",
  );
  using task = allocate(input, ports.notice);
  return await executeFeature(task, ports);
}

export async function resumeFeature(
  home: string,
  id: string,
  ports: FeaturePorts,
  authorized: boolean,
  expectedVersion?: number,
) {
  requireGit(
    authorized === true,
    "Renew local execution and credit authorization.",
  );
  using task = reopenTask(home, id);
  requireGit(
    expectedVersion === undefined || task.state.version === expectedVersion,
    "Local task changed.",
  );
  beginResume(task);
  ports.notice(localTaskText(summary(task.state)));
  return await executeFeature(task, ports);
}

async function executeFeature(task: FeatureWriter, ports: FeaturePorts) {
  const { reservation, binding, input, evidence } = task.state;
  requireGit(binding, "Missing worktree binding.");
  let workspace = linkedWorkspace(task, tip(task.state));
  if (!evidence) {
    const original = workspace.read();
    requireGit(
      !containsCredential(original),
      "Review source files for credentials.",
    );
    const baselineCheck = workspace.check();
    task.save({
      original,
      baselineCheck,
      phase: baselineCheck.passed ? "planning" : "stopped",
    });
    requireGit(baselineCheck.passed, "Baseline Java checks failed.");
  }
  let tested:
    | {
        candidate: Candidate;
        facts: LocalFeatureCandidate;
        edits: Record<string, string>;
      }
    | undefined;
  const operations: Ports & { branch: NonNullable<Ports["branch"]> } = {
    read: () => workspace.read(),
    apply: (edits) => {
      workspace.apply(edits);
      task.save({ active: null });
    },
    branch: {
      begin(taskId, fixOf) {
        const prior = task.state.attempts
          .filter((a) => a.commit && a.subject.taskId === fixOf)
          .at(-1);
        requireGit(!fixOf || prior?.commit, "Missing original commit.");
        task.save({
          assignment: { taskId, fixOf: prior?.commit ?? null },
          phase: "implementing",
        });
        approval(task);
        tested = undefined;
      },
      reopen() {
        task.save({ reopened: true, phase: "stopped" });
      },
      cumulative() {
        const last = task.state.attempts.at(-1);
        requireGit(
          last?.commit && last.check?.result.passed,
          "Missing committed check.",
        );
        const { adapter, git } = task.open();
        const observed = adapter.observe(binding, last.commit);
        const { patch } = featurePatch(git, reservation.start, last.commit);
        requireGit(
          observed.tree === last.subject.tree &&
            patch === task.state.patch &&
            patch.trim(),
          "Stale or empty cumulative patch.",
        );
        return { diff: patch, check: last.check.result };
      },
      final(review) {
        const last = task.state.attempts.at(-1);
        requireGit(last?.commit, "Missing final commit.");
        const { tree } = task.open().adapter.observe(binding, last.commit);
        const entry = {
          head: last.commit,
          tree,
          digest: last.subject.planDigest,
          review,
        };
        task.save({ active: null, reviews: [...task.state.reviews, entry] });
      },
      rationale: () => approval(task).task.rationale,
      reviewed(review) {
        requireGit(tested, "No checked candidate.");
        const { facts, edits } = tested;
        const decision = prepareLocalFeatureRevision(approval(task), {
          ...facts,
          review: { subject: facts.subject, independent: true, result: review },
        });
        requireGit(
          decision.kind !== "rejected",
          "Unverified candidate identity.",
        );
        if (decision.kind === "verified") {
          record(task, decision.revision, edits);
          workspace = linkedWorkspace(task, tip(task.state));
          ports.notice(localTaskText(summary(task.state)));
        } else
          task.save({
            active: null,
            attempts: [...task.state.attempts.slice(0, -1), decision.revision],
          });
      },
    },
    approve: (plan, review) => approve(task, ports, plan, review),
    ask: async (request) => {
      const { role, taskId } = request;
      task.save({ active: { role, taskId } });
      return ports.ask(request);
    },
    check: () => {
      const plan = approval(task);
      const current = workspace.read();
      const edits = Object.fromEntries(
        workspace.changed().map((path) => [path, current[path]!]),
      );
      task.save({ phase: "checking" });
      const candidate = task
        .open()
        .adapter.prepare(binding, plan.parent, edits, plan.task.paths);
      requireGit(
        Buffer.byteLength(candidate.diff) <= 64 * 1024,
        "Candidate patch exceeds the local limit.",
      );
      const cumulative = featurePatch(
        task.open().git,
        reservation.start,
        candidate.tree,
      );
      task.save(cumulative);
      const attempt =
        task.state.attempts.filter((a) => a.subject.parent === candidate.parent)
          .length + 1;
      const subject = {
        planDigest: plan.digest,
        taskId: plan.task.id,
        attempt,
        parent: candidate.parent,
        tree: candidate.tree,
      };
      const pending = {
        subject,
        paths: candidate.paths,
        roleExited: task.state.active === null,
        exactSnapshot: true,
        check: null,
        review: null,
        correctionOf: attempt === 1 ? null : attempt - 1,
      };
      const prepared = prepareLocalFeatureRevision(plan, pending);
      requireGit(prepared.kind === "unverified", "Incomplete local change.");
      const prior = task.state.attempts;
      task.save({ attempts: [...prior, prepared.revision] });
      const check = workspace.check();
      const facts = {
        ...pending,
        check: { subject, ...plan.check, result: check },
      };
      const checked = prepareLocalFeatureRevision(plan, facts);
      requireGit(checked.kind === "unverified", "Missing review.");
      task.save({ attempts: [...prior, checked.revision] });
      tested = { candidate, facts, edits };
      return check;
    },
    diff: () => tested?.candidate.diff ?? "",
  };
  const outcome = evidence
    ? await resumeLocalBranch(
        input.task,
        { ...task.state, executionAuthorized: true },
        operations,
      )
    : await deliverLocalFeature(input.task, operations);
  if (
    outcome.kind === "stopped" &&
    task.state.phase !== "declined" &&
    !task.state.pending
  )
    task.save({ phase: "stopped" });
  if (
    outcome.kind === "ready" &&
    completeFeature(task.state) &&
    !task.state.reopened
  )
    task.save({ phase: "ready" });
  requireGit(
    outcome.kind === "stopped" || task.state.phase === "ready",
    "No verified local commit.",
  );
  task.save({ writerPid: null });
  const retained =
    outcome.kind === "stopped"
      ? retainedEdits(task, workspace)
      : {
          diff: task.state.patch,
          changed: task.state.changed,
          patchComplete: true,
        };
  return {
    ...outcome,
    feature: summary(task.state),
    baseline: task.state.baselineCheck,
    ...retained,
  };
}

// A rejected edit batch may stop before its first check. Keep the report
// separate from the last durable checked snapshot and never promote it.
function retainedEdits(
  task: FeatureWriter,
  workspace: ReturnType<typeof linkedWorkspace>,
) {
  try {
    const { reservation, original } = task.state;
    const files = workspace.read();
    const changed = Object.keys(files)
      .filter((path) => files[path] !== original[path])
      .sort();
    return {
      changed,
      diff: workspace.diff(reservation.start),
      patchComplete: true,
    };
  } catch {
    return { changed: [], diff: "", patchComplete: false };
  }
}
