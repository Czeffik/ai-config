# Check offline execution

Run `node_modules/.bin/vitest run tests/integration/checks` for preflight. Use the [reviewed Docker setup](../../../../documentation/ai-runner.md#rehearse-a-delivery-offline) for runtime evidence with an approved local image, a real daemon and offline networking. Report skipped Docker cases explicitly.

Use [checker fixtures](../../fixtures/checks/refund.ts) with fresh attempt IDs and private roots. For example, deny uncertain model exit before startup. For a live cancellation, observe that attempt's probe before aborting, await the result and verify the owned container IDs disappeared. Isolate clock and environment overrides from peers and release any barrier in finally.

[JVM source assembly](jvm-source-assembly.test.ts) uses temporary SQLite and
the fixed loopback transfer fixture. It checks the original private paths,
measured files, handoff and still-held claim after reopening the ledger. It
needs permission to bind a local socket. Run it from `ai-runner/` with
`node_modules/.bin/vitest run tests/integration/checks/jvm-source-assembly.test.ts`.

[Direct project gates](project-gate.test.ts) exercise the local-only Docker
adapter separately from registered delivery. From `ai-runner/`, use
`AI_RUNNER_CHECKS_DOCKER=1 node_modules/.bin/vitest run tests/integration/checks/project-gate.test.ts`
with the [approved F6 image](../../../../documentation/ai-runner.md#rehearse-a-delivery-offline)
and the operating-system account's local Docker socket. No other image or
socket override is used by this test. The tests verify a read-only bind, private
scratch, an independent probe, forged success, bounded diagnostics, a conflicting
reservation, and cleanup after cancellation with a live descendant. Without
Docker opt-in, run the preflight validation cases with the same command.
