# Integration and component test setup

- Run costly setup once per suite. Share services started by the suite (e.g. one PostgreSQL container) across all classes and workers. Stop them at suite teardown.
- Tests must pass alone, in any order and in parallel. Isolate mutable state per invocation (e.g. unique database keys, Kafka topics and WireMock stub paths). Scope assertions to that invocation.
- After each test, even on failure, remove only the rows, topics, stubs and other resources it created. Never reset shared state.
- Await readiness and observable effects with bounded waits. Avoid fixed sleeps.
- For functional tests, configure the shortest reliable timeouts (e.g. 20 ms instead of 2 s). Verify actual timeout settings on deployed services.
