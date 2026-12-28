# Exercise the built CLI

Run `node_modules/.bin/vitest run tests/integration/cli`. Use a fresh [CLI workspace](../../fixtures/cli/workspace.ts) for each case. Share only the immutable build. Drive real processes against disposable Git and SQLite and check exit code, output, error channel and durable state.

For example, after denying an owner or generation, read again from a new process and confirm the prior checkpoint. Compare foreign database bytes before and after refused writes. Coordinate races with a scoped [commit barrier](../../fixtures/cli/commit-during-checkpoint.mjs). Join child processes and close all readers before disposing the workspace in finally.

For [Java task branch commands](../../../../documentation/local-java-branches.md), run `node_modules/.bin/vitest run tests/integration/cli/local-feature-commands.test.ts`. With a fresh CLI workspace, check help and reject attempts to transfer consent between commands. Compare primary refs, registrations, index bytes and files after rejection. Use the [delivery component cases](../../component/delivery/) for synthetic role orchestration, interrupted effects and the disposable fast-forward. Keep consent in test-only dependencies for write cases.

[`offline-demo-launcher.test.ts`](offline-demo-launcher.test.ts) tests the fixed rehearsal entry point through real processes. Use source-only copies in spaced paths to check that prerequisite failures happen before Docker access. Exercise the successful preflight and retained scenarios separately with the [approved local fixture](../../../scripts/AGENTS.md#offline-exercise-launcher).

For the [local Java adapter](local-workspace.test.ts), set `AI_RUNNER_LOCAL_JDK` to an approved local Temurin 25 image ID and run `node_modules/.bin/vitest run tests/integration/cli/local-workspace.test.ts`. Check the flat layout's failing assertion and the nested Wallet baseline and submission checks, including public results when the submission fails to compile. Compare the original index after candidate edits. No model or login is needed. Each case owns its disposable checkout and the adapter removes its container and private input copy.

Run [local budget integration cases](local-budget.test.ts) from `ai-runner/` to exercise the real launcher in an empty directory and home. Inject a clock and a synthetic prepared turn for deadline and interruption cases. Observe the private journal before exec and compare reports after the result. These cases need no model executable, login or Docker.

Use [local history checks](local-history.test.ts) with the same JDK opt-in for the real terminal decline and checkpoint. Run `node_modules/.bin/vitest run tests/integration/cli/local-history.test.ts --maxWorkers=1` separately from other JDK checks and CLI builds. Verify the reviewed reference in the question and saved decline. Never type the displayed challenge in a fixture.

Run `node_modules/.bin/vitest run tests/integration/cli/local-context*` for the local context preview. [The fixture](../../fixtures/cli/local-context.ts) runs the launcher from a foreign directory and gives it an isolated home, temporary path, checkout and distribution worktree where needed. Check Git refs, index bytes and private files before and after the invocation. Corrupt only disposable source copies.

In the [dispatch comparison](local-context-dispatch.test.ts), keep the built preview and real dispatch composition on identical inputs. The test receiver gets the complete Codex submission. Drive the early workflow to a declined plan and exercise the later request builders on supplied in-memory state without an approval port. Assert scope, attempts, byte counts, unchanged baseline prompts and absence of protected effects.
