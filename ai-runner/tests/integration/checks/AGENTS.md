# Check offline execution

Run `node_modules/.bin/vitest run tests/integration/checks` for preflight. Use the [reviewed Docker setup](../../../src/interfaces/application/README.md) for runtime evidence with an approved local image, a real daemon and offline networking. Report skipped Docker cases explicitly.

Use [checker fixtures](../../fixtures/checks/refund.ts) with fresh attempt IDs and private roots. For example, deny uncertain model exit before startup. For a live cancellation, observe that attempt's probe before aborting, await the result and verify the owned container IDs disappeared. Isolate clock and environment overrides from peers and release any barrier in finally.

[JVM source assembly](jvm-source-assembly.test.ts) uses temporary SQLite and
the fixed loopback transfer fixture. It checks the original private paths,
measured files, handoff and still-held claim after reopening the ledger. It
needs permission to bind a local socket. Run it from `ai-runner/` with
`node_modules/.bin/vitest run tests/integration/checks/jvm-source-assembly.test.ts`.
