import { readdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../../interfaces/cli/cli.js";
import { localTaskText } from "../../interfaces/cli/local-feature.js";
import { privateDirectory } from "./local-journal.js";
import { same } from "../../domain/coordination/identity.js";
import {
  localFeatureSignature,
  type LocalFeatureCommitIntent,
} from "../../domain/local-feature-increment.js";
import { requireGit, stat } from "../git/files.js";
import { featurePatch } from "../git/local-feature.js";
import { commitId, inspectCommit, treeOf } from "../git/objects.js";
import type { GitSession } from "../git/repository.js";
import {
  paths,
  readTask,
  requireOwnership,
  featureGit,
  summary,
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

export function inspectFeature(task: Pick<FeatureWriter, "state" | "open">) {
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
        const open = () => featureGit(state.input, taskId);
        if (state.phase === "ready" || state.phase === "integrated") {
          requireGit(
            state.active === null &&
              state.assignment === null &&
              state.pending === null &&
              state.reopened === false &&
              state.writerPid === null &&
              !!state.binding &&
              !!inspectFeature({ state, open }),
            "Inconsistent terminal state.",
          );
        } else if (state.binding)
          open().adapter.linked(state.binding, tip(state));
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
