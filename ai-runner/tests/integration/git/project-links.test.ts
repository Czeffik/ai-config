import {
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, onTestFinished } from "vitest";
import {
  commitTask,
  createTaskBranch,
  inspectTaskBranch,
  stageProjection,
} from "../../../src/infrastructure/config/project-workspace.js";
import {
  commitProjectLinks,
  gitlinkHead,
  gitlinkPath,
  symlinkPath,
  symlinkTarget,
} from "../../fixtures/project-links.js";
import { projectWorkspace } from "../../fixtures/project-workspace.js";

const path = "src/file.txt";
const links = [symlinkPath, gitlinkPath];

function linkedSource() {
  const fixture = projectWorkspace();
  onTestFinished(fixture.dispose);
  const { target, gitAt } = fixture;
  const sourceGit = (...args: string[]) => gitAt(target.repo, ...args);
  commitProjectLinks(target.repo, sourceGit);
  const base = sourceGit("rev-parse", "HEAD").trim();
  return { ...fixture, target: { ...target, base, head: base } };
}

function linkedTask() {
  const f = linkedSource();
  createTaskBranch(f.target);
  const { tree } = inspectTaskBranch(f.target);
  const taskGit = (...args: string[]) => f.gitAt(f.target.cwd, ...args);
  return { ...f, tree, taskGit };
}

test.each(["artifact.ignored", "untracked.txt", path])(
  "refuses the unexpected size or path of %s before reading its contents",
  (file) => {
    // given: an oversized sparse file beside the expected links
    const { target, taskGit } = linkedTask();
    const absolute = join(target.cwd, file);
    writeFileSync(absolute, "");
    truncateSync(absolute, 8 * 1024 * 1024);

    // when: the worktree is checked against the exact Git inventory
    // then: the path or length check refuses it before the byte comparison
    expect(() => inspectTaskBranch(target)).toThrow(
      "Unexpected worktree file or size",
    );
    expect(taskGit("rev-parse", "HEAD").trim()).toBe(target.head);
  },
);

test("stages, corrects and commits regular files alongside unchanged links", () => {
  // given: a committed dangling symlink and an uninitialized gitlink
  const { target, tree, taskGit } = linkedTask();
  const original = taskGit("ls-tree", "-r", target.head, "--", ...links);
  expect(original).toContain(`160000 commit ${gitlinkHead}\t${gitlinkPath}`);

  // when: the runner stages two revisions of the same regular file
  const initial = stageProjection(
    target,
    tree,
    [path],
    [{ path, content: "candidate\n" }],
  );
  const corrected = stageProjection(
    target,
    initial.tree,
    [path],
    [{ path, content: "corrected\n" }],
  );
  const head = commitTask(target, corrected.tree, "Correct the regular file");

  // then: only the regular file changed and the exact link entries survive
  expect(corrected.paths).toEqual([path]);
  expect(taskGit("rev-list", "--parents", "-1", head).trim()).toBe(
    `${head} ${target.head}`,
  );
  expect(taskGit("ls-tree", "-r", head, "--", ...links)).toBe(original);
  expect(readlinkSync(join(target.cwd, symlinkPath))).toBe(symlinkTarget);
  expect(readdirSync(join(target.cwd, gitlinkPath))).toEqual([]);
  expect(taskGit("status", "--short", "--ignored")).toBe("");
});

test("rejects link paths, their aliases, ancestors and descendants in the approved scope", () => {
  // given: an initial candidate with one approved text already staged
  const { target, tree, taskGit } = linkedTask();
  const candidate = stageProjection(
    target,
    tree,
    [path],
    [{ path, content: "candidate\n" }],
  );

  // when: a correction's scope overlaps a committed link, even without editing it
  for (const overlap of [
    symlinkPath,
    symlinkPath.toUpperCase(),
    symlinkPath + "/new",
    gitlinkPath,
    gitlinkPath + "/file",
    "vendor",
    "VENDOR/other",
  ]) {
    expect(() =>
      stageProjection(
        target,
        candidate.tree,
        [path, overlap],
        [{ path, content: "must not be staged\n" }],
      ),
    ).toThrow();
  }

  // then: the full worktree and index still match the approved initial candidate
  expect(readFileSync(join(target.cwd, path), "utf8")).toBe("candidate\n");
  expect(taskGit("write-tree").trim()).toBe(candidate.tree);
  expect(readlinkSync(join(target.cwd, symlinkPath))).toBe(symlinkTarget);
  expect(readdirSync(join(target.cwd, gitlinkPath))).toEqual([]);
});

test.each([
  [
    "retargeted symlink",
    (cwd: string) => {
      rmSync(join(cwd, symlinkPath));
      symlinkSync("missing/different", join(cwd, symlinkPath));
    },
  ],
  [
    "regular replacement for a symlink",
    (cwd: string) => {
      rmSync(join(cwd, symlinkPath));
      writeFileSync(join(cwd, symlinkPath), symlinkTarget);
    },
  ],
  [
    "missing gitlink directory",
    (cwd: string) => {
      rmSync(join(cwd, gitlinkPath), { recursive: true });
    },
  ],
  [
    "symlink replacement for a gitlink",
    (cwd: string) => {
      rmSync(join(cwd, gitlinkPath), { recursive: true });
      symlinkSync("../src", join(cwd, gitlinkPath));
    },
  ],
  [
    "ignored content under the gitlink",
    (cwd: string) => {
      writeFileSync(join(cwd, gitlinkPath, "data.ignored"), "hidden");
    },
  ],
  [
    "unexpected directory under the gitlink",
    (cwd: string) => {
      mkdirSync(join(cwd, gitlinkPath, "untracked"));
    },
  ],
  [
    "invalid Git metadata under the gitlink",
    (cwd: string) => {
      writeFileSync(join(cwd, gitlinkPath, ".git"), "gitdir: missing");
    },
  ],
] as const)(
  "refuses %s before verifying or advancing an otherwise valid candidate",
  (_description, drift) => {
    // given: a candidate that was staged with the original links
    const { target, tree, taskGit } = linkedTask();
    const candidate = stageProjection(
      target,
      tree,
      [path],
      [{ path, content: "candidate\n" }],
    );
    drift(target.cwd);

    // when: the task inspects the changed worktree or tries to commit
    // then: both stop at link validation and leave the branch and index intact
    expect(() => inspectTaskBranch(target)).toThrow(/symlink|gitlink/iu);
    expect(() =>
      commitTask(target, candidate.tree, "Preserve the links"),
    ).toThrow(/symlink|gitlink/iu);
    expect(taskGit("rev-parse", "HEAD").trim()).toBe(target.head);
    expect(taskGit("write-tree").trim()).toBe(candidate.tree);
  },
);

test.each([
  [
    "another gitlink commit",
    ["--cacheinfo", `160000,${"2".repeat(40)},${gitlinkPath}`],
  ],
  ["removed link", ["--force-remove", symlinkPath]],
  [
    "added link",
    ["--add", "--cacheinfo", `160000,${gitlinkHead},another-link`],
  ],
] as const)("rejects an index that has %s", (_description, args) => {
  // given: a task with the committed link entries
  const { target, taskGit } = linkedTask();

  // when: the index is changed directly without touching the links on disk
  taskGit("update-index", ...args);

  // then: the task refuses the new index identity and preserves the ref
  expect(() => inspectTaskBranch(target)).toThrow(/link.*changed/iu);
  expect(taskGit("rev-parse", "HEAD").trim()).toBe(target.head);
});
