# Private reports

Follow the [interface rules](../AGENTS.md). Extend [the private projection](private-report.ts) for new selections or output fields. Keep charge arithmetic in [domain accounting](../../domain/usage/accounting.ts). Read one trusted snapshot and export only allowed fields with private aliases.

For example, check a selected card's receipt against all declared owners before showing its charge. Never filter to that card first or treat a missing observation as zero. Preserve unknown totals, known subtotals and separate historical estimates.

For dated API comparisons, supply verified attempt start times and validated price snapshots alongside usage. Pass reconciled counters to [domain pricing](../../domain/usage/api-equivalent.ts). The report exports the pricing basis with opaque model and evidence aliases. For example, an unpriced retry leaves the estimate incomplete while verified segments keep their known subtotal.

Exercise copied receipts in both orders, missing usage and serialized privacy in [report tests](../../../tests/integration/observability/reports.test.ts). Check [role totals](../../../tests/integration/roles/report.test.ts) for affected joins.
