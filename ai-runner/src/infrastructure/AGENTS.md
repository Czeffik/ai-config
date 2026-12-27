# Infrastructure

Read the [runner instructions](../../AGENTS.md), [engineering](../../../rules/engineering.md), [system architecture](../../../rules/system-architecture.md) and [adapter testing](../../../rules/testing-adapters.md). In a scoped role projection, use the runner design guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Implement domain ports and own SQLite transactions, Git, subprocesses, the SDK, checker isolation and telemetry here. Adapters depend on domain contracts. Validate current ownership and exact approved identities before effects; reserve attempts durably before launch. Do not silently retry uncertain effects, mint receipts from free text, perform unapproved Git operations or clean unrelated files. Use disposable fixtures, isolated homes and no live credentials or paid model traffic in tests.

The store atomically records state, attempt evidence and an event through a transactional outbox so independent subscribers can recover without losing the outcome or requiring a waiting model session. Test transaction rollback, duplicate delivery, competing workers and crash recovery at the adapter and component boundaries.

## Runner design for scoped roles

- Treat delivery as at least once with durable event and consumer identities. Loss of a lease never authorizes repeating a launch, Git change or cleanup.
- Give workers the exact allowed projection and reviewers the exact read-only candidate. Keep Git and runner state under application control. Run mandatory checks after confirmed worker exit in disposable offline Docker on a copy of the exact candidate.
- Match check evidence to the run, approved plan, card or stage, recipe, attempt, candidate, checker digest, image ID, argv and assertions. Persist exact Git intent before effects and verify any interrupted effect against that intent. Task sync requires explicit policy and the pinned main tip. Pause on stale input or ambiguous effects.
- Record requested settings separately from independently observed settings. Keep unavailable usage unknown.
