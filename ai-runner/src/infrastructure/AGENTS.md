# Infrastructure

Read the [runner instructions](../../AGENTS.md), [engineering](../../../rules/engineering.md), [system architecture](../../../rules/system-architecture.md) and [adapter testing](../../../rules/testing-adapters.md). In a scoped role projection, use the runner design guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Implement domain ports for SQLite, Git, subprocesses, SDK calls, isolated checks and telemetry. Map external observations to domain facts. The domain validates business commands and returns one immutable outcome, including rejection. Recheck ownership and approved identities before effects. Reserve attempts durably before launch. Never silently retry uncertain effects, infer receipts from prose, perform unapproved Git operations or clean unrelated files.

Extend an adapter when the protocol and resource owner stay the same. Add a separate adapter for a new integration or lifetime. Use a class or closure for owned state, pure functions for mapping. Wire clients in config. If REST is introduced, exercise the real client against a local protocol stub and check requests, response mapping and failure handling.

Use disposable fixtures, isolated homes and no live credentials or paid model traffic. The transactional outbox commits state, attempt evidence and event together so subscribers recover independently without waiting model sessions. Test rollback, duplicates, competing workers and crash recovery through adapters and components.

Follow the [operation flow](../AGENTS.md). Decode a provider payload or stored record in a named step. Check its link to the current reservation where the facts are read. Keep version comparisons in the write transaction even when the caller supplied validated input.

## Runner design for scoped roles

- Treat delivery as at least once with durable event and consumer identities. Loss of a lease never authorizes repeating a launch, Git change or cleanup.
- Give workers the exact allowed projection and reviewers the exact read-only candidate. Keep Git and runner state under application control. Run mandatory checks after confirmed worker exit in disposable offline Docker on a copy of the exact candidate.
- Match check evidence to the run, approved plan, card or stage, recipe, attempt, candidate, checker digest, image ID, argv and assertions. Persist exact Git intent before effects and verify any interrupted effect against that intent. Task sync requires explicit policy and the pinned main tip. Pause on stale input or ambiguous effects.
- Record requested settings separately from independently observed settings. Keep unavailable usage unknown.
