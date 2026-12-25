import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { repository, signature } from "../git/repository.js";
import type { GitAuthority } from "../../../src/infrastructure/git/index.js";

export async function syncRepository(
  roots: string[],
  kind: "clean" | "conflict" | "binary" | "wide-conflict" = "clean",
) {
  const repo = repository();
  roots.push(repo.root);
  const integration = repo.claim("run", "integration");
  repo.approveIntegration("fixture-create", integration);
  await repo.adapter().create("fixture-create", integration, "integration");

  const commit = (directory: string, file: string, contents: string) => {
    writeFileSync(join(directory, file), contents);
    repo.gitAt(directory, "add", "--", file);
    repo.gitAt(directory, "commit", "-m", `Update ${file}`);
    return repo.gitAt(directory, "rev-parse", "HEAD");
  };
  if (kind === "wide-conflict") {
    const attributes = commit(
      repo.repository,
      ".gitattributes",
      "src/file conflict-marker-size=12\n",
    );
    repo.gitAt(integration.path, "reset", "--hard", attributes);
  }
  const taskHead = commit(
    integration.path,
    "src/file",
    kind === "binary" ? "task\0bytes\n" : "retain task behavior\n",
  );
  const mainOnly = commit(repo.repository, "main-only", "main inventory\n");
  const mainTip =
    kind === "clean"
      ? mainOnly
      : commit(
          repo.repository,
          "src/file",
          kind === "binary" ? "main\0bytes\n" : "retain main behavior\n",
        );
  const binding = {
    repository: repo.repository,
    taskRef: integration.ref,
    taskHead,
    mainRef: "refs/heads/main",
    mainTip,
    previewId: "preview",
    targetPinId: "pin",
  };
  const unsupported = (): never => {
    throw Error("Unexpected custody mutation");
  };
  const authority: GitAuthority = {
    custody(worktree) {
      const owned = repo.claims.get(worktree.id);
      const row = owned
        ? {
            worktree: owned,
            gitCommonDirectory: repo.gitCommonDirectory,
            state: "linked" as const,
          }
        : null;
      return { path: row, ref: row };
    },
    use: (worktree) => repo.uses.get(worktree.id) ?? "idle",
    record: unsupported,
    resumeCleanup: unsupported,
    intent: unsupported,
    integration: unsupported,
    removalCompletion: unsupported,
    cleanupSuccessor: unsupported,
  };
  return {
    ...repo,
    options: { ...repo, authority },
    integration,
    binding,
    mainOnly,
    signature: { ...signature, message: "Synchronize pinned main" },
    moveMain: () => commit(repo.repository, "later", "advanced main\n"),
  };
}
