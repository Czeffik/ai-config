import { rmSync } from "node:fs";

// The sync builders register a repository before creating its worktrees.
// Own the list before awaiting setup so a failed creation is covered too.
export function syncRoots() {
  const roots: string[] = [];
  return {
    roots,
    [Symbol.dispose]() {
      for (const root of roots) rmSync(root, { force: true, recursive: true });
    },
  };
}
