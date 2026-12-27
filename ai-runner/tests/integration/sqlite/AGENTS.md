# Exercise SQLite transactions

Run `node_modules/.bin/vitest run tests/integration/sqlite`. Use [temporaryHome and approvedRun](fixtures.ts) with real file-backed SQLite. Declare the home first with `using` so connections close before directory removal. Open independent handles for snapshot and rollback evidence.

For example, release two [reservation processes](reserve-process.ts) at the same write barrier. Check the winning reservation, rejected competitor, unrelated write and counters after reopening. Bound each IPC wait and handle early child exit. Stop and join every started child before releasing the home, including on partial startup.
