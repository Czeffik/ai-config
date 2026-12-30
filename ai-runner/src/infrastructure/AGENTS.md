# Infrastructure

Read the [runner instructions](../../AGENTS.md), [engineering](../../../rules/engineering.md), [system architecture](../../../rules/system-architecture.md) and [adapter testing](../../../rules/testing-adapters.md). In a scoped role projection, use the guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Implement domain ports for SQLite, Git, native subprocesses and isolated checks. Map external observations to domain facts. The domain validates business commands and returns one immutable outcome, including rejection. Recheck ownership and approved identities before effects. Reserve attempts durably before launch. Never silently retry uncertain effects, infer receipts from prose, perform unapproved Git operations or clean unrelated files.

Extend an adapter when the protocol and resource owner stay the same. Add a separate adapter for a new integration or lifetime. Use a class or closure for owned state, pure functions for mapping. Wire clients in config. If REST is introduced, exercise the real client against a local protocol stub and check requests, response mapping and failure handling.

Use disposable fixtures, isolated homes and no live credentials or paid model traffic.

Follow the [operation flow](../AGENTS.md). Decode a provider payload or stored record in a named step. Check its link to the current reservation where the facts are read. Keep version comparisons in the write transaction even when the caller supplied validated input.
