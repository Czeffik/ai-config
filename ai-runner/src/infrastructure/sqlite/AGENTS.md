# SQLite ledger

Follow [infrastructure](../AGENTS.md) and the [runner design](../../../../documentation/runner-design.md#domain-operations). Implement the domain ports for durable state, evidence and delivery. Keep policy in the domain and Git, model calls and process control outside the transaction.

- Use `store.inspect` for one coherent checkpoint. Read the owned run and its related records through the same reader. Inspection and write methods expire when their callback exits. A lookup from `store.read` can stay live and see later commits, but exposes no write methods.
- For a supervisor transition, use `writeRun` and check current ownership, version and expected evidence inside the synchronous callback. Commit the change, evidence and event together. Never retain the transaction across an `await`, overwrite a unique receipt with `put` or treat an expired lease as proof that an effect did not happen.
- Bind keys as values. Use `tx.get("run", [runId])` for one run and `tx.all("event", [runId])` for its ordered history. Avoid loading every event and filtering in memory. Keep cross-run custody checks global where ownership requires it.
- For changed lookups, inspect `EXPLAIN QUERY PLAN` on representative data. Check both the collection and identity constraints. An extra index affects writes and the exact schema check in [storage](storage.ts).

Use the [runner checks](../../../AGENTS.md) and [SQLite integration fixtures](../../../tests/integration/sqlite/). Exercise affected cases with a disposable store, including adjacent keys, late conflicts, competing connections, restart and duplicate delivery.
