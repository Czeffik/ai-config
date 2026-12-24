# Infrastructure

Read the [runner instructions](../../AGENTS.md), [engineering](../../../rules/engineering.md), [system architecture](../../../rules/system-architecture.md), [adapter testing](../../../rules/testing-adapters.md) and [runner design](../../../documentation/runner-design.md).

Implement domain ports and own SQLite transactions, Git, subprocesses, the SDK, checker isolation and telemetry here. Adapters depend on domain contracts. Validate current ownership and exact approved identities before effects; reserve attempts durably before launch. Do not silently retry uncertain effects, mint receipts from free text, perform unapproved Git operations or clean unrelated files. Use disposable fixtures, isolated homes and no live credentials or paid model traffic in tests.

The planned store atomically records state, attempt evidence and an event through a transactional outbox so independent subscribers can recover without losing the outcome or requiring a waiting model session. Test transaction rollback, duplicate delivery, competing workers and crash recovery at the adapter and component boundaries when those adapters are implemented. The current bootstrap supplies contracts and examples, not the production store, dispatcher or checker.
