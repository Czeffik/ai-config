import assert from "node:assert/strict";
import type { Candidate } from "../../../src/infrastructure/git/index.js";
import { rmSync } from "node:fs";
import { repository } from "../../fixtures/git/repository.js";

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
    [Symbol.dispose]: () => rmSync(f.root, { recursive: true, force: true }),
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
