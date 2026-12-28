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
  deliverLocal,
  type Plan,
  type Ports,
  type Review,
} from "../../domain/local.js";
import { requireGit } from "../git/files.js";
import type { LocalFeatureGit } from "../git/local-feature.js";
import {
  allocate,
  type FeatureInput,
  type FeatureWriter,
} from "./local-feature-state.js";
import { localWorkspace } from "./local-workspace.js";
import { hash } from "./repository.js";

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
  const { evidence, reservation } = task.state;
  requireGit(evidence, "Missing plan evidence.");
  const result = approveLocalFeaturePlan(reservation, {
    ...evidence,
    currentDigest: planDigest(task, evidence.plan, evidence.review),
  });
  requireGit(
    result.kind === "approved",
    "Missing approval for this exact plan.",
  );
  return result.plan;
}

function planDigest(task: FeatureWriter, plan: Plan, review: Review | null) {
  const { reservation, input, original } = task.state;
  return hash(JSON.stringify({ reservation, input, original, plan, review }));
}

async function approve(
  task: FeatureWriter,
  ports: FeaturePorts,
  plan: Plan,
  review: Review,
) {
  const { reservation, input, original } = task.state;
  const digest = planDigest(task, plan, review);
  const evidence: LocalFeaturePlanEvidence = {
    plan,
    review,
    digest,
    currentDigest: digest,
    decision: null,
    baselinePaths: Object.keys(original),
    check: { recipe: localFeatureCheckRecipe, image: input.image },
    rationale: `To ${input.description.replaceAll("-", " ")}, keep ${plan.tasks
      .flatMap((t) => t.files)
      .map((path) => path.split("/").at(-1))
      .join(" and ")} together so regressions can be checked in isolation.`,
  };
  task.save({ evidence });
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
  task.save({ phase: "committing", pending: { intent, git } });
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
    phase: "ready",
    pending: null,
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
  const { reservation, binding } = task.state;
  requireGit(binding, "Missing worktree binding.");
  const workspace = linkedWorkspace(task, reservation.start);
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
  let tested:
    | {
        candidate: Candidate;
        facts: LocalFeatureCandidate;
        edits: Record<string, string>;
      }
    | undefined;
  const outcome = await deliverLocal(input.task, {
    ...workspace,
    branch: {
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
        if (decision.kind === "verified")
          record(task, decision.revision, edits);
        else
          task.save({
            attempts: [...task.state.attempts.slice(0, -1), decision.revision],
          });
      },
    },
    approve: (plan, review) => approve(task, ports, plan, review),
    ask: async (request) => {
      const { role, taskId } = request;
      task.save({ active: { role, taskId } });
      const answer = await ports.ask(request);
      task.save({ active: null });
      return answer;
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
        .adapter.prepare(binding, reservation.start, edits, plan.task.paths);
      requireGit(
        Buffer.byteLength(candidate.diff) <= 64 * 1024,
        "Candidate patch exceeds the local limit.",
      );
      const attempt = task.state.attempts.length + 1;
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
  });
  if (
    outcome.kind === "stopped" &&
    task.state.phase !== "declined" &&
    !task.state.pending
  )
    task.save({ phase: "stopped" });
  requireGit(
    outcome.kind === "stopped" || task.state.phase === "ready",
    "No verified local commit.",
  );
  return outcome;
}
