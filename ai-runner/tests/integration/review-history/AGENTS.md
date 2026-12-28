# Exercise local review checkpoints

Use the [integration instructions](../AGENTS.md) and [fixture setup](../../fixtures/review-history/AGENTS.md). Verify the real private filesystem store, Git inventory and delta adapter together. For example, let the child write an edit intent, modify a disposable worktree and die before observation. Reopen for inspection and check the last verified cursor, the pending path and the unchanged Git index. A successful inspection does not grant authority to retry the edit.

Use synthetic role and check observations for chronology. Keep them separate from the opted-in offline JDK checks in `tests/integration/cli/local-workspace.test.ts`. Run `node_modules/.bin/vitest run tests/integration/review-history` from `ai-runner/`.
