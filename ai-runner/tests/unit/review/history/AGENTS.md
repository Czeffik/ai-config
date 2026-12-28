# Test local review history

Follow the [review test guide](../AGENTS.md). Use fresh candidates and supplied observations from the [Wallet fixture](wallet-fixture.ts). The fixture's source, assertions and checker are synthetic. The checker reads the seeded balance change and provides a candidate-bound observation in memory. Execution of Java source belongs to adapter integration.

Prove the passing correction, then vary only the evidence needed to expose an unresolved dispute or a new regression. Both original material IDs must be covered independently. The assertion cited for the count dispute stays in the test file when the production line changes.

From `ai-runner`, run `node_modules/.bin/vitest run tests/unit/review/history`.
