import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createWorkspace } from "../workspace.js";
import { join } from "node:path";
import {
  same,
  type Worktree,
} from "../../../src/domain/coordination/identity.js";
import {
  LocalGit,
  type GitIntent,
  type IntegratedReceipt,
  type IntegrationRenewal,
  type LocalGitOptions,
  type RemovalCompletion,
  type TaskHead,
} from "../../../src/infrastructure/git/index.js";
import { GitSession } from "../../../src/infrastructure/git/repository.js";

export function repository() {
  return createWorkspace("runner-git-", initialize);
}

function initialize(root: string) {
  const home = join(root, "home");
  const repository = join(root, "repository");
  const worktreeRoot = join(root, "owned");
  const privateRoot = join(root, "private");
  for (const dir of [home, repository, worktreeRoot, privateRoot])
    mkdirSync(dir, { mode: 0o700 });
  const executable = execFileSync("/bin/sh", ["-c", "command -v git"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const env = {
    HOME: home,
    PATH: "/usr/bin:/bin",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const invoke = (cwd: string, args: string[], input?: string) =>
    execFileSync(executable, args, {
      cwd,
      env,
      input,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  const gitAt = (cwd: string, ...args: string[]) => invoke(cwd, args);
  const git = (...args: string[]) => gitAt(repository, ...args);
  git("init", "--initial-branch=main");
  git("config", "user.name", "Integration Fixture");
  git("config", "user.email", "fixture@example.invalid");
  mkdirSync(join(repository, "src"));
  writeFileSync(join(repository, "src/file"), "original\n");
  writeFileSync(join(repository, "src2"), "outside the directory prefix\n");
  writeFileSync(join(repository, "shared"), "outside the worker scope\n");
  writeFileSync(join(repository, ".gitignore"), "*.ignored\n");
  git("add", ".");
  git("commit", "-m", "fixture baseline");
  const head = git("rev-parse", "HEAD");
  const gitCommonDirectory = join(repository, ".git");
  const intents: GitIntent[] = [];
  const receipts = new Map<string, IntegratedReceipt>();
  const uses = new Map<string, "idle" | "exited" | "live" | "unknown">();
  const claims = new Map<string, Worktree>();
  const pending = new Set<string>();
  const uncertain = new Set<string>();
  const completions = new Map<string, RemovalCompletion>();
  let duringRecord: (intent: GitIntent) => void | Promise<void> = () => {};
  const recorded = new Set<string>();
  const resumed = new Set<string>();
  const approvedIntegrations = new Map<string, Worktree>();
  const approvedRenewals = new Map<string, IntegrationRenewal>();
  const cleanupSuccessors = new Map<string, string>();
  const successorKey = (worktree: Worktree) =>
    JSON.stringify([worktree.id, worktree.planRef]);
  function options(): LocalGitOptions {
    return {
      executable,
      repository,
      gitCommonDirectory,
      worktreeRoot,
      privateRoot,
      authority: {
        custody(worktree) {
          const claim = claims.get(worktree.id);
          const creation =
            !pending.has(worktree.id) &&
            intents.some(
              (intent) =>
                (intent.kind === "create" ||
                  intent.kind === "create-integration") &&
                intent.worktree.id === worktree.id,
            );
          const row = claim
            ? {
                worktree: claim,
                gitCommonDirectory,
                state: uncertain.has(worktree.id)
                  ? ("uncertain" as const)
                  : creation
                    ? ("linked" as const)
                    : ("pending" as const),
              }
            : null;
          return { path: row, ref: row };
        },
        use: (worktree) => uses.get(worktree.id) ?? "idle",
        async record(intent) {
          await duringRecord(intent);
          if (recorded.has(intent.id)) return "conflict";
          if (
            intent.kind === "create-integration" &&
            !same(approvedIntegrations.get(intent.id), intent.worktree)
          )
            return "conflict";
          if (intent.kind === "renew-integration") {
            if (
              !same(approvedRenewals.get(intent.id), intent) ||
              !same(claims.get(intent.previous.id), intent.previous)
            )
              return "conflict";
            claims.set(intent.next.id, intent.next);
            cleanupSuccessors.set(successorKey(intent.previous), intent.id);
          }
          recorded.add(intent.id);
          intents.push(intent);
          return "recorded";
        },
        async resumeCleanup(intent) {
          if (!recorded.has(intent.id) || resumed.has(intent.id))
            return "conflict";
          resumed.add(intent.id);
          return "recorded";
        },
        intent: (key) => intents.find((item) => item.id === key) ?? null,
        integration: (key) => receipts.get(key) ?? null,
        removalCompletion: (id) => completions.get(id) ?? null,
        cleanupSuccessor: (worktree) =>
          cleanupSuccessors.get(successorKey(worktree)) ?? null,
      },
    };
  }
  const adapter = (gitExecutable = executable) =>
    new LocalGit({ ...options(), executable: gitExecutable });
  const session = () => new GitSession(options());
  const claim = (runId: string, kind: "worker" | "integration") => {
    const id = `${runId}-${kind}`;
    const worktree: Worktree = {
      runId,
      planRef: `plan-${runId}`,
      repository,
      id,
      claimId: `claim-${id}`,
      generation: 1,
      attemptId: `attempt-${id}`,
      path: join(worktreeRoot, id),
      ref: `refs/heads/codex/${id}`,
      head,
      access: "write",
    };
    claims.set(id, worktree);
    return worktree;
  };
  return {
    home,
    executable,
    privateRoot,
    repository,
    gitCommonDirectory,
    worktreeRoot,
    gitAt,
    git,
    invoke,
    adapter,
    session,
    claim,
    claims,
    pending,
    uncertain,
    completions,
    head,
    receipts,
    uses,
    intents,
    approveIntegration(id: string, worktree: Worktree) {
      approvedIntegrations.set(id, worktree);
    },
    approveRenewal(
      id: string,
      previous: Worktree,
      next: Worktree,
      observed: TaskHead,
    ) {
      approvedRenewals.set(id, {
        id,
        kind: "renew-integration",
        previous,
        next,
        observed,
      });
    },
    settleRemoval(id: string) {
      const intent = intents.find((entry) => entry.id === id);
      const physical = adapter().recover(id);
      if (
        intent?.kind !== "remove" ||
        uses.get(intent.worktree.id) !== "exited" ||
        !same(claims.get(intent.worktree.id), intent.worktree) ||
        physical.status !== "observed" ||
        physical.result.kind !== "worktree-removed" ||
        !same(physical.result.worktree, intent.worktree)
      )
        throw new Error(
          "Cannot settle the fixture removal without a stopped linked worker and exact observation",
        );
      completions.set(id, { observationId: `${id}-observed`, intent });
      claims.delete(intent.worktree.id);
      uses.delete(intent.worktree.id);
    },
    setCleanupSuccessor(worktree: Worktree, id: string | null) {
      const key = successorKey(worktree);
      if (id === null) cleanupSuccessors.delete(key);
      else cleanupSuccessors.set(key, id);
    },
    onRecord(callback: typeof duringRecord) {
      duringRecord = callback;
    },
  };
}

export const signature = {
  name: "Runner Fixture",
  email: "fixture@example.invalid",
  timestamp: 1_767_225_600,
  message: "Verified card candidate",
};
