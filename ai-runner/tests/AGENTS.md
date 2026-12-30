# Choosing a test boundary

Follow the [package setup and suite commands](../AGENTS.md) and [testing rules](../../rules/testing.md). First reproduce the behavior at the smallest boundary that can observe the failure.

- [Unit](unit/AGENTS.md) covers decisions and prohibited effects with supplied facts.
- [Contracts](contracts/AGENTS.md) checks public compatibility and evidence formats.
- [Integration](integration/AGENTS.md) exercises the affected driver, entry point or adapter.
- [Component](component/AGENTS.md) follows representative user actions and recovery through the assembled application.

Keep the reason for the case and expected result in the test. Put repeated creation, protocol scripting and scoped teardown in [fixtures](fixtures/AGENTS.md). Share immutable preparation. Use a fresh home, keys and paths for each mutable scenario. A crash test may reopen its own store. It cannot depend on a store left by another test.

Verify the affected case alone, with its suite and alongside other workers. Check the actual pass and skip counts. A skipped Docker or native case still needs its opted-in run before claiming that coverage.

## Compiled CLI tests

[Global setup](fixtures/cli/build.ts) builds the CLI once before a selected group of compiled CLI cases starts. When adding a consumer outside the listed paths, extend the selection and run the new file alone from a clean checkout, then alongside an existing CLI file. Both runs must use the current build. Keep the distribution test’s independent installation.

Use Vitest workers within one run. For two simultaneous commands that compile the CLI, use separate checkouts because both would write the same `dist/`. Use the test context for cleanup and keep process-wide probes separate from concurrent cases in the same worker.

## Feedback time

Run `npm --prefix ai-runner run test:fast` for unit, contract and integration feedback. Each case must finish within ten seconds, including its private setup and teardown. Use shorter deadlines where reliable. The [elapsed-time check](fixtures/elapsed.ts) measures the full case even when a synchronous call blocks the timeout callback. Keep cancellation and confirmation of cleanup separate. Stop waiting as soon as the producer exits or a terminal error occurs. A larger local timeout for safe shutdown cannot excuse a slow passing case.

Run `npm --prefix ai-runner run test:e2e` separately for mandatory timed end-to-end coverage. Follow the [local image instructions](../src/interfaces/application/README.md#verify-a-local-checkout). [Image preflight](../scripts/require-checker.mjs) fails before the suite if the pinned image is unavailable. The [component cases](component/AGENTS.md) retain real CLI restarts, private SQLite, disposable Git repositories and offline Docker checks. Inspect the individual timings and total wall time. Report the opted-in Docker and native integration runs separately. A short filtered run alone cannot establish handoff readiness.
