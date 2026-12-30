import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { projectRoles } from "../../src/infrastructure/config/project-roles.js";
import { startTask } from "../../src/domain/project-task.js";
import { planReference, recordTask } from "../../src/domain/project-flow.js";
import { configuration } from "../../src/infrastructure/config/project.js";
import { hash } from "../../src/infrastructure/config/repository.js";
import {
  projectDirectory,
  taskWriter,
  createTaskDirectory,
} from "../../src/infrastructure/config/project-state.js";
import type { projectCli } from "./project-cli.js";
import { review } from "./project-task.js";

export function projectCheckpoints(
  f: ReturnType<typeof projectCli>,
  home = join(f.home, ".ai-runner-projects"),
  config?: string,
) {
  const base = f.git("rev-parse", "HEAD");
  const settings = configuration(f.repo, config);
  const root = projectDirectory(home, true, f.repo)!;
  function seed(phase: "reviewed" | "approved" | "ready", repo = f.repo) {
    const id = createTaskDirectory(root);
    const directory = join(root, id);
    using writer = taskWriter(directory, true);
    const initial = startTask({
      id,
      repo,
      base,
      ...settings,
      request: "Update the reader.",
      created: 1,
    });
    const state = {
      ...initial,
      phase,
      plan: f.plan,
      review,
      approval: phase === "reviewed" ? null : ("operator" as const),
    };
    const guidance = projectRoles(directory).guidance(state);
    if (guidance.kind !== "verified") throw Error(guidance.reason);
    const pinned = { ...state, guidanceDigest: guidance.digest };
    const snapshot = recordTask(
      { ...pinned, ref: planReference(pinned, hash) },
      2,
      "fixture",
      null,
    );
    writer.save(snapshot);
    return {
      directory,
      task: id,
      expect: {
        version: 2,
        generation: snapshot.history.length,
        ref: snapshot.ref,
        head: snapshot.head,
      } as const,
    };
  }
  return { base, settings, seed };
}

// Seed a historical snapshot without going through the current task writer.
export function replaceTaskSnapshot(directory: string, snapshot: unknown) {
  using db = new DatabaseSync(join(directory, "task.sqlite"));
  const payload = JSON.stringify(snapshot);
  db.prepare("UPDATE snapshot SET payload = ?, digest = ? WHERE id = 1").run(
    payload,
    hash(payload),
  );
}
