# Task-side synchronization

Follow the [interface rules](../AGENTS.md). Extend [preview](preview.ts), [conflict dispatch](conflict.ts) or [commit and reconciliation](commit.ts) at the corresponding trigger. Send trusted facts to [sync decisions](../../domain/conflicts/sync.ts) and inject Git operations.

For example, obtain domain admission before constructing a preview and persist a verified start before a ref update. On restart check that the writer stopped and inspect the exact reservation and parents. Never retry an uncertain update or move main. A stopped proposal supplies evidence for the resolution decision.

Check stale tips, denied effects and interrupted writes in [sync integration tests](../../../tests/integration/target-sync/).
