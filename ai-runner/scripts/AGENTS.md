# Checking module boundaries

[architecture.mjs](architecture.mjs) checks source dependencies, including type imports and aliases. The [dependency-cruiser rules](../.dependency-cruiser.cjs) also check layer direction and cycles. Review both when a source root, resolver or layer changes.

First extend the [architecture fixtures](../tests/unit/architecture.test.ts) with a legal dependency and its prohibited counterpart. For example, an interface can use a domain port. Reaching the SQLite adapter through an alias still bypasses that port. Resolve the target before classifying it. Keep fixture trees private and disposable.

From the repository root run `npm --prefix ai-runner run architecture` against actual source and `npm --prefix ai-runner run test:unit` for the fixtures. See the [package setup](../AGENTS.md).
