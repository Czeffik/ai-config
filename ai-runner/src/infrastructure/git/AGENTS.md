# Local Git

Follow [infrastructure](../AGENTS.md). Extend GitSession for repository access, objects.ts for object and index operations and LocalGit for owned worktree effects. Keep scope comparisons pure. Require exact custody, worker exit before collection and durable intent before ref updates. Compare the old ref, verify the resulting tree and parents, and preserve ambiguous work. Never use a matching HEAD alone to authorize cleanup. Keep two-parent updates in [target sync](../target-sync/AGENTS.md).

Use [real Git fixtures](../../../tests/integration/git) in disposable repositories. Check refs, index, file modes, ignored changes, stale custody, interrupted writes and preservation of foreign files. Do not mock Git or operate on a contributor checkout.
