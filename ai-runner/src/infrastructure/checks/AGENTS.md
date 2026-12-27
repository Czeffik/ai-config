# Offline checks

Follow [infrastructure](../AGENTS.md). Extend the harness for a reviewed probe. Keep container lifecycle in DockerChecker and candidate encoding in pure functions. Recheck the durable start, worker exit, recipe, checker, image and exact tree before launch. Measure exit, probe output and artifact bytes independently. Never accept printed success or issue a pass with uncertain cleanup.

Use [checker cases](../../../tests/integration/checks/offline-checker.test.ts) for admission and the [offline Docker setup](../../interfaces/application/README.md) for execution. Check isolation, spoofed passes, output limits, cancellation and scoped cleanup. Report skipped Docker cases separately.

## Approved JVM source staging

Compose [the JVM source stage](jvm-source.ts) inside the winning publication callback. Reload the exact reviewed preview and original source store with the trusted clock. Allocate private staging before opening the sink and bind the sink to that callback's claim and directory. Write one independently measured digest at a time. Revoke sink access synchronously on failed transfer or cancellation and retain the allocation for reconciliation. The assembly and publication guards still require their own physical verification and seal.

The HTTPS stage accepts the fixed Maven Central, Gradle distributions and Apache Maven archive roots. The reviewed catalog must also admit every exact object. The client pins a public IPv4 answer for each request and verifies the vendor's TLS identity. A redirect, unconfirmed response or sink failure leaves the claim held. Use [the loopback contract tests](../../../tests/integration/checks/jvm-source.test.ts) to check request shape, streaming, cancellation and scoped cleanup. They bind an ephemeral listener on `127.0.0.1` and require local socket access.
