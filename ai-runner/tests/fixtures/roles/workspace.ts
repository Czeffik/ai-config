import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A turn can create more than one assignment, including after an await.
// Each invocation owns their common parent until all its work has settled.
const workspace = new AsyncLocalStorage<string>();

export async function withRoleWorkspace(run: () => Promise<void>) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "runner-role-"));
  try {
    await workspace.run(root, run);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

export function roleDirectory(prefix: string) {
  const root = workspace.getStore();
  if (!root) throw Error("Role setup requires withRoleWorkspace");
  return mkdtemp(join(root, prefix));
}
