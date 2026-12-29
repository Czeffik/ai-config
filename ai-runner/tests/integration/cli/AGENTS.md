# Exercise the built CLI

Run `node_modules/.bin/vitest run tests/integration/cli`. Use a fresh [CLI workspace](../../fixtures/cli/workspace.ts) for each case. Share only the immutable build. Drive real processes against disposable Git and SQLite and check exit code, output, error channel and durable state.

For example, after denying an owner or generation, read again from a new process and confirm the prior checkpoint. Compare foreign database bytes before and after refused writes. Coordinate races with a scoped [commit barrier](../../fixtures/cli/commit-during-checkpoint.mjs). Join child processes and close all readers before disposing the workspace in finally.

[`offline-demo-launcher.test.ts`](offline-demo-launcher.test.ts) tests the fixed rehearsal entry point through real processes. Use source-only copies in spaced paths to check that prerequisite failures happen before Docker access. Exercise the successful preflight and retained scenarios separately with the [approved local fixture](../../../scripts/AGENTS.md#offline-exercise-launcher).

For [trusted project commands](project-tasks.test.ts), use the [project fixture](../../fixtures/project-cli.ts) with a disposable login and Git checkout. Check each role's pinned guidance and confirm refused operations leave the prior state inspectable. Run `npm run test:project` from `ai-runner/`.

For Java task branches, the local workspace, history, budget or context dispatch, follow the [local Java CLI checks](local-java.md) from the same revision. Report a missing applicable guide before working on those operations.
