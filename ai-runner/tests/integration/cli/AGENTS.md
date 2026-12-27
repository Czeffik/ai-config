# Exercise the built CLI

Run `node_modules/.bin/vitest run tests/integration/cli`. Use a fresh [CLI workspace](../../fixtures/cli/workspace.ts) for each case. Share only the immutable build. Drive real processes against disposable Git and SQLite and check exit code, output, error channel and durable state.

For example, after denying an owner or generation, read again from a new process and confirm the prior checkpoint. Compare foreign database bytes before and after refused writes. Coordinate races with a scoped [commit barrier](../../fixtures/cli/commit-during-checkpoint.mjs). Join child processes and close all readers before disposing the workspace in finally.
