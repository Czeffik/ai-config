import { mkdtempSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { same, type Worktree } from "../../domain/coordination/identity.js";
import type { TargetBranches } from "../../domain/conflicts/target.js";
import type { ConflictPacket } from "../../domain/operations.js";
import { requireGit, safePath, type File } from "../git/files.js";
import { filesAt, treeOf } from "../git/objects.js";
import { GitSession, oid, records, text } from "../git/repository.js";

type Stages = Map<number, File>;

function fileText(file: File | undefined) {
  if (!file) return null;
  requireGit(
    !file.bytes.includes(0),
    "Conflict content requires manual inspection",
  );
  return text(file.bytes);
}

function ordinaryMergeAttributes(
  git: GitSession,
  tree: string,
  files: ReadonlyMap<string, File>,
) {
  const { bytes } = git.operate(
    [
      "check-attr",
      `--source=${tree}`,
      "-z",
      "--stdin",
      "merge",
      "conflict-marker-size",
    ],
    {
      input: Buffer.from([...files.keys()].map((path) => path + "\0").join("")),
    },
  );
  requireGit(
    records(bytes).every(
      (part, index) => index % 3 !== 2 || part === "unspecified",
    ),
    "Custom Git merge attributes require manual inspection",
  );
}

function commitFiles(git: GitSession, commit: string) {
  const tree = treeOf(git, commit);
  const files = filesAt(git, tree);
  ordinaryMergeAttributes(git, tree, files);
  return files;
}

export function mainHistory(git: GitSession, base: string, mainTip: string) {
  return text(
    git.operate([
      "rev-list",
      "--reverse",
      "--topo-order",
      oid(mainTip),
      `^${oid(base)}`,
    ]).bytes,
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(oid);
}

function conflictHunks(
  git: GitSession,
  rows: readonly string[],
  trees: readonly ReadonlyMap<string, File>[],
  merged: ReadonlyMap<string, File>,
): { hunks: ConflictPacket["hunks"]; ambiguous: boolean } {
  const paths = new Map<string, Stages>();
  try {
    for (const row of rows) {
      const match = /^(100644|100755) ([0-9a-f]{40}) ([123])\t(.+)$/u.exec(row);
      requireGit(match && safePath(match[4]!), "Unsupported conflict stage");
      const [, mode, id, index, path] = match;
      const stage = Number(index);
      const file = trees[stage - 1]?.get(path!);
      requireGit(
        file?.mode === mode &&
          file?.bytes.equals(git.operate(["cat-file", "blob", oid(id!)]).bytes),
        "Conflict stage differs from its parent path",
      );
      const stages = paths.get(path!) ?? new Map();
      requireGit(!stages.has(stage), "Duplicate conflict stage");
      stages.set(stage, file!);
      paths.set(path!, stages);
    }

    requireGit(paths.size > 0, "Missing conflict stages");
    const hunks = [...paths].map(([path, stages]) => {
      requireGit(
        merged.has(path) &&
          trees.every(
            (tree, index) => tree.has(path) === stages.has(index + 1),
          ) &&
          new Set([...stages.values()].map(({ mode }) => mode)).size === 1,
        "Structural Git conflict requires manual inspection",
      );
      return {
        path,
        content: JSON.stringify({
          base: fileText(stages.get(1)),
          task: fileText(stages.get(2)),
          main: fileText(stages.get(3)),
        }),
      };
    });
    return { hunks, ambiguous: false };
  } catch {
    // Moved paths, mode conflicts and binary input cannot be represented
    // by the text-only F5b proposal. Preserve the task for the owner's decision.
    return { hunks: [], ambiguous: true };
  }
}

/** Git computes the merge with an empty private worktree and no ref or index
 * updates. Only validated blob/tree objects are reused from the preview. */
export function mergePreview(
  git: GitSession,
  privateRoot: string,
  gitDir: string,
  branches: TargetBranches,
  previewId: string,
  observedVersion: number,
) {
  const { taskHead, mainTip } = branches;
  const bases = text(
    git.operate(["merge-base", "--all", oid(taskHead), oid(mainTip)], {
      statuses: [0, 1],
    }).bytes,
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  requireGit(bases.length === 1, "Target sync needs one verified merge base");
  const base = oid(bases[0]!);
  const ancestors = { base, taskHead, mainTip };
  const position = { ...branches, base, previewId, observedVersion };
  if (base === mainTip) {
    return {
      ancestors,
      preview: {
        ...position,
        kind: "clean" as const,
        tree: treeOf(git, taskHead),
      },
    };
  }

  const trees = [base, taskHead, mainTip].map((commit) =>
    commitFiles(git, commit),
  );
  const workTree = mkdtempSync(join(privateRoot, "merge-"));
  const result = (() => {
    try {
      return git.operate(
        [
          "merge-tree",
          "--write-tree",
          "--no-messages",
          "-z",
          taskHead,
          mainTip,
        ],
        {
          context: { gitDir, workTree },
          index: join(workTree, "index"),
          statuses: [0, 1],
        },
      );
    } finally {
      rmdirSync(workTree);
    }
  })();
  const [object, ...stages] = records(result.bytes);
  const tree = oid(object ?? "");
  const merged = filesAt(git, tree);
  if (result.status === 0) {
    requireGit(stages.length === 0, "Unexpected stages for a clean merge");
    return {
      ancestors,
      preview: { ...position, kind: "clean" as const, tree },
    };
  }

  return {
    ancestors,
    preview: {
      ...position,
      kind: "conflict" as const,
      ...conflictHunks(git, stages, trees, merged),
      targetHistory: mainHistory(git, base, mainTip),
    },
    provisional: { tree, merged },
  };
}

export function samePacket(
  packet: ConflictPacket,
  integration: Worktree,
  observation: ReturnType<typeof mergePreview>,
) {
  const { preview } = observation;
  return (
    preview.kind === "conflict" &&
    !preview.ambiguous &&
    packet.planRef === integration.planRef &&
    packet.taskHead === preview.taskHead &&
    packet.mainTip === preview.mainTip &&
    packet.base === preview.base &&
    same(packet.hunks, preview.hunks) &&
    same(packet.targetHistory, preview.targetHistory)
  );
}
