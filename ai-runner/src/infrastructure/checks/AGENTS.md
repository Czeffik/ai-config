# Offline checks

Follow [infrastructure](../AGENTS.md). Extend the harness for a reviewed probe. Keep container lifecycle in DockerChecker and candidate encoding in pure functions. Recheck the durable start, worker exit, recipe, checker, image and exact tree before launch. Measure exit, probe output and artifact bytes independently. Never accept printed success or issue a pass with uncertain cleanup.

Use [checker cases](../../../tests/integration/checks/offline-checker.test.ts) for admission and the [offline Docker setup](../../../../documentation/ai-runner.md#rehearse-a-delivery-offline) for execution. Check isolation, spoofed passes, output limits, cancellation and scoped cleanup. Report skipped Docker cases separately.

## Approved JVM source staging

Compose [the JVM source stage](jvm-source.ts) inside the winning publication callback. Reload the exact reviewed preview and original source store with the trusted clock. Bind the sink to the claim and private allocation that the ledger reserved for that callback. Write one independently measured digest at a time. Revoke sink access synchronously on failed transfer or cancellation and retain the allocation for reconciliation. The assembly and publication guards still require their own physical verification and seal.

Construct [the private file sink factory](jvm-source-sink.ts) once inside that
callback. Supply the live claim inspector, exact ledger allocation, original
sealed preview, fresh publication observations and independently held exclusive
custody of the canonical staging root and its ancestors through pending I/O
cleanup. The factory creates the allocation exclusively when the admitted
transfer first needs it. Each writer uses the transfer's cancellation signal
and stores the approved digest under the fixed `jvm-source-blobs` child. The
sink measures the restricted file through a separate read-only descriptor
after all writes close. Recheck each confirmed file's identity and metadata
before starting or confirming another object.

Use `createJvmSourceHttpsAssemblyStage` from the same module to compose
transfer with physical collection assembly. The trusted source observation
supplies the original preview inputs and the independently held source-store
pin for available digests. The store is a private flat digest directory with
owner-only custody and read-only files. Keep it separate from staging and
provide its custody through the final handoff. After the one-use transfer
grant succeeds, the stager copies only the confirmed and originally available
digests into the exact allocation's collection digest directory. A warm
collection uses the same grant and time budget and needs no transfer writer.
The stager verifies both the inputs and independently reread outputs. For
example, a cached file that changes inode or permissions blocks the entire
handoff even if its approved digest remains in the preview.

The trusted next stage receives measured private inventory and location
evidence. It owns independent revalidation, durable sealing and proof of
immutable custody. File permissions alone provide no such proof. The
assembly stage retains the claim and private work for reconciliation,
including on cancellation or uncertain I/O. It grants no retry or
publication authority.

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
