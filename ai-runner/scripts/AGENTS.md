# Checking module boundaries

[architecture.mjs](architecture.mjs) checks source dependencies, including type imports and aliases. The [dependency-cruiser rules](../.dependency-cruiser.cjs) also check layer direction and cycles. Review both when a source root, resolver or layer changes.

First extend the [architecture fixtures](../tests/unit/architecture.test.ts) with a legal dependency and its prohibited counterpart. For example, an interface can use a domain port. Reaching the SQLite adapter through an alias still bypasses that port. Resolve the target before classifying it. Keep fixture trees private and disposable.

From the repository root run `npm --prefix ai-runner run architecture` against actual source and `npm --prefix ai-runner run test:unit` for the fixtures. See the [package setup](../AGENTS.md).

The checker follows imports from the [project task command](../src/infrastructure/config/project.ts), including types and re-exports. Keep shared adapters independent of the Java experiment. For example, both workflows can use the same Codex arguments, but importing Java review history for token field names would couple task reports to that workflow. Update the path check and its fixtures together if the command or Java modules move.

## Validation boundaries

[Validation checks](validation.mjs) use the same syntax tree as the dependency checker. Keep schema calls in named validation or decoding functions such as `validateOrderInput`, `decodeMessage` or `verifyReceipt`. Predicates may express a smaller fact with names such as `isEligible` or `receiptMatches`. An anonymous callback inside an operation still belongs to that operation.

For example, `const input = validateOrderInput(raw)` makes the step visible. An inline `orderSchema.safeParse(raw)` in `submitOrder` mixes responsibilities. Use a named class field such as `validateOrderInput = orderSchema.safeParse` for a bound schema validator. The check recognizes static parser methods, including literal brackets, Zod’s `spa` shorthand and direct calls to named Zod imports. Standard JSON, Date, URL and Node path parsing is separate from schema validation.

This syntax check cannot resolve arbitrary dynamic calls, shadowed names, indirect aliases, predicate purity, all hand-written guards or correct effect ordering. Review those against the [source instructions](../src/AGENTS.md) and test the absence of forbidden effects.

[Checker image preflight](require-checker.mjs) validates the local immutable image before the complete end-to-end suite. Verify failure with a missing ID and success against the local test image. Use only a temporary Docker configuration and the selected local socket. Keep independent per-attempt containment and cleanup checks in the checker.

## Offline exercise launcher

[`bin/ai-runner-demo`](../../bin/ai-runner-demo) checks the Node patch and passes a fixed scenario to [offline-demo.mjs](offline-demo.mjs). The script checks the locked package install and the approved local Docker image and platform before starting the [component exercise](../tests/component/delivery/offline-demo.test.ts). Keep the Docker CLI path, Unix socket discovery, image ID and Vitest selection explicit. An ambient Docker context, Vitest option or runtime path must never select what runs.

From the checkout root, use `bin/ai-runner-demo --doctor` to inspect prerequisites. Use `bin/ai-runner-demo` and `bin/ai-runner-demo blocked` for the two retained results. The launcher checks one passing Vitest case and one owned mode-0700 result directory. Its temporary home holds the Docker configuration and test report. The exercise owns the retained directory and places it outside that home.

Run `node_modules/.bin/vitest run tests/integration/cli/offline-demo-launcher.test.ts` from `ai-runner/` to verify unsupported arguments, the pinned patch and startup isolation without Docker. Verify the doctor and real exercise separately against the approved local fixture image.
