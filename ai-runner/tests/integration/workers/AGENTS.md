# Exercise process ownership

Run `node_modules/.bin/vitest run tests/integration/workers`. Use real local supervisors, forked consumers and SQLite with a fresh [home](../sqlite/fixtures.ts) and [run](../../fixtures/workers/run.ts). Scope handlers, gates and evidence to the run. Isolate any clock override.

For example, accept a run after admission and verify no handler marker and no lease update. Await explicit readiness, result and exit separately. Bound waits and handle early exit. On failure release barriers, stop each owned epoch, join children and close stores before removing that invocation's home. Verify restart through fresh custody and durable receipts.
