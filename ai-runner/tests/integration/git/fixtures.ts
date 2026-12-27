import type { Serializable } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import type { Candidate } from "../../../src/infrastructure/git/index.js";
import { repository } from "../../fixtures/git/repository.js";
import { forkFixture } from "../../fixtures/workers/child.js";

export function forkGitProbe<Message, Command extends Serializable = never>(
  entry: URL,
  args: string[],
  options: { env: NodeJS.ProcessEnv; execArgv: string[]; timeout: number },
) {
  return forkFixture<Message, Command>(entry, args, {
    ...options,
    ownProcessGroup: true,
  });
}

export function gitProbeTimeout(deadline: number, now = performance.now()) {
  // Leave one second for joining the children and removing the workspace.
  const remaining = Math.floor(deadline - now) - 1_000;
  if (remaining <= 0)
    throw Error("No time left for a Git probe before cleanup");
  return Math.min(remaining, 2_000);
}

export function gitFixture() {
  const f = repository();

  async function owned(runId = "one") {
    const git = f.adapter();
    const worker = f.claim(runId, "worker");
    const integration = f.claim(runId, "integration");
    await git.create(`create-${worker.id}`, worker, "worker");
    f.approveIntegration(`create-${integration.id}`, integration);
    await git.create(`create-${integration.id}`, integration, "integration");
    return { git, worker, integration };
  }

  return {
    ...f,
    owned,
    [Symbol.dispose]: f.dispose,
  };
}

export type Fixture = ReturnType<typeof gitFixture>;
export type Owned = Awaited<ReturnType<Fixture["owned"]>>;

// Cleanup starts after incorporation. Seed the prior receipt from a real Git
// commit without replaying the adapter's entire advance protocol in each case.
export function incorporated(
  f: Fixture,
  { integration, worker }: Owned,
  candidate: Candidate,
  intentId: string,
  receiptId: string,
) {
  const task = (...args: string[]) => f.gitAt(integration.path, ...args);
  task("read-tree", "--reset", "-u", candidate.tree);
  task("commit", "-m", "Incorporated worker result");
  const commit = f.git("rev-parse", integration.ref);
  assert.equal(
    task("show", "-s", "--format=%H %T %P", "HEAD"),
    `${commit} ${candidate.tree} ${worker.head}`,
  );
  assert.equal(task("status", "--porcelain"), "");
  const update = {
    ref: integration.ref,
    commit,
    tree: candidate.tree,
    parents: [worker.head] as const,
    mainTip: null,
  };
  f.intents.push({
    id: intentId,
    kind: "advance",
    integration,
    candidate,
    update,
  });
  const receipt = {
    id: receiptId,
    intentId,
    update,
    worktree: worker,
    integration,
  };
  f.receipts.set(receiptId, receipt);
  return receipt;
}

/** Record only the inventory commands and scratch directory. Every command
 * still executes the real Git binary in the adapter's isolated environment. */
export function traceInventory(f: Fixture) {
  const script = join(f.root, "trace-inventory");
  const calls = join(f.privateRoot, "inventory.log");
  writeFileSync(
    script,
    `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    ls-files|ls-tree)
      printf '%s\\t%s\\n' "$arg" "$TMPDIR" >> "$HOME/inventory.log"
      break
      ;;
  esac
done
exec git "$@"
`,
    { mode: 0o700 },
  );
  return {
    git: f.adapter(script),
    inventory: () => readFileSync(calls, "utf8").trimEnd().split("\n"),
  };
}
