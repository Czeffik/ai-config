import { same } from "../../domain/coordination/identity.js";
import {
  localFeatureSignature,
  type LocalFeatureCommitIntent,
} from "../../domain/local-feature-increment.js";
import { requireGit } from "../git/files.js";
import { featurePatch } from "../git/local-feature.js";
import { commitId, inspectCommit, treeOf } from "../git/objects.js";
import type { GitSession } from "../git/repository.js";
import {
  featureDigest,
  tip,
  type FeatureWriter,
} from "./local-feature-state.js";

function inspectIntent(git: GitSession, intent: LocalFeatureCommitIntent) {
  const { revision, signature, commit } = intent;
  const { parent, tree } = revision.subject;
  const actual = inspectCommit(git, commit);
  requireGit(
    same(localFeatureSignature(revision, signature.timestamp), signature) &&
      commitId(git, tree, [parent], signature) === commit &&
      same(actual.parents, [parent]) &&
      actual.tree === tree &&
      same(
        [...featurePatch(git, parent, commit).changed].sort(),
        [...revision.paths].sort(),
      ),
    "Recorded child differs from the checked increment.",
  );
  return actual;
}

export function inspectFeature(task: FeatureWriter) {
  const state = task.state;
  const {
    binding,
    baseline,
    reservation: r,
    pending,
    allocation,
    evidence,
    recorded,
  } = state;
  const { adapter, git } = task.open();
  const ref = r.branch.ref;
  requireGit(
    state.input.gitAuthorized &&
      r.targetRef === "refs/heads/main" &&
      baseline.repository === r.repository.root &&
      baseline.common === r.repository.commonDirectory &&
      baseline.head === r.start &&
      r.targetCommit === r.start &&
      treeOf(git, r.start) === baseline.tree &&
      allocation.ref === ref &&
      allocation.path === r.worktreePath,
    "Changed allocation identity.",
  );
  if (!binding) {
    requireGit(
      (state.phase === "reserved" || state.phase === "absent") &&
        same(adapter.observePrimary(), baseline) &&
        same(adapter.assertAvailable(ref, r.worktreePath), allocation),
      "Uncertain allocation.",
    );
    return null;
  }
  requireGit(
    same(binding.baseline, baseline) &&
      binding.ref === ref &&
      binding.path === r.worktreePath,
    "Changed worktree binding.",
  );
  if (evidence)
    requireGit(
      state.baselineCheck?.passed === true &&
        evidence.digest ===
          featureDigest(state, evidence.plan, evidence.review) &&
        same(evidence.baselinePaths, Object.keys(state.original)) &&
        evidence.check.image === state.input.image,
      "Changed plan or failed baseline.",
    );
  const confirmed = state.attempts.filter((a) => a.commit);
  requireGit(recorded.length === confirmed.length, "Missing commit evidence.");
  recorded.forEach((intent, index) => {
    requireGit(
      same({ ...intent.revision, commit: intent.commit }, confirmed[index]),
      "Mismatched revision evidence.",
    );
    inspectIntent(git, intent);
  });
  if (pending) {
    const { intent, git: effect } = pending;
    const { candidate } = effect;
    const { revision } = intent;
    requireGit(
      state.phase === "committing" &&
        same(binding, effect.binding) &&
        same(intent.signature, effect.signature) &&
        intent.commit === effect.commit &&
        candidate.tree === revision.subject.tree &&
        candidate.parent === revision.subject.parent &&
        same(candidate.paths, revision.paths) &&
        candidate.baseTree === treeOf(git, candidate.parent) &&
        candidate.diff ===
          featurePatch(git, candidate.parent, intent.commit).patch,
      "Changed commit intent.",
    );
    inspectIntent(git, intent);
  }
  const observed = pending
    ? adapter.observeCommit(pending.git)
    : adapter.observe(binding, tip(state));
  const { parents } = inspectCommit(git, observed.head);
  const cumulative = featurePatch(git, r.start, observed.head);
  requireGit(
    cumulative.patch === state.patch && same(cumulative.changed, state.changed),
    "Changed cumulative patch.",
  );
  return {
    ...observed,
    parents,
    taskId: r.taskId,
    featureRef: ref,
    owned: true,
    clean: true,
    signatureMatches: true,
  };
}
