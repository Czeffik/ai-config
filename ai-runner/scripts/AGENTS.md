# Checking module boundaries

[architecture.mjs](architecture.mjs) checks source dependencies, including type imports and aliases. The [dependency-cruiser rules](../.dependency-cruiser.cjs) also check layer direction and cycles. Review both when a source root, resolver or layer changes.

First extend the [architecture fixtures](../tests/unit/architecture.test.ts) with a legal dependency and its prohibited counterpart. For example, an interface can use a domain port. Reaching the SQLite adapter through an alias still bypasses that port. Resolve the target before classifying it. Keep fixture trees private and disposable.

From the repository root run `npm --prefix ai-runner run architecture` against actual source and `npm --prefix ai-runner run test:unit` for the fixtures. See the [package setup](../AGENTS.md).

The checker follows type imports and re-exports from the project task command. It guards against reintroducing imports from the retired Java experiment.

## Validation boundaries

[Validation checks](validation.mjs) use the same syntax tree as the dependency checker. Keep schema calls in named validation or decoding functions such as `validateOrderInput`, `decodeMessage` or `verifyReceipt`. Predicates may express a smaller fact with names such as `isEligible` or `receiptMatches`. An anonymous callback inside an operation still belongs to that operation.

For example, `const input = validateOrderInput(raw)` makes the step visible. An inline `orderSchema.safeParse(raw)` in `submitOrder` mixes responsibilities. Use a named class field such as `validateOrderInput = orderSchema.safeParse` for a bound schema validator. The check recognizes static parser methods, including literal brackets, Zod’s `spa` shorthand and direct calls to named Zod imports. Standard JSON, Date, URL and Node path parsing is separate from schema validation.

This syntax check cannot resolve arbitrary dynamic calls, shadowed names, indirect aliases, predicate purity, all hand-written guards or correct effect ordering. Review those against the [source instructions](../src/AGENTS.md) and test the absence of forbidden effects.

[Checker image preflight](require-checker.mjs) validates the local immutable image before the complete end-to-end suite. Verify failure with a missing ID and success against the local test image. Use only a temporary Docker configuration and the selected local socket. Keep independent per-attempt containment and cleanup checks in the checker.
