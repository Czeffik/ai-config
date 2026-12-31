import { readlinkSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { projectCli } from "../../fixtures/project-cli.js";
import {
  commitProjectLinks,
  gitlinkPath,
  symlinkPath,
  symlinkTarget,
} from "../../fixtures/project-links.js";
import { review } from "../../fixtures/project-task.js";

it("plans, corrects, checks and accepts a task beside unrelated committed links", ({
  onTestFinished,
}) => {
  // given: committed links outside the planned scope and an offline two-attempt writer
  const f = projectCli();
  onTestFinished(f.dispose);
  commitProjectLinks(f.repo, f.git);
  const base = f.git("rev-parse", "HEAD");
  const links = [symlinkPath, gitlinkPath];
  const original = f.git("ls-tree", "-r", base, "--", ...links);
  f.configure();
  writeFileSync(join(f.home, "omitted-gate-paths.json"), JSON.stringify(links));
  const writer = {
    summary: "Edit the regular source",
    checks: ["test"],
    guidanceIssue: null,
  };
  f.script([
    f.plan,
    review,
    {
      ...writer,
      writes: {
        "src/input.ts": "bad",
        "src/input.test.cjs": `const fs = require('node:fs');
for (const path of ${JSON.stringify(links)})
  if (fs.lstatSync(path, { throwIfNoEntry: false })) throw Error("Unexpected link path");
if (fs.readFileSync('src/input.ts', 'utf8') !== 'new') throw Error("expected new");
process.stdout.write('ok');`,
      },
    },
    { ...writer, writes: { "src/input.ts": "new" } },
    review,
  ]);

  // when: the owner approves, executes and accepts the exact task result
  const plan = f.ok("plan", "Change old to new", "--live");
  f.ok("approve", plan.id, "--ref", plan.ref);
  const ready = f.ok("execute", plan.id, "--live", "--trust-project");
  expect(ready.phase).toBe("ready");
  expect(f.ok("accept", plan.id, "--ref", ready.head).phase).toBe("accepted");

  // then: roles and gates exclude the links, and the commit preserves their identities
  for (const id of [0, 1, 2, 3, 4]) {
    const { entries, prompt } = f.submission(id);
    expect(entries).not.toContain(symlinkPath);
    expect(entries).not.toContain("vendor");
    expect(prompt).not.toContain(symlinkTarget);
    expect(JSON.parse(prompt.split("\n").at(-1)!).omittedLinks).toEqual(links);
  }
  expect(
    f
      .ok("report", plan.id)
      .verification.map((check: { passed: boolean }) => check.passed),
  ).toEqual([false, true]);
  expect(f.git("rev-list", "--parents", "-1", ready.head)).toBe(
    `${ready.head} ${base}`,
  );
  expect(f.git("ls-tree", "-r", ready.head, "--", ...links)).toBe(original);
  expect(readlinkSync(join(ready.worktree, symlinkPath))).toBe(symlinkTarget);
  expect(readdirSync(join(ready.worktree, gitlinkPath))).toEqual([]);
  expect(f.git("rev-parse", "main")).toBe(base);
}, 90000);
