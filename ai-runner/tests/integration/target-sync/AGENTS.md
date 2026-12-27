# Verify pinned target sync

Run `node_modules/.bin/vitest run tests/integration/target-sync`. Use [target fixtures](../../fixtures/target-sync/) with real local Git refs, distinct task and main heads and the synthetic SDK executable for conflict turns. Scope custody, private projections and cleanup lists to one invocation.

For example, move main during admission and verify no task update or receipt. For a successful update, inspect ordered parents, exact tree and clean checkout through Git, then recover with a fresh adapter. Release gates, join any interrupted writer and await stopped role work before removing only the test's own repositories.
