# Exercise local Git custody

Run `node_modules/.bin/vitest run tests/integration/git` from `ai-runner/`. Use a fresh [project workspace](../../fixtures/project-workspace.ts) with real linked worktrees per case. Check [adapter guarantees](../../../src/infrastructure/git/README.md) independently with Git and filesystem observations. For example, verify ignored changes prevent advancing a task branch and compare both the original and task refs after refusal.

Keep ownership facts and roots local to one invocation. Supply foreign settings only to the child exercising them. Close all children before disposing the workspace. Never run cleanup against the project checkout.
