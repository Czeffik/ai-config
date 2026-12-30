# Exercise local Git custody

Run `node_modules/.bin/vitest run tests/integration/git`. Use a fresh [repository](../../fixtures/git/repository.ts) with real linked worktrees per case. Check [adapter guarantees](../../../src/infrastructure/git/README.md) independently with Git and filesystem observations. For example, after interrupted removal verify the exact snapshot ref, preserved task parent and unrelated files before and after replay.

Capture the test deadline with [joinCleanup](../../fixtures/cli/children.ts) before setup. Launch each observer and writer with [forkGitProbe and gitProbeTimeout](fixtures.ts). Each probe owns a separate process group. Stop the group on timeout, peer failure or wrapper exit because a blocked Git command can outlive Node. Await closure before disposing the workspace. A case that has reached its cleanup window must fail before starting another probe.
