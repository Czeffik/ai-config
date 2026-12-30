# SQLite ledger

Follow [infrastructure](../AGENTS.md) and the [runner design](../../../../documentation/runner-design.md#direct-project-tasks). Implement the domain ports for durable state, evidence and delivery. Keep policy in the domain and Git, model calls and process control outside the transaction.

- Use `store.inspect` for one coherent checkpoint. Read the owned run and its related records through the same reader. Inspection and write methods expire when their callback exits. A lookup from `store.read` can stay live and see later commits, but exposes no write methods.
- For a supervisor transition, use `writeRun` and check current ownership, version and expected evidence inside the synchronous callback. Commit the change, evidence and event together. Never retain the transaction across an `await`, overwrite a unique receipt with `put` or treat an expired lease as proof that an effect did not happen.
- Bind keys as values. Use `tx.get("run", [runId])` for one run and `tx.all("event", [runId])` for its ordered history. Avoid loading every event and filtering in memory. Keep cross-run custody checks global where ownership requires it.
- For changed lookups, inspect `EXPLAIN QUERY PLAN` on representative data. Check both the collection and identity constraints. An extra index affects writes and the exact schema check in [storage](storage.ts).

Use the [runner checks](../../../AGENTS.md) and [SQLite integration fixtures](../../../tests/integration/sqlite/). Exercise affected cases with a disposable store, including adjacent keys, late conflicts, competing connections, restart and duplicate delivery.

## Offline collections

[The publication ledger](offline-publication.ts) uses its own SQLite identity and
file. Trusted setup pins the installation, owner, canonical publication root,
private staging root and original ledger file. Opening a publication writer
requires that pin. Preview and diagnosis read their independent observation paths.

An immediate transaction holds the attempt, physical destination and unique
private staging allocation. A second transaction claims that fence after fresh
approval and custody observations. Only the invocation that receives both
commit acknowledgements can stage. The stager can inspect that exact held claim
throughout its callback. The winning JVM stager can consume the transfer grant
once with the original live claim, subject to a fresh durable check. A lost
claim acknowledgement keeps the slot and allocation held across restarts. Never
recreate the ledger to clear a hold.

The stager finalizes and verifies inventory outside the transaction at the
approved digest leaf inside its allocated directory. Before returning, it uses
`retainSeal` once to record the exact sealed directory and complete inventory.
The writer independently verifies the seal, claim and custody under the guard
and records the reference in a private transaction. Both the transfer grant and
seal retention capability expire when the stager settles. A failed stage keeps
its allocation and any verified seal for inspection. Recovery never stages a
held claim again or infers sealed evidence from a directory.

Publish the completion and its exact retained collection reference together.
The writer revalidates the private seal under the guard at publication and
replay. Readers must do the same before using a collection. Exercise contention,
uncertain commits, guarded replay, cloned claims and indexed key lookups with
[the SQLite publication cases](../../../tests/integration/sqlite/offline-publication.test.ts).
