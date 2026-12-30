# Offline checks

Follow [infrastructure](../AGENTS.md). Extend the harness for a reviewed probe. Keep container lifecycle in DockerChecker and candidate encoding in pure functions. Recheck the durable start, worker exit, recipe, checker, image and exact tree before launch. Measure exit, probe output and artifact bytes independently. Never accept printed success or issue a pass with uncertain cleanup.

Use [checker cases](../../../tests/integration/checks/offline-checker.test.ts) for admission and the [offline Docker setup](../../../../documentation/ai-runner.md#rehearse-a-delivery-offline) for execution. Check isolation, spoofed passes, output limits, cancellation and scoped cleanup. Report skipped Docker cases separately.

## Approved JVM source staging

Compose [the JVM source stage](jvm-source.ts) inside the winning publication callback. Reload the exact reviewed preview and original source store with the trusted clock. Bind the sink to the claim and private allocation that the ledger reserved for that callback. Write one independently measured digest at a time. Revoke sink access synchronously on failed transfer or cancellation and retain the allocation for reconciliation. The assembly and publication guards still require their own physical verification and seal.

The HTTPS stage accepts the fixed Maven Central, Gradle distributions and Apache Maven archive roots. The reviewed catalog must also admit every exact object. The client pins a public IPv4 answer for each request and verifies the vendor's TLS identity. A redirect, unconfirmed response or sink failure leaves the claim held. Use [the loopback contract tests](../../../tests/integration/checks/jvm-source.test.ts) to check request shape, streaming, cancellation and scoped cleanup. They bind an ephemeral listener on `127.0.0.1` and require local socket access.

From `ai-runner/`, run
`node_modules/.bin/vitest run tests/integration/checks/jvm-source-sink.test.ts tests/integration/checks/jvm-source-sink-loopback.test.ts`
to verify exclusive file creation, descriptor cleanup and replay through the
real SQLite ledger. The loopback case also checks the stored bytes and modes
and requires local socket access. Add
`tests/integration/checks/jvm-source-assembly.test.ts` to verify cold, mixed
and warm assembly, original source custody, exact output bytes, and replay
with a withheld seal.

## Direct project checks

Use [the direct project gate](project.ts) with a durable reservation and a
private read-only projection of the exact candidate. Keep the approved suite
probe separate from the candidate's primary command. Require the exact probe
observation as described in [the adapter guide](README.md#direct-project-gates).
Use [the direct isolation cases](../../../tests/integration/checks/project-gate.test.ts)
to verify projection integrity, separate scratch, unsupported reservations,
danied access, timeout, cancellation and scoped container removal.
