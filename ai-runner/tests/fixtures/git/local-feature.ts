import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LocalFeatureGit } from "../../../src/infrastructure/git/local-feature.js";
import { repository } from "./repository.js";

export function featureRepository() {
  const fixture = repository();
  const roots = {
    repository: fixture.repository,
    common: fixture.gitCommonDirectory,
    privateRoot: fixture.privateRoot,
  };
  const path = join(fixture.worktreeRoot, "task-one");
  const ref = "refs/heads/ai-runner/feature/add-counter";
  const adapter = () => new LocalFeatureGit(fixture.session(), roots);
  return {
    ...fixture,
    roots,
    path,
    ref,
    adapter,
    create() {
      const git = adapter();
      const baseline = git.observePrimary();
      return git.create(baseline, ref, path, git.assertAvailable(ref, path));
    },
    primary() {
      return {
        head: fixture.git("rev-parse", "HEAD"),
        branch: fixture.git("symbolic-ref", "HEAD"),
        main: fixture.git("rev-parse", "refs/heads/main"),
        index: readFileSync(join(roots.common, "index")),
        original: readFileSync(join(roots.repository, "src/file")),
        shared: readFileSync(join(roots.repository, "shared")),
        status: fixture.git("status", "--porcelain", "--ignored"),
      };
    },
    edit() {
      const contents = {
        "src/file": "approved result\n",
        "src/added": "approved independent assertion\n",
      };
      for (const [file, bytes] of Object.entries(contents))
        writeFileSync(join(path, file), bytes, { mode: 0o644 });
      return contents;
    },
  };
}

export const featureScope = ["src/"];
