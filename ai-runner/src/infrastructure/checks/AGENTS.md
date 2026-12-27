# Offline checks

Follow [infrastructure](../AGENTS.md). Extend the harness for a reviewed probe. Keep container lifecycle in DockerChecker and candidate encoding in pure functions. Recheck the durable start, worker exit, recipe, checker, image and exact tree before launch. Measure exit, probe output and artifact bytes independently. Never accept printed success or issue a pass with uncertain cleanup.

Use [checker cases](../../../tests/integration/checks/offline-checker.test.ts) for admission and the [offline Docker setup](../../interfaces/application/README.md) for execution. Check isolation, spoofed passes, output limits, cancellation and scoped cleanup. Report skipped Docker cases separately.

## Approved JVM source staging

Compose [the JVM source stage](jvm-source.ts) inside the winning publication callback. Reload the exact reviewed preview and original source store with the trusted clock. Bind the sink to the claim and private allocation that the ledger reserved for that callback. Write one independently measured digest at a time. Revoke sink access synchronously on failed transfer or cancellation and retain the allocation for reconciliation. The assembly and publication guards still require their own physical verification and seal.

Construct [the private file sink factory](jvm-source-sink.ts) once inside that
callback. Supply the live claim inspector, exact ledger allocation, original
sealed preview, fresh publication observations and independently held exclusive
custody of the canonical staging root and its ancestors through pending I/O
cleanup. The factory creates the allocation exclusively when the admitted
transfer first needs it. Each writer uses the transfer's cancellation signal
and stores the approved digest
under the fixed `jvm-source-blobs` child. The sink measures the restricted
file through a separate read-only descriptor after all writes close. Recheck
each confirmed file's identity and metadata before starting or confirming
another object. Keep the
allocation for reconciliation after an uncertain result. Whole-collection
assembly owns the final digest directory and its durable seal.

The HTTPS stage accepts the fixed Maven Central, Gradle distributions and Apache Maven archive roots. The reviewed catalog must also admit every exact object. The client pins a public IPv4 answer for each request and verifies the vendor's TLS identity. A redirect, unconfirmed response or sink failure leaves the claim held. Use [the loopback contract tests](../../../tests/integration/checks/jvm-source.test.ts) to check request shape, streaming, cancellation and scoped cleanup. They bind an ephemeral listener on `127.0.0.1` and require local socket access.

From `ai-runner/`, run
`node_modules/.bin/vitest run tests/integration/checks/jvm-source-sink.test.ts tests/integration/checks/jvm-source-sink-loopback.test.ts`
to verify exclusive file creation, descriptor cleanup and replay through the
real SQLite ledger. The loopback case also checks the stored bytes and modes
and requires local socket access.
