# Delivery decisions

Use [delivery fixtures](fixtures.ts) to supply an approved plan and trusted evidence. Keep one reservation, claim, correction, receipt or handoff rule visible per case. Use [scenarios](../scenarios/AGENTS.md) when a later decision must consume the earlier outcome. Leave durable storage and Git to integration tests.

Follow the [unit guide](../AGENTS.md). For a stale answer, vary the generation on an otherwise valid question and assert the rejection reason and zero writes. A bare answer only checks decoding. For commit evidence use distinct parent, tree and commit identities so a substitution is visible.

Keep attempts and prior decisions local to the case. Reuse them for replay, then discard the ledger.
